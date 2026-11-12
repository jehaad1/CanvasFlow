import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect as netConnect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncDoc, type AnyRecord, type SyncOp } from '../../src/core'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'
import { WebSocketTransport } from '../../src/collab/transports'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

// ---- a minimal raw WebSocket client, so tests control the exact bytes on the wire ----
function maskedFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4)
  const len = payload.length
  const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | opcode
  if (len < 126) head[1] = 0x80 | len
  else if (len < 65536) {
    head[1] = 0x80 | 126
    head.writeUInt16BE(len, 2)
  } else {
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(len), 2)
  }
  const body = Buffer.from(payload)
  for (let i = 0; i < body.length; i++) body[i]! ^= mask[i & 3]!
  return Buffer.concat([head, mask, body])
}
const text = (s: string) => maskedFrame(1, Buffer.from(s))

function rawClient(port: number, path: string, opts: { halfOpen?: boolean } = {}) {
  const frames: { opcode: number; payload: Buffer }[] = []
  let buf = Buffer.alloc(0)
  let upgraded = false
  const socket: Socket = netConnect({ port, host: 'localhost', allowHalfOpen: opts.halfOpen })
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
  const key = randomBytes(16).toString('base64')
  socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
  return {
    socket,
    frames,
    get closed() {
      return closed
    },
    messages: () => frames.filter((f) => f.opcode === 1).map((f) => f.payload.toString('utf8')),
    closeCode: () => frames.find((f) => f.opcode === 8)?.payload.readUInt16BE(0),
    closeReason: () => frames.find((f) => f.opcode === 8)?.payload.subarray(2).toString('utf8'),
    send: (b: Buffer) => socket.write(b),
  }
}

const rec = (id: string, x: number, pad = 0): AnyRecord => ({ id, typeName: 'shape', x, y: 0, props: { w: 1, pad: 'p'.repeat(pad) }, meta: {} }) as unknown as AnyRecord
const putOps = (from: string, id: string, pad = 0): string => {
  const doc = new SyncDoc(from)
  const ops = doc.fromLocalDiff({ added: { [id]: rec(id, 1, pad) }, updated: {}, removed: {} })
  return JSON.stringify({ t: 'ops', from, ops } satisfies Message)
}
const hello = (from: string, room: string) => JSON.stringify({ t: 'hello', from, room })
const presenceMsg = (from: string) => JSON.stringify({ t: 'presence', from, presence: { cursor: null } })

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cf-limits-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('server: clients per room', () => {
  it('closes joins past maxClientsPerRoom with 1013, and lets one in when a slot frees', async () => {
    const server = startServer({ port: 19201, log: () => {}, maxClientsPerRoom: 2 })
    await tick(80)
    const a = rawClient(19201, '/full')
    const b = rawClient(19201, '/full')
    await tick(80)
    const c = rawClient(19201, '/full')
    await tick(100)
    expect(c.closeCode()).toBe(1013)
    expect(server.rooms.get('full')!.clients.size).toBe(2)
    // Another room is unaffected.
    const other = rawClient(19201, '/other')
    await tick(80)
    expect(other.closeCode()).toBeUndefined()
    a.socket.destroy()
    await tick(100)
    const d = rawClient(19201, '/full')
    d.send(text(hello('d', 'full')))
    await tick(100)
    expect(d.closeCode()).toBeUndefined()
    expect(d.messages().some((m) => (JSON.parse(m) as Message).t === 'state')).toBe(true)
    for (const s of [b, c, d, other]) s.socket.destroy()
    await server.close()
  })

  it('defaults to 200 clients per room', async () => {
    const server = startServer({ port: 19202, log: () => {} })
    await tick(80)
    const clients = Array.from({ length: 3 }, () => rawClient(19202, '/r'))
    await tick(100)
    expect(clients.every((c) => c.closeCode() === undefined)).toBe(true)
    for (const c of clients) c.socket.destroy()
    await server.close()
  })
})

describe('server: message rate limit', () => {
  it('closes a connection that floods past its allowance with 1008 "rate limit"', async () => {
    const server = startServer({ port: 19203, log: () => {}, maxMessagesPerSecond: 20 })
    await tick(80)
    const flood = rawClient(19203, '/r')
    const calm = rawClient(19203, '/r')
    await tick(60)
    for (let i = 0; i < 300; i++) flood.send(text(presenceMsg('flood')))
    await tick(200)
    expect(flood.closeCode()).toBe(1008)
    expect(flood.closeReason()).toBe('rate limit')
    // The neighbour is untouched and the room still works.
    calm.send(text(hello('calm', 'r')))
    await tick(100)
    expect(calm.closeCode()).toBeUndefined()
    expect(calm.messages().some((m) => (JSON.parse(m) as Message).t === 'state')).toBe(true)
    flood.socket.destroy()
    calm.socket.destroy()
    await server.close()
  })

  it('allows a burst and a steady pace within the limit', async () => {
    const server = startServer({ port: 19204, log: () => {}, maxMessagesPerSecond: 50 })
    await tick(80)
    const c = rawClient(19204, '/r')
    await tick(60)
    for (let i = 0; i < 60; i++) c.send(text(presenceMsg('c')))
    await tick(250)
    expect(c.closeCode()).toBeUndefined()
    c.socket.destroy()
    await server.close()
  })

  it('the default tolerates a drag-heavy client (a few hundred messages at once)', async () => {
    const server = startServer({ port: 19205, log: () => {} })
    await tick(80)
    const c = rawClient(19205, '/r')
    await tick(60)
    for (let i = 0; i < 150; i++) c.send(text(presenceMsg('c')))
    await tick(200)
    expect(c.closeCode()).toBeUndefined()
    c.socket.destroy()
    await server.close()
  })

  it('applies to messages sent while authorization is pending, too', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const server = startServer({ port: 19206, log: () => {}, maxMessagesPerSecond: 10, authorize: async () => (await gate, true) })
    await tick(80)
    const c = rawClient(19206, '/r')
    await tick(40)
    for (let i = 0; i < 200; i++) c.send(text(presenceMsg('c')))
    await tick(150)
    expect(c.closeCode()).toBe(1008)
    release()
    c.socket.destroy()
    await server.close()
  })
})

describe('server: room size cap', () => {
  it('drops ops that would pass maxRoomBytes and closes the sender with 1009', async () => {
    const server = startServer({ port: 19207, log: () => {}, maxRoomBytes: 4000 })
    await tick(80)
    const writer = rawClient(19207, '/big')
    const reader = rawClient(19207, '/big')
    await tick(60)
    writer.send(text(putOps('w', 'shape:small', 10)))
    await tick(80)
    expect(writer.closeCode()).toBeUndefined()
    expect(server.rooms.get('big')!.doc.getRecords().map((r) => r.id)).toEqual(['shape:small'])
    writer.send(text(putOps('w', 'shape:huge', 20_000)))
    await tick(120)
    expect(writer.closeCode()).toBe(1009)
    // Dropped: neither kept nor relayed.
    expect(server.rooms.get('big')!.doc.getRecords().map((r) => r.id)).toEqual(['shape:small'])
    expect(reader.messages().some((m) => m.includes('shape:huge'))).toBe(false)
    // The room still serves others, with the small shape intact.
    reader.send(text(hello('r', 'big')))
    await tick(80)
    expect(reader.closeCode()).toBeUndefined()
    const state = reader.messages().map((m) => JSON.parse(m) as Message).find((m) => m.t === 'state')
    expect(state && state.t === 'state' && Object.keys(state.state.records)).toEqual(['shape:small'])
    writer.socket.destroy()
    reader.socket.destroy()
    await server.close()
  })

  it('an oversized full state is refused the same way', async () => {
    const server = startServer({ port: 19208, log: () => {}, maxRoomBytes: 3000 })
    await tick(80)
    const doc = new SyncDoc('w')
    doc.fromLocalDiff({ added: { 'shape:a': rec('shape:a', 1, 10_000) }, updated: {}, removed: {} })
    const c = rawClient(19208, '/big')
    await tick(60)
    c.send(text(JSON.stringify({ t: 'state', from: 'w', state: doc.getState() } satisfies Message)))
    await tick(120)
    expect(c.closeCode()).toBe(1009)
    expect(server.rooms.get('big')!.doc.getRecords()).toHaveLength(0)
    c.socket.destroy()
    await server.close()
  })

  it('edits that shrink or overwrite do not count against the cap forever', async () => {
    const server = startServer({ port: 19209, log: () => {}, maxRoomBytes: 6000 })
    await tick(80)
    const c = rawClient(19209, '/r')
    await tick(60)
    const doc = new SyncDoc('w')
    for (let i = 0; i < 40; i++) {
      const ops =
        i === 0
          ? doc.fromLocalDiff({ added: { 'shape:a': rec('shape:a', 0) }, updated: {}, removed: {} })
          : doc.fromLocalDiff({ added: {}, updated: { 'shape:a': [rec('shape:a', i - 1), rec('shape:a', i)] }, removed: {} })
      c.send(text(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message)))
    }
    await tick(300)
    expect(c.closeCode()).toBeUndefined()
    expect((server.rooms.get('r')!.doc.getRecords()[0] as unknown as { x: number }).x).toBe(39)
    c.socket.destroy()
    await server.close()
  })
})

describe('server: room files on case-insensitive filesystems', () => {
  const stateOf = (id: string) => {
    const d = new SyncDoc('seed')
    d.fromLocalDiff({ added: { [id]: rec(id, 7) }, updated: {}, removed: {} })
    return d.getState()
  }

  it('"Room" and "room" never share a file name', async () => {
    const dataDir = tmp()
    const server = startServer({ port: 19210, log: () => {}, dataDir })
    await tick(80)
    const upper = rawClient(19210, '/Room')
    const lower = rawClient(19210, '/room')
    await tick(60)
    upper.send(text(putOps('u', 'shape:upper')))
    lower.send(text(putOps('l', 'shape:lower')))
    await tick(100)
    upper.socket.destroy()
    lower.socket.destroy()
    await tick(150)
    await server.close()
    const files = readdirSync(dataDir).filter((f) => f.endsWith('.json'))
    expect(files).toHaveLength(2)
    expect(new Set(files.map((f) => f.toLowerCase())).size).toBe(2)
    // And they load back apart.
    const again = startServer({ port: 19211, log: () => {}, dataDir })
    await tick(80)
    const u = rawClient(19211, '/Room')
    const l = rawClient(19211, '/room')
    await tick(60)
    u.send(text(hello('u2', 'Room')))
    l.send(text(hello('l2', 'room')))
    await tick(100)
    const ids = (c: ReturnType<typeof rawClient>) => {
      const m = c.messages().map((x) => JSON.parse(x) as Message).find((x) => x.t === 'state')
      return m && m.t === 'state' ? Object.keys(m.state.records) : []
    }
    expect(ids(u)).toEqual(['shape:upper'])
    expect(ids(l)).toEqual(['shape:lower'])
    u.socket.destroy()
    l.socket.destroy()
    await again.close()
  })

  it('names that are already lowercase keep their file name (upgrade needs no migration)', async () => {
    const dataDir = tmp()
    const server = startServer({ port: 19212, log: () => {}, dataDir })
    await tick(80)
    const c = rawClient(19212, '/plain_room-1')
    await tick(60)
    c.send(text(putOps('u', 'shape:a')))
    await tick(100)
    c.socket.destroy()
    await tick(150)
    await server.close()
    expect(existsSync(join(dataDir, 'plain_room-1.json'))).toBe(true)
  })

  it('still reads an old exact-name file when the new one is missing, and saves under the new name', async () => {
    const dataDir = tmp()
    writeFileSync(join(dataDir, 'MixedCase.json'), JSON.stringify(stateOf('shape:legacy')))
    const server = startServer({ port: 19213, log: () => {}, dataDir })
    await tick(80)
    const c = rawClient(19213, '/MixedCase')
    await tick(60)
    c.send(text(hello('c', 'MixedCase')))
    await tick(100)
    const m = c.messages().map((x) => JSON.parse(x) as Message).find((x) => x.t === 'state')
    expect(m && m.t === 'state' && Object.keys(m.state.records)).toEqual(['shape:legacy'])
    c.send(text(putOps('c', 'shape:new')))
    await tick(100)
    c.socket.destroy()
    await tick(150)
    await server.close()
    const files = readdirSync(dataDir)
    // The new name now exists and holds both shapes; it wins from here on.
    const fresh = files.find((f) => f.endsWith('.json') && f !== 'MixedCase.json')
    expect(fresh).toBeTruthy()
    const again = startServer({ port: 19214, log: () => {}, dataDir })
    await tick(80)
    const d = rawClient(19214, '/MixedCase')
    await tick(60)
    d.send(text(hello('d', 'MixedCase')))
    await tick(100)
    const m2 = d.messages().map((x) => JSON.parse(x) as Message).find((x) => x.t === 'state')
    expect(m2 && m2.t === 'state' && Object.keys(m2.state.records).sort()).toEqual(['shape:legacy', 'shape:new'])
    d.socket.destroy()
    await again.close()
  })
})

describe('server: half-closed sockets', () => {
  it('destroys a socket that sent a close frame but never hung up', async () => {
    const server = startServer({ port: 19215, log: () => {}, closeTimeoutMs: 150 })
    await tick(80)
    // allowHalfOpen: after the server's FIN this client keeps its own side open forever.
    const c = rawClient(19215, '/r', { halfOpen: true })
    await tick(80)
    expect(server.rooms.get('r')!.clients.size).toBe(1)
    c.send(maskedFrame(8, Buffer.from([0x03, 0xe8])))
    await tick(60)
    expect(c.closeCode()).toBe(1000)
    // Within the timeout the server may still be waiting; after it, the connection is gone.
    await tick(300)
    // (This client never hangs up, so its own side stays open; what matters is that the server let go.)
    expect(server.rooms.get('r')?.clients.size ?? 0).toBe(0)
    await server.close()
  })

  it('a clean close still finishes at once and does not leave a timer that fires later', async () => {
    const server = startServer({ port: 19216, log: () => {}, closeTimeoutMs: 100 })
    await tick(80)
    const c = rawClient(19216, '/r')
    await tick(60)
    c.send(maskedFrame(8, Buffer.from([0x03, 0xe8])))
    await tick(80)
    expect(c.closed).toBe(true)
    await server.close()
  })
})

// ---- WebSocketTransport ----
class FakeWS {
  static all: FakeWS[] = []
  readyState = 0
  sent: string[] = []
  closeCalls = 0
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
    this.closeCalls++
    this.readyState = 3
    setTimeout(() => this.onclose?.(), 0)
  }
}

describe('WebSocketTransport connect timeout', () => {
  it('abandons a handshake that never finishes, backs off and tries again', async () => {
    FakeWS.all = []
    const t = new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never, connectTimeoutMs: 60, maxDelay: 30 })
    t.connect()
    expect(FakeWS.all).toHaveLength(1)
    expect(t.status).toBe('connecting')
    await tick(40)
    expect(FakeWS.all).toHaveLength(1)
    // Wait (without overshooting) for the retry's socket to exist.
    for (let i = 0; i < 100 && FakeWS.all.length < 2; i++) await tick(5)
    expect(FakeWS.all[0]!.closeCalls).toBeGreaterThan(0)
    expect(FakeWS.all.length).toBeGreaterThanOrEqual(2)
    // A hung socket that wakes up late is ignored.
    FakeWS.all[0]!.open()
    expect(t.status).not.toBe('online')
    // The retry that does connect works and flushes what was queued.
    t.send({ t: 'ops', from: 'a', ops: [] })
    const last = FakeWS.all[FakeWS.all.length - 1]!
    last.open()
    expect(t.status).toBe('online')
    expect(last.sent).toHaveLength(1)
    t.disconnect()
  })

  it('an opened socket is not killed by the timeout', async () => {
    FakeWS.all = []
    const t = new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never, connectTimeoutMs: 50 })
    t.connect()
    FakeWS.all[0]!.open()
    await tick(150)
    expect(FakeWS.all).toHaveLength(1)
    expect(FakeWS.all[0]!.closeCalls).toBe(0)
    expect(t.status).toBe('online')
    t.disconnect()
  })

  it('defaults to 10 seconds', () => {
    vi.useFakeTimers()
    try {
      FakeWS.all = []
      const t = new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never })
      t.connect()
      vi.advanceTimersByTime(9_000)
      expect(FakeWS.all[0]!.closeCalls).toBe(0)
      vi.advanceTimersByTime(1_500)
      expect(FakeWS.all[0]!.closeCalls).toBe(1)
      t.disconnect()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a long offline queue reaches the server as a few messages, not thousands', () => {
    FakeWS.all = []
    const t = new WebSocketTransport('ws://x/r', { WebSocket: FakeWS as never })
    const doc = new SyncDoc('a')
    for (let i = 0; i < 1000; i++) t.send({ t: 'ops', from: 'a', ops: doc.fromLocalDiff({ added: { [`shape:${i}`]: rec(`shape:${i}`, i) }, updated: {}, removed: {} }) })
    t.connect()
    FakeWS.all[0]!.open()
    expect(FakeWS.all[0]!.sent.length).toBeLessThan(20)
    // Nothing lost: replaying what was sent rebuilds every shape, in order.
    const replay = new SyncDoc('b')
    for (const raw of FakeWS.all[0]!.sent) {
      const m = JSON.parse(raw) as Message
      if (m.t === 'ops') replay.applyRemote(m.ops)
    }
    expect(replay.getRecords()).toHaveLength(1000)
    t.disconnect()
  })
})

// ---- ConvexTransport ----
const api = { load: 'load', pull: 'pull', push: 'push', presence: 'presence', setPresence: 'setPresence', leave: 'leave' }

describe('ConvexTransport reload backoff', () => {
  it('waits longer after each failed reload, up to 30 seconds, and starts over after a success', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    try {
      let queries = 0
      let failing = true
      const client: ConvexClientLike = {
        query: async () => {
          queries++
          if (failing) throw new Error('down')
          return { state: JSON.stringify({ records: {}, clock: 0 }), seq: 0 }
        },
        mutation: async () => undefined,
        onUpdate: () => () => {},
      }
      const t = new ConvexTransport(client, api, 'r', { onError: () => {} })
      t.connect()
      await vi.advanceTimersByTimeAsync(0)
      expect(queries).toBe(1)
      const gaps: number[] = []
      let last = 0
      let now = 0
      for (let i = 0; i < 9; i++) {
        // Find when the next attempt happens, 100 ms at a time.
        const before = queries
        while (queries === before && now < 200_000) {
          await vi.advanceTimersByTimeAsync(100)
          now += 100
        }
        gaps.push(now - last)
        last = now
      }
      // Strictly growing at first, never beyond the cap (plus the 100 ms probe step), and capped by the end.
      expect(gaps[1]!).toBeGreaterThan(gaps[0]! * 1.5)
      expect(gaps[2]!).toBeGreaterThan(gaps[1]! * 1.5)
      for (const g of gaps) expect(g).toBeLessThanOrEqual(30_100)
      expect(gaps[gaps.length - 1]!).toBeGreaterThanOrEqual(29_000)
      // Recovery resets the schedule.
      failing = false
      await vi.advanceTimersByTimeAsync(31_000)
      expect(t.status).toBe('online')
      t.disconnect()
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})

describe('ConvexTransport bounded offline outbox', () => {
  /** A client whose mutations hang until released, like Convex while the socket is down. */
  function offlineClient() {
    const pushes: { kind: string; payload: string; clientId: string }[] = []
    const waiting: (() => void)[] = []
    let online = false
    const client: ConvexClientLike = {
      query: async () => ({ state: JSON.stringify({ records: {}, clock: 0 }), seq: 0 }),
      mutation: async (fn, args) => {
        if (fn === 'push') {
          if (!online) await new Promise<void>((r) => waiting.push(r))
          pushes.push({ kind: args.kind, payload: args.payload, clientId: args.clientId })
        }
        return undefined
      },
      onUpdate: () => () => {},
    }
    return {
      client,
      pushes,
      pending: () => waiting.length,
      goOnline() {
        online = true
        for (const r of waiting.splice(0)) r()
      },
    }
  }

  function replayInto(doc: SyncDoc, pushes: { kind: string; payload: string }[]) {
    for (const p of pushes) {
      if (p.kind === 'ops') doc.applyRemote(JSON.parse(p.payload) as SyncOp[])
      else doc.mergeState(JSON.parse(p.payload))
    }
  }

  it('past the cap, queued ops become one full-state push and nothing is lost', async () => {
    const o = offlineClient()
    const t = new ConvexTransport(o.client, api, 'r', { onError: () => {}, maxOutboxBytes: 6_000 })
    t.connect()
    await tick(20)
    const author = new SyncDoc('a')
    for (let i = 0; i < 300; i++) {
      const id = `shape:${i % 40}`
      const ops = i < 40 ? author.fromLocalDiff({ added: { [id]: rec(id, i, 30) }, updated: {}, removed: {} }) : author.fromLocalDiff({ added: {}, updated: { [id]: [rec(id, i - 40, 30), rec(id, i, 30)] }, removed: {} })
      t.send({ t: 'ops', from: 'a', ops })
    }
    t.send({ t: 'ops', from: 'a', ops: author.fromLocalDiff({ added: {}, updated: {}, removed: { 'shape:3': rec('shape:3', 0) } }) })
    await tick(20)
    o.goOnline()
    await tick(100)
    // Far fewer pushes than the 301 sends, at least one of them a state, and the server-side result is identical.
    expect(o.pushes.length).toBeLessThan(120)
    expect(o.pushes.some((p) => p.kind === 'state')).toBe(true)
    const server = new SyncDoc('server')
    replayInto(server, o.pushes)
    const want = author.getRecords().map((r) => JSON.stringify(r)).sort()
    expect(server.getRecords().map((r) => JSON.stringify(r)).sort()).toEqual(want)
    expect(server.isAlive('shape:3')).toBe(false)
    t.disconnect()
  })

  it('stays in order and unchanged while under the cap', async () => {
    const o = offlineClient()
    const t = new ConvexTransport(o.client, api, 'r', { onError: () => {} })
    t.connect()
    await tick(20)
    const author = new SyncDoc('a')
    for (let i = 0; i < 5; i++) t.send({ t: 'ops', from: 'a', ops: author.fromLocalDiff({ added: { [`shape:${i}`]: rec(`shape:${i}`, i) }, updated: {}, removed: {} }) })
    await tick(20)
    o.goOnline()
    await tick(60)
    expect(o.pushes.map((p) => p.kind)).toEqual(['ops', 'ops', 'ops', 'ops', 'ops'])
    t.disconnect()
  })

  it('a cap that one document alone exceeds does not loop or lose data', async () => {
    const o = offlineClient()
    const t = new ConvexTransport(o.client, api, 'r', { onError: () => {}, maxOutboxBytes: 500 })
    t.connect()
    await tick(20)
    const author = new SyncDoc('a')
    for (let i = 0; i < 60; i++) t.send({ t: 'ops', from: 'a', ops: author.fromLocalDiff({ added: { [`shape:${i}`]: rec(`shape:${i}`, i, 50) }, updated: {}, removed: {} }) })
    await tick(20)
    o.goOnline()
    await tick(200)
    const server = new SyncDoc('server')
    replayInto(server, o.pushes)
    expect(server.getRecords()).toHaveLength(60)
    t.disconnect()
  })
})
