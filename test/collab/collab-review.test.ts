import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import type { Message, Presence, Transport, TransportStatus } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'
import { createMemoryTransportPair, WebSocketTransport } from '../../src/collab/transports'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

// ---- a minimal raw WebSocket client, so tests control the exact bytes on the wire ----
function maskedFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const mask = randomBytes(4)
  const len = payload.length
  const head = len < 126 ? Buffer.alloc(2) : Buffer.alloc(4)
  head[0] = (fin ? 0x80 : 0) | opcode
  if (len < 126) head[1] = 0x80 | len
  else {
    head[1] = 0x80 | 126
    head.writeUInt16BE(len, 2)
  }
  const body = Buffer.from(payload)
  for (let i = 0; i < body.length; i++) body[i]! ^= mask[i & 3]!
  return Buffer.concat([head, mask, body])
}
const text = (s: string, fin = true) => maskedFrame(1, Buffer.from(s), fin)

function handshakeRequest(path: string) {
  const key = randomBytes(16).toString('base64')
  return `GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
}

/** Parse unmasked server frames out of a stream. */
function rawClient(port: number, path: string, firstBytes?: Buffer) {
  const frames: { opcode: number; payload: Buffer }[] = []
  let buf = Buffer.alloc(0)
  let upgraded = false
  const socket: Socket = netConnect(port, 'localhost')
  let closed = false
  socket.on('close', () => (closed = true))
  socket.on('error', () => {})
  socket.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    if (!upgraded) {
      const i = buf.indexOf('\r\n\r\n')
      if (i < 0) return
      upgraded = true
      buf = buf.subarray(i + 4)
    }
    while (buf.length >= 2) {
      let len = buf[1]! & 0x7f
      let off = 2
      if (len === 126) {
        if (buf.length < 4) return
        len = buf.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (buf.length < 10) return
        len = Number(buf.readBigUInt64BE(2))
        off = 10
      }
      if (buf.length < off + len) return
      frames.push({ opcode: buf[0]! & 0x0f, payload: Buffer.from(buf.subarray(off, off + len)) })
      buf = buf.subarray(off + len)
    }
  })
  socket.write(handshakeRequest(path))
  if (firstBytes) socket.write(firstBytes)
  return {
    socket,
    frames,
    get closed() {
      return closed
    },
    messages: () => frames.filter((f) => f.opcode === 1).map((f) => f.payload.toString('utf8')),
    closeCode: () => frames.find((f) => f.opcode === 8)?.payload.readUInt16BE(0),
    send: (b: Buffer) => socket.write(b),
  }
}

const get = (port: number) =>
  new Promise<number>((resolve, reject) => {
    const req = request({ port, host: 'localhost', path: '/' }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })

describe('server hardening', () => {
  it('survives a malformed room URL, non-object JSON and bad payloads', async () => {
    const server = startServer({ port: 18811, log: () => {} })
    await tick(80)
    const bad = rawClient(18811, '/%E0%A4%A')
    for (let i = 0; i < 60 && bad.closeCode() === undefined; i++) await tick(50)
    expect(bad.closeCode()).toBe(1008)
    const c = rawClient(18811, '/room')
    await tick(60)
    for (const junk of ['null', '5', '"x"', '[]', '{"t":"ops","from":"x","ops":5}', '{"t":"state","from":"x","state":null}', '{"t":"hello"}']) c.send(text(junk))
    await tick(80)
    // Still serving, and the socket that sent junk is still usable.
    expect(await get(18811)).toBe(200)
    c.send(text(JSON.stringify({ t: 'hello', from: 'ok', room: 'room' })))
    // Poll rather than guess a delay: a loaded machine can be slow to answer.
    for (let i = 0; i < 40 && !c.messages().some((m) => (JSON.parse(m) as Message).t === 'state'); i++) await tick(50)
    expect(c.messages().some((m) => (JSON.parse(m) as Message).t === 'state')).toBe(true)
    c.socket.destroy()
    bad.socket.destroy()
    await server.close()
  })

  it('closes with 1007 on a text frame that is not valid UTF-8, and still reads valid multi-byte text', async () => {
    const server = startServer({ port: 18819, log: () => {} })
    await tick(80)
    const ok = rawClient(18819, '/r')
    const bad = rawClient(18819, '/r')
    await tick(60)
    ok.send(text(JSON.stringify({ t: 'hello', from: 'ok', room: 'r', note: 'مرحبا 👋' })))
    bad.send(maskedFrame(1, Buffer.from([0x7b, 0xff, 0xfe, 0x7d])))
    for (let i = 0; i < 40 && bad.closeCode() === undefined; i++) await tick(50)
    expect(bad.closeCode()).toBe(1007)
    expect(ok.closeCode()).toBeUndefined()
    ok.socket.destroy()
    bad.socket.destroy()
    await server.close()
  })

  it('tells peers a client left even when it never sent a hello (relay clients)', async () => {
    const server = startServer({ port: 18812, log: () => {} })
    await tick(80)
    const a = rawClient(18812, '/r')
    const b = rawClient(18812, '/r')
    await tick(60)
    const presence = { user: { id: 'A', name: 'A', color: '#000' }, cursor: null, pageId: 'p', selectedIds: [], viewport: { x: 0, y: 0, w: 1, h: 1 }, laser: [], tool: 'select', editingId: null, time: 1 }
    a.send(text(JSON.stringify({ t: 'presence', from: 'A', presence })))
    await tick(60)
    a.socket.destroy()
    await tick(100)
    expect(b.messages().map((m) => JSON.parse(m) as Message)).toContainEqual({ t: 'bye', from: 'A' })
    b.socket.destroy()
    await server.close()
  })

  it('reads frames that arrive in the same packet as the upgrade request', async () => {
    const server = startServer({ port: 18813, log: () => {} })
    await tick(80)
    const listener = rawClient(18813, '/r')
    await tick(60)
    const hello = JSON.stringify({ t: 'hello', from: 'Z', room: 'r' })
    // Handshake and first frame in one write.
    const sock = netConnect(18813, 'localhost')
    sock.on('error', () => {})
    sock.write(Buffer.concat([Buffer.from(handshakeRequest('/r')), text(hello)]))
    await tick(120)
    expect(listener.messages().map((m) => (JSON.parse(m) as Message).t)).toContain('hello')
    sock.destroy()
    listener.socket.destroy()
    await server.close()
  })

  it('reassembles fragmented messages across TCP chunks, answering pings in between', async () => {
    const server = startServer({ port: 18814, log: () => {} })
    await tick(80)
    const listener = rawClient(18814, '/r')
    const sender = rawClient(18814, '/r')
    await tick(60)
    const json = JSON.stringify({ t: 'presence', from: 'S', presence: { note: 'x'.repeat(300) } })
    const half = Math.floor(json.length / 2)
    const f1 = text(json.slice(0, half), false)
    const ping = maskedFrame(9, Buffer.from('hi'))
    const f2 = maskedFrame(0, Buffer.from(json.slice(half)), true)
    const all = Buffer.concat([f1, ping, f2])
    for (let i = 0; i < all.length; i += 7) sender.send(all.subarray(i, i + 7))
    await tick(150)
    expect(listener.messages()).toEqual([json])
    expect(sender.frames.some((f) => f.opcode === 0xa && f.payload.toString() === 'hi')).toBe(true)
    listener.socket.destroy()
    sender.socket.destroy()
    await server.close()
  })

  it('rejects protocol violations: stray continuation, fragmented control frame, reserved bits', async () => {
    const server = startServer({ port: 18815, log: () => {} })
    await tick(80)
    const stray = rawClient(18815, '/r')
    const ctl = rawClient(18815, '/r')
    const rsv = rawClient(18815, '/r')
    await tick(60)
    stray.send(maskedFrame(0, Buffer.from('oops'), true))
    ctl.send(maskedFrame(9, Buffer.from('p'), false))
    const withRsv = text('{}')
    withRsv[0]! |= 0x40
    rsv.send(withRsv)
    await tick(100)
    expect(stray.closeCode()).toBe(1002)
    expect(ctl.closeCode()).toBe(1002)
    expect(rsv.closeCode()).toBe(1002)
    await server.close()
  })

  it('does not buffer or deliver more after it closed a connection for being too big', async () => {
    const server = startServer({ port: 18816, log: () => {}, maxPayload: 1000 })
    await tick(80)
    const listener = rawClient(18816, '/r')
    const big = rawClient(18816, '/r')
    await tick(60)
    big.send(maskedFrame(1, Buffer.alloc(900, 97), false))
    big.send(maskedFrame(0, Buffer.alloc(900, 97), true))
    for (let i = 0; i < 60 && big.closeCode() === undefined; i++) await tick(50)
    expect(big.closeCode()).toBe(1009)
    big.send(text('{"t":"presence","from":"X","presence":{}}'))
    await tick(60)
    expect(listener.messages()).toEqual([])
    listener.socket.destroy()
    big.socket.destroy()
    await server.close()
  })
})

// ---- CollabClient lifecycle ----
function spyTransport() {
  const calls: string[] = []
  let status: TransportStatus = 'offline'
  const t: Transport = {
    get status() {
      return status
    },
    send: (m) => void calls.push(`send:${m.t}`),
    onMessage: () => () => {},
    onStatus: () => () => {},
    connect: () => {
      calls.push('connect')
      status = 'online'
    },
    disconnect: () => {
      calls.push('disconnect')
      status = 'offline'
    },
  }
  return { t, calls }
}

describe('CollabClient lifecycle', () => {
  it('stop() before the cache has been read keeps the client from connecting afterwards', async () => {
    const store = new Map<string, string>()
    const cache = {
      get: async (k: string) => (await tick(10), store.get(k) ?? null),
      set: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    }
    const { t, calls } = spyTransport()
    const editor = createEditor({ clientId: 'S' })
    const client = new CollabClient(editor, t, { room: 'r', cache: cache as never }).start()
    client.stop()
    await tick(60)
    expect(calls).not.toContain('connect')
    editor.createShape({ type: 'geo', x: 1, y: 1 })
    await tick(60)
    expect(calls.filter((c) => c === 'send:ops')).toHaveLength(0)
  })

  it('a cache read that finishes after stop() is not applied to the editor', async () => {
    const source = createEditor({ clientId: 'src' })
    source.createShape({ type: 'geo', x: 5, y: 5 })
    const { SyncDoc } = await import('../../src/core/index')
    const doc = new SyncDoc('cache')
    doc.fromLocalDiff({ added: Object.fromEntries(source.getCurrentPageShapes().map((x) => [x.id, x])), updated: {}, removed: {} })
    const cache = {
      get: async () => (await tick(10), JSON.stringify(doc.getState())),
      set: async () => {},
      delete: async () => {},
    }
    const { t } = spyTransport()
    const editor = createEditor({ clientId: 'T' })
    const client = new CollabClient(editor, t, { room: 'r', cache: cache as never }).start()
    client.stop()
    await tick(60)
    expect(editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('starting twice does not double-subscribe', async () => {
    const [ta, tb] = createMemoryTransportPair()
    let msgs = 0
    const orig = ta.onMessage.bind(ta)
    ta.onMessage = (fn) => (msgs++, orig(fn))
    void tb
    const client = new CollabClient(createEditor({ clientId: 'D' }), ta, { room: 'r' })
    client.start()
    client.start()
    expect(msgs).toBe(1)
    client.stop()
  })
})

describe('presence from the network is untrusted data', () => {
  const good = (over: Partial<Presence> = {}): Presence => ({ user: { id: 'P', name: 'Pat', color: '#1c7ed6' }, cursor: { x: 1, y: 2 }, pageId: 'page:x', selectedIds: [], viewport: { x: 0, y: 0, w: 100, h: 100 }, laser: [], tool: 'select', editingId: null, time: 5, ...over })

  it('drops malformed presence and neutralizes hostile colors', async () => {
    const [ta, tb] = createMemoryTransportPair()
    const e = createEditor({ clientId: 'A' })
    const client = new CollabClient(e, ta, { room: 'r' }).start()
    tb.connect()
    const send = (presence: unknown) => tb.send({ t: 'presence', from: 'P', presence } as Message)
    send(null)
    send({ user: null })
    send(good({ user: { id: 'P', name: 5 as never, color: '#000' } }))
    await tick()
    expect(client.peers.size).toBe(0)
    send(good({ user: { id: 'P', name: 'Pat', color: 'red;background:url(//evil.test/x)' } }))
    await tick()
    const color = client.peers.get('P')!.presence.user.color
    expect(color).toMatch(/^#[0-9a-f]{3,8}$/i)
    send(good({ time: 6, viewport: { x: 0, y: 0, w: -5, h: 10 }, selectedIds: [1, 'ok'] as never, laser: [{ x: 'a', y: 1, t: 1 }] as never }))
    await tick()
    const p = client.peers.get('P')!.presence
    expect(p.viewport).toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(p.selectedIds).toEqual(['ok'])
    expect(p.laser).toEqual([])
    client.stop()
  })

  it('a restarted peer (clock back at zero) is not ignored after its hello', async () => {
    const [ta, tb] = createMemoryTransportPair()
    const e = createEditor({ clientId: 'A' })
    const client = new CollabClient(e, ta, { room: 'r' }).start()
    tb.connect()
    tb.send({ t: 'presence', from: 'P', presence: good({ time: 900_000, cursor: { x: 9, y: 9 } }) })
    await tick()
    expect(client.peers.get('P')!.presence.cursor).toEqual({ x: 9, y: 9 })
    tb.send({ t: 'hello', from: 'P', room: 'r', presence: good({ time: 12, cursor: { x: 1, y: 1 } }) })
    await tick()
    expect(client.peers.get('P')!.presence.cursor).toEqual({ x: 1, y: 1 })
    client.stop()
  })
})

// ---- WebSocketTransport ----
class FakeWS {
  static all: FakeWS[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeWS.all.push(this)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  send(d: string) {
    this.sent.push(d)
  }
  close() {
    this.readyState = 3
    // Real sockets report the close later.
    setTimeout(() => this.onclose?.(), 0)
  }
}

describe('WebSocketTransport', () => {
  const mk = () => {
    FakeWS.all = []
    return new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never })
  }

  it('connect() twice opens one socket', () => {
    const t = mk()
    t.connect()
    t.connect()
    expect(FakeWS.all).toHaveLength(1)
    t.disconnect()
  })

  it('a late close from a replaced socket does not tear down or duplicate the new one', async () => {
    const t = mk()
    t.connect()
    FakeWS.all[0]!.open()
    t.disconnect()
    t.connect()
    expect(FakeWS.all).toHaveLength(2)
    FakeWS.all[1]!.open()
    await tick(20) // the first socket's close arrives now
    expect(t.status).toBe('online')
    await tick(1300)
    expect(FakeWS.all).toHaveLength(2)
    t.disconnect()
  })

  it('does not replay a stale bye or hello after reconnecting, and keeps only the newest state', async () => {
    const t = mk()
    t.connect()
    // Still connecting: these would be queued.
    t.send({ t: 'hello', from: 'A', room: 'r' })
    t.send({ t: 'state', from: 'A', state: { records: {}, v: 1 } as never })
    t.send({ t: 'state', from: 'A', state: { records: {}, v: 2 } as never })
    t.send({ t: 'ops', from: 'A', ops: [] })
    t.send({ t: 'bye', from: 'A' })
    FakeWS.all[0]!.open()
    const kinds = FakeWS.all[0]!.sent.map((s) => (JSON.parse(s) as Message).t)
    expect(kinds).toEqual(['state', 'ops'])
    expect((JSON.parse(FakeWS.all[0]!.sent[0]!) as { state: { v: number } }).state.v).toBe(2)
    t.disconnect()
  })
})

// ---- Convex ----
import { canvasflowFunctions, ConvexTransport, type ConvexClientLike } from '../../src/convex'

describe('Convex adapter review', () => {
  type Row = Record<string, any> & { _id: string }
  function fake(opts: { authorize?: (ctx: unknown, room: string, access: string) => void; fns?: Record<string, unknown> } = {}) {
    const tables = new Map<string, Row[]>()
    let id = 0
    const table = (n: string) => tables.get(n) ?? (tables.set(n, []), tables.get(n)!)
    const db = {
      query(name: string) {
        let rows = [...table(name)]
        let desc = false
        const api = {
          withIndex(_i: string, f: (q: any) => any) {
            const conds: ((r: Row) => boolean)[] = []
            const q: any = { eq: (k: string, v: any) => (conds.push((r) => r[k] === v), q), gt: (k: string, v: any) => (conds.push((r) => r[k] > v), q), lt: (k: string, v: any) => (conds.push((r) => r[k] < v), q), lte: (k: string, v: any) => (conds.push((r) => r[k] <= v), q) }
            f(q)
            rows = rows.filter((r) => conds.every((c) => c(r))).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
            return api
          },
          order: (o: string) => ((desc = o === 'desc'), api),
          first: async () => (desc ? rows[rows.length - 1] : rows[0]) ?? null,
          collect: async () => (desc ? rows.slice().reverse() : rows),
          take: async (n: number) => (desc ? rows.slice().reverse() : rows).slice(0, n),
          async *[Symbol.asyncIterator]() {
            yield* desc ? rows.slice().reverse() : rows
          },
        }
        return api
      },
      insert: async (name: string, doc: any) => {
        const row = { ...doc, _id: `${name}:${++id}` }
        table(name).push(row)
        return row._id
      },
      patch: async (rid: string, p: any) => {
        for (const rows of tables.values()) Object.assign(rows.find((x) => x._id === rid) ?? {}, p)
      },
      delete: async (rid: string) => {
        for (const [k, rows] of tables) tables.set(k, rows.filter((x) => x._id !== rid))
      },
    }
    const v = new Proxy({}, { get: () => () => ({}) }) as any
    const fns = canvasflowFunctions({ query: (d: any) => d, mutation: (d: any) => d, v, authorize: opts.authorize as never, ...opts.fns })
    const ctx = { db }
    return { fns, tables, db, ctx }
  }

  it('push rejects entries no client could read, and counts bytes not UTF-16 units', async () => {
    const { fns, tables, ctx } = fake()
    const push = (kind: string, payload: string) => (fns.push as any).handler(ctx, { room: 'r', clientId: 'c', kind, payload })
    await expect(push('ops', 'not json')).rejects.toThrow(/malformed/)
    await expect(push('ops', '{"a":1}')).rejects.toThrow(/malformed/)
    await expect(push('state', '[]')).rejects.toThrow(/malformed/)
    await expect(push('state', '{"x":1}')).rejects.toThrow(/malformed/)
    // 400 000 three-byte characters = 1.2 MB over the wire but only 400 000 UTF-16 units.
    await expect(push('ops', JSON.stringify(['€'.repeat(400_000)]))).rejects.toThrow(/too large/)
    expect(tables.get('cf_log') ?? []).toHaveLength(0)
    await push('ops', '[]')
    await push('state', '{"records":{},"clock":0}')
    expect(tables.get('cf_log')).toHaveLength(2)
  })

  it('leave goes through authorize like every other call', async () => {
    const seen: string[] = []
    const { fns, ctx } = fake({ authorize: (_c, _r, access) => void seen.push(access) })
    await (fns.leave as any).handler(ctx, { room: 'r', clientId: 'c' })
    expect(seen).toEqual(['read'])
    const denied = fake({
      authorize: () => {
        throw new Error('nope')
      },
    })
    await expect((denied.fns.leave as any).handler(denied.ctx, { room: 'r', clientId: 'victim' })).rejects.toThrow('nope')
  })

  function client(f: ReturnType<typeof fake>, counters: { loads: number; subs: number; unsubs: number }): ConvexClientLike {
    return {
      query: async (fn, args) => {
        counters.loads++
        await tick(10)
        return fn.handler(f.ctx, args)
      },
      mutation: async (fn, args) => fn.handler(f.ctx, args),
      onUpdate(fn, args, cb) {
        counters.subs++
        void fn.handler(f.ctx, args).then(cb)
        return () => void counters.unsubs++
      },
    }
  }

  it('disconnect() ends a load that is still in flight and the retry loop', async () => {
    const f = fake()
    const counters = { loads: 0, subs: 0, unsubs: 0 }
    const t = new ConvexTransport(client(f, counters), f.fns as never, 'r')
    t.connect()
    t.disconnect()
    await tick(60)
    // Only the presence subscription was made (and removed); the load that finished afterwards did not subscribe to pulls or go online.
    expect(counters.subs).toBe(1)
    expect(t.status).toBe('offline')
    // A load that fails must not retry once disconnected.
    const failing: ConvexClientLike = { ...client(f, counters), query: async () => Promise.reject(new Error('down')) }
    const t2 = new ConvexTransport(failing, f.fns as never, 'r', { onError: () => {} })
    t2.connect()
    await tick(10)
    t2.disconnect()
    const before = counters.subs
    await tick(20)
    expect(counters.subs).toBe(before)
  })

  it('connect() twice subscribes once', async () => {
    const f = fake()
    const counters = { loads: 0, subs: 0, unsubs: 0 }
    const t = new ConvexTransport(client(f, counters), f.fns as never, 'r')
    t.connect()
    t.connect()
    await tick(60)
    expect(counters.loads).toBe(1)
    expect(counters.subs).toBe(2) // presence + pull
    t.disconnect()
  })

  it('a compaction step stops at its byte budget and schedules the next one', async () => {
    const scheduled: unknown[][] = []
    const { fns, tables, ctx } = fake({ fns: { compactEvery: 1000, compactBytes: 250, compactRef: 'ref:compact' } })
    const c = { ...ctx, scheduler: { runAfter: async (...a: unknown[]) => void scheduled.push(a) } }
    const push = (payload: string) => (fns.push as any).handler(c, { room: 'r', clientId: 'c', kind: 'ops', payload })
    // 100-byte entries against a 250-byte budget: two per step.
    for (let i = 0; i < 5; i++) await push('[' + ' '.repeat(98) + ']')
    const step = () => (fns.compact as any).handler(c, { room: 'r' })
    expect(await step()).toEqual({ done: false, upToSeq: 2 })
    expect(tables.get('cf_log')).toHaveLength(3)
    expect(scheduled).toEqual([[0, 'ref:compact', { room: 'r' }]])
    expect(await step()).toEqual({ done: false, upToSeq: 4 })
    expect(await step()).toEqual({ done: true, upToSeq: 5 })
    expect(tables.get('cf_log')).toHaveLength(0)
    expect(tables.get('cf_snapshot_heads')).toHaveLength(1)
    expect(tables.get('cf_snapshot_heads')![0]).toMatchObject({ format: 2, upToSeq: 5 })
    // An entry bigger than the whole budget is still folded (a step always makes progress).
    await push('[' + ' '.repeat(400) + ']')
    expect(await step()).toEqual({ done: true, upToSeq: 6 })
  })

  it('pull answers with a bounded batch so a big backlog does not exceed Convex limits', async () => {
    const { fns, ctx } = fake({ fns: { compactEvery: 1000, compactBytes: 250 } })
    for (let i = 0; i < 4; i++) await (fns.push as any).handler(ctx, { room: 'r', clientId: 'c', kind: 'ops', payload: '[' + ' '.repeat(98) + ']' })
    const r = await (fns.pull as any).handler(ctx, { room: 'r', after: 0 })
    expect(r.entries.map((e: { seq: number }) => e.seq)).toEqual([1, 2])
  })

  describe('presence limits', () => {
    const presence = (n: { laser?: number; ids?: number }): Presence => ({
      user: { id: 'u', name: 'U', color: '#000' },
      cursor: null,
      pageId: 'page:1',
      selectedIds: Array.from({ length: n.ids ?? 0 }, (_, i) => `shape:${String(i).padStart(120, 'x')}`),
      viewport: { x: 0, y: 0, w: 1, h: 1 },
      laser: Array.from({ length: n.laser ?? 0 }, (_, i) => ({ x: i, y: i, t: i })),
      tool: 'select',
      editingId: null,
      time: 1,
    })
    const setup = () => {
      const sent: string[] = []
      const errors: Error[] = []
      const c: ConvexClientLike = {
        query: async () => ({ state: '{"records":{},"clock":0}', seq: 0 }),
        mutation: async (_fn, args) => void sent.push(args.presence),
        onUpdate: () => () => {},
      }
      const t = new ConvexTransport(c, { setPresence: 'p' } as never, 'r', { presenceInterval: 1, onError: (e) => errors.push(e as Error) })
      return { t, sent, errors }
    }

    it('thins an oversize presence and reports it once, instead of sending what the server would refuse', async () => {
      const { t, sent, errors } = setup()
      // 600 ids of 130 bytes = 78 KB: over the 64 KB limit; the laser trail and a part of the selection go.
      t.send({ t: 'presence', from: 'u', presence: presence({ ids: 600, laser: 200 }) })
      await tick(20)
      expect(sent).toHaveLength(1)
      expect(Buffer.byteLength(sent[0]!)).toBeLessThanOrEqual(64_000)
      expect((JSON.parse(sent[0]!) as Presence).laser.length).toBeLessThanOrEqual(20)
      expect(errors).toHaveLength(1)
      expect(errors[0]!.message).toMatch(/presence is \d+ bytes/)
      // Still oversize: the same trouble is not reported again.
      t.send({ t: 'presence', from: 'u', presence: presence({ ids: 600 }) })
      await tick(20)
      expect(errors).toHaveLength(1)
      // A presence that fits goes out whole and re-arms the report.
      t.send({ t: 'presence', from: 'u', presence: presence({ ids: 2 }) })
      await tick(20)
      expect((JSON.parse(sent.at(-1)!) as Presence).selectedIds).toHaveLength(2)
      t.send({ t: 'presence', from: 'u', presence: presence({ ids: 600 }) })
      await tick(20)
      expect(errors).toHaveLength(2)
    })

    it('does not send a presence that stays oversize after thinning, and says so', async () => {
      const { t, sent, errors } = setup()
      const p = presence({})
      p.user.name = 'n'.repeat(70_000)
      t.send({ t: 'presence', from: 'u', presence: p })
      await tick(20)
      expect(sent).toHaveLength(0)
      expect(errors[0]!.message).toMatch(/not sent/)
    })

    it('reports a rejected presence mutation once instead of swallowing it', async () => {
      const errors: unknown[] = []
      const c: ConvexClientLike = { query: async () => ({}), mutation: async () => Promise.reject(new Error('denied')), onUpdate: () => () => {} }
      const t = new ConvexTransport(c, { setPresence: 'p' } as never, 'r', { presenceInterval: 1, onError: (e) => errors.push(e) })
      for (let i = 0; i < 3; i++) {
        t.send({ t: 'presence', from: 'u', presence: presence({}) })
        await tick(15)
      }
      expect(errors).toHaveLength(1)
      expect((errors[0] as Error).message).toBe('denied')
    })

    it('CollabClient caps laser points, ids and string lengths before sending', async () => {
      const editor = createEditor({ clientId: 'big' })
      const sent: Presence[] = []
      const [a] = createMemoryTransportPair()
      const real = a.send.bind(a)
      a.send = (m: Message) => (m.t === 'presence' && sent.push(m.presence), real(m))
      const client = new CollabClient(editor, a, { room: 'r', presenceInterval: 1, user: { name: 'x'.repeat(500) } })
      client.start()
      a.connect()
      await tick(20)
      editor.updateState({ laser: Array.from({ length: 900 }, (_, i) => ({ x: i, y: i, t: i })) })
      const ids = Array.from({ length: 700 }, (_, i) => editor.createShape({ type: 'geo', x: i, y: 0 }))
      editor.select(...ids)
      await tick(40)
      const last = sent.at(-1)!
      expect(last.laser.length).toBeLessThanOrEqual(200)
      expect(last.laser.at(-1)!.t).toBe(899)
      expect(last.selectedIds.length).toBeLessThanOrEqual(500)
      expect(last.user.name.length).toBe(64)
      client.stop()
    })
  })

  it('an unreadable log entry is skipped, not allowed to stall the ones behind it', async () => {
    const f = fake()
    // Entries written by something other than this adapter (no validation) before the room is first loaded.
    await f.db.insert('cf_log', { room: 'r', seq: 1, clientId: 'x', kind: 'ops', payload: 'garbage' })
    const counters = { loads: 0, subs: 0, unsubs: 0 }
    const base = client(f, counters)
    const errors: unknown[] = []
    const got: Message[] = []
    const c: ConvexClientLike = {
      ...base,
      // Two more entries arrive just after the room loaded: a bad one, then a good one.
      query: async (fn, args) => {
        const r = await base.query(fn, args)
        await f.db.insert('cf_log', { room: 'r', seq: 2, clientId: 'x', kind: 'ops', payload: 'garbage' })
        await f.db.insert('cf_log', { room: 'r', seq: 3, clientId: 'x', kind: 'ops', payload: '[]' })
        return r
      },
    }
    const t = new ConvexTransport(c, f.fns as never, 'r', { onError: (e) => errors.push(e) })
    t.onMessage((m) => got.push(m))
    t.connect()
    await tick(80)
    // The room still loads although its log holds an unreadable entry.
    expect(t.status).toBe('online')
    expect(got.some((m) => m.t === 'state')).toBe(true)
    expect(errors.length).toBeGreaterThan(0)
    expect(got.filter((m) => m.t === 'ops')).toHaveLength(1)
    t.disconnect()
  })
})

describe('relay limits', () => {
  it('authorize can refuse, and buffers a hello sent while it decides', async () => {
    const server = startServer({ port: 18821, log: () => {}, authorize: async (_req, room) => (await tick(30), room !== 'secret') })
    await tick(80)
    const no = rawClient(18821, '/secret')
    const yes = rawClient(18821, '/open', text(JSON.stringify({ t: 'hello', from: 'H', room: 'open' })))
    await tick(150)
    expect(no.closeCode()).toBe(1008)
    expect(yes.messages().some((m) => (JSON.parse(m) as Message).t === 'state')).toBe(true)
    expect(server.rooms.has('secret')).toBe(false)
    no.socket.destroy()
    yes.socket.destroy()
    await server.close()
  })

  it('refuses rooms past maxRooms and frees empty memory-only rooms after the grace period', async () => {
    const server = startServer({ port: 18822, log: () => {}, maxRooms: 1, idleRoomMs: 50 })
    await tick(80)
    const a = rawClient(18822, '/one')
    await tick(60)
    const b = rawClient(18822, '/two')
    await tick(60)
    expect(b.closeCode()).toBe(1013)
    a.socket.destroy()
    await tick(150)
    expect(server.rooms.size).toBe(0)
    b.socket.destroy()
    await server.close()
  })
})

describe('WebSocketTransport backoff', () => {
  it('a server that accepts and drops at once does not reset the backoff', async () => {
    FakeWS.all = []
    const t = new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never, maxDelay: 60_000, connectTimeoutMs: 0 })
    t.connect()
    const delays: number[] = []
    const real = globalThis.setTimeout
    const spy = ((fn: () => void, ms?: number) => {
      if ((ms ?? 0) >= 100) delays.push(ms!)
      return real(fn, 0)
    }) as typeof setTimeout
    globalThis.setTimeout = spy
    try {
      for (let i = 0; i < 4; i++) {
        const ws = FakeWS.all.at(-1)!
        ws.open()
        ws.close()
        // close reports on the next tick, then the reconnect timer fires on the one after.
        for (let k = 0; k < 3; k++) await tick(5)
      }
    } finally {
      globalThis.setTimeout = real
    }
    t.disconnect()
    expect(delays.length).toBeGreaterThanOrEqual(3)
    expect(delays[2]!).toBeGreaterThan(delays[0]! * 2)
  })

  it('an unusable URL backs off instead of throwing', () => {
    class Throwing {
      constructor() {
        throw new SyntaxError('bad url')
      }
    }
    const t = new WebSocketTransport('nope', { WebSocket: Throwing as never })
    expect(() => t.connect()).not.toThrow()
    t.disconnect()
  })
})
