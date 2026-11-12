import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect as netConnect, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncDoc, createEditor, type AnyRecord } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { parseArgs } from '../../src/collab/args'
import type { Message, Presence, Transport, TransportStatus } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'
import { RelayTransport, WebSocketTransport, createMemoryTransportPair } from '../../src/collab/transports'
import { attachWebSocketServer } from '../../src/collab/ws-lite'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

const presenceOf = (time = 1): Presence => ({ user: { id: 'A', name: 'Ann', color: '#000' }, cursor: { x: 1, y: 2 }, pageId: 'page:1', selectedIds: [], viewport: { x: 0, y: 0, w: 1, h: 1 }, laser: [], tool: 'select', editingId: null, time })

function handTransport() {
  const sent: Message[] = []
  const fns = new Set<(m: Message) => void>()
  const t: Transport & { deliver(m: Message): void } = {
    status: 'online' as TransportStatus,
    send: (m) => void sent.push(JSON.parse(JSON.stringify(m)) as Message),
    onMessage: (fn) => (fns.add(fn), () => fns.delete(fn)),
    onStatus: () => () => {},
    connect() {},
    disconnect() {},
    deliver: (m) => fns.forEach((fn) => fn(m)),
  }
  return { t, sent }
}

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

function rawClient(port: number, path: string) {
  const frames: { opcode: number; payload: Buffer }[] = []
  let buf = Buffer.alloc(0)
  let upgraded = false
  const socket: Socket = netConnect({ port, host: 'localhost' })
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
  socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
  return {
    socket,
    frames,
    messages: () => frames.filter((f) => f.opcode === 1).map((f) => JSON.parse(f.payload.toString('utf8')) as Message),
    closeCode: () => frames.find((f) => f.opcode === 8)?.payload.readUInt16BE(0),
    send: (b: Buffer) => socket.write(b),
  }
}

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cf-ledger-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('ledger: RelayTransport', () => {
  it('stamps the protocol version on the presence it derives from a hello, so relay peers do not count us as legacy', () => {
    const sent: Message[] = []
    const live: Transport = { status: 'online', send: (m) => void sent.push(m), onMessage: () => () => {}, onStatus: () => () => {}, connect() {}, disconnect() {} }
    const store: Transport = { status: 'online', send: () => {}, onMessage: () => () => {}, onStatus: () => () => {}, connect() {}, disconnect() {} }
    const relay = new RelayTransport(store, live)
    relay.send({ t: 'hello', from: 'A', room: 'r', presence: presenceOf(), v: 2 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ t: 'presence', from: 'A', v: 2 })
  })
})

describe('ledger: WebSocketTransport', () => {
  it('flushes the offline queue before announcing "online", so the greeting sent then is not overwritten by older queued presence', () => {
    const sockets: FakeWS[] = []
    class FakeWS {
      readyState = 0
      sent: Message[] = []
      onopen: (() => void) | null = null
      onmessage: unknown = null
      onclose: unknown = null
      onerror: unknown = null
      constructor() {
        sockets.push(this)
      }
      send(d: string) {
        this.sent.push(JSON.parse(d) as Message)
      }
      close() {}
    }
    const t = new WebSocketTransport('ws://x', { WebSocket: FakeWS as never })
    t.connect()
    t.send({ t: 'presence', from: 'A', presence: presenceOf(1) })
    t.onStatus((s) => s === 'online' && t.send({ t: 'presence', from: 'A', presence: presenceOf(2) }))
    sockets[0]!.readyState = 1
    sockets[0]!.onopen!()
    const times = sockets[0]!.sent.map((m) => (m as Extract<Message, { t: 'presence' }>).presence.time)
    expect(times).toEqual([1, 2])
  })

  it('does not queue a directed presence reply while offline', () => {
    class FakeWS {
      readyState = 0
      onopen: unknown = null
      send() {}
      close() {}
    }
    const t = new WebSocketTransport('ws://x', { WebSocket: FakeWS as never })
    t.connect()
    t.send({ t: 'presence', from: 'A', presence: presenceOf(1) })
    t.send({ t: 'presence', from: 'A', to: 'B', presence: presenceOf(2) })
    expect((t as unknown as { queue: Message[] }).queue).toHaveLength(1)
  })
})

describe('ledger: CollabClient', () => {
  it('reports offline once stopped', async () => {
    const e = createEditor({ clientId: 'A' })
    const [ta, tb] = createMemoryTransportPair()
    const c = new CollabClient(e, ta, { room: 'r' }).start()
    tb.connect()
    await tick(10)
    expect(c.status).toBe('online')
    c.stop()
    expect(c.status).toBe('offline')
  })

  it('keeps a peer\'s oversized ids out of memory', () => {
    const e = createEditor({ clientId: 'A' })
    const { t } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    const huge = 'x'.repeat(200_000)
    const p = { ...presenceOf(5), pageId: huge, editingId: huge, selectedIds: [huge, 'shape:ok', huge] }
    t.deliver({ t: 'presence', from: 'B', presence: p, v: 2 })
    const got = c.peers.get('B')!.presence
    expect(got.selectedIds).toEqual(['shape:ok'])
    expect(got.pageId).toBe('')
    expect(got.editingId).toBeNull()
    c.stop()
  })

  it('queues a very large batch of edits without overflowing the stack', () => {
    const e = createEditor({ clientId: 'A' })
    const { t } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    const ops = Array.from({ length: 400_000 }, () => ({ t: 'del' as const, id: 'a', stamp: { c: 1, id: 'x' } }))
    expect(() => (c as unknown as { queueOps(o: unknown[]): void }).queueOps(ops)).not.toThrow()
    c.stop()
  })
})

describe('ledger: ws-lite', () => {
  async function liteServer(onConnection: Parameters<typeof attachWebSocketServer>[1]) {
    const http = createServer()
    attachWebSocketServer(http, onConnection)
    await new Promise<void>((r) => http.listen(0, r))
    return { port: (http.address() as AddressInfo).port, close: () => http.close() }
  }

  it('answers a reserved opcode with 1002 (protocol error)', async () => {
    const s = await liteServer(() => {})
    const c = rawClient(s.port, '/x')
    await tick(60)
    c.send(maskedFrame(0x3, Buffer.from('hi')))
    await tick(60)
    expect(c.closeCode()).toBe(1002)
    c.socket.destroy()
    s.close()
  })

  it('a message handler that throws closes that socket (1011) instead of crashing the process', async () => {
    let n = 0
    const s = await liteServer((ws) => {
      ws.on('message', () => {
        n++
        throw new Error('handler bug')
      })
    })
    const c = rawClient(s.port, '/x')
    await tick(60)
    c.send(text('{}'))
    await tick(60)
    expect(n).toBe(1)
    expect(c.closeCode()).toBe(1011)
    c.socket.destroy()
    s.close()
  })
})

describe('ledger: server', () => {
  it('keeps a room file it cannot read instead of overwriting it with an empty room', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'broken.json'), '{"records": not json')
    const server = startServer({ port: 19601, log: () => {}, dataDir: dir })
    await tick(80)
    const a = rawClient(19601, '/broken')
    await tick(80)
    a.send(text(JSON.stringify({ t: 'hello', from: 'a', room: 'broken' })))
    await tick(80)
    a.socket.destroy()
    await tick(80)
    await server.close()
    const kept = readdirSync(dir).filter((f) => f.startsWith('broken.json.corrupt'))
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(dir, kept[0]!), 'utf8')).toBe('{"records": not json')
  })

  it('treats a NaN limit as the default instead of refusing every message', async () => {
    const server = startServer({ port: 19605, log: () => {}, maxRoomBytes: NaN, maxClientsPerRoom: NaN, maxRooms: NaN })
    await tick(80)
    const a = rawClient(19605, '/r')
    await tick(60)
    const doc = new SyncDoc('a')
    const rec = { id: 'shape:1', typeName: 'shape', x: 1, y: 2, props: { w: 1 }, meta: {} } as unknown as AnyRecord
    a.send(text(JSON.stringify({ t: 'ops', from: 'a', ops: doc.fromLocalDiff({ added: { 'shape:1': rec }, updated: {}, removed: {} }) })))
    await tick(100)
    expect(a.closeCode()).toBeUndefined()
    expect(server.rooms.get('r')!.doc.isAlive('shape:1')).toBe(true)
    a.socket.destroy()
    await server.close()
  })

  it('does not broadcast goodbyes for absurdly long ids a connection spoofed', async () => {
    const server = startServer({ port: 19602, log: () => {} })
    await tick(80)
    const a = rawClient(19602, '/r')
    const b = rawClient(19602, '/r')
    await tick(80)
    b.send(text(JSON.stringify({ t: 'presence', from: 'b'.repeat(5000), presence: {} })))
    b.send(text(JSON.stringify({ t: 'presence', from: 'bob', presence: {} })))
    await tick(80)
    b.socket.destroy()
    await tick(120)
    const byes = a.messages().filter((m) => m.t === 'bye').map((m) => m.from)
    expect(byes).toEqual(['bob'])
    a.socket.destroy()
    await server.close()
  })
})

// ---------------------------------------------------------------------------------------------
// Leftovers

describe('cli: PORT from the environment', () => {
  it('uses a valid PORT, ignores an empty one, and reports a bad one in one line', () => {
    expect(parseArgs([], { PORT: '9000' })).toEqual({ kind: 'run', options: { dataDir: './canvasflow-data', port: 9000 } })
    expect(parseArgs([], { PORT: ' ' })).toEqual({ kind: 'run', options: { dataDir: './canvasflow-data' } })
    expect(parseArgs(['--port', '1'], { PORT: 'abc' })).toEqual({ kind: 'run', options: { dataDir: './canvasflow-data', port: 1 } })
    const bad = parseArgs([], { PORT: 'abc' })
    expect(bad.kind).toBe('error')
    expect(bad.kind === 'error' && bad.message).toMatch(/^PORT must be a whole number/)
  })
})

describe('cli: parseArgs', () => {
  it('uses the defaults when no flags are given', () => {
    expect(parseArgs([])).toEqual({ kind: 'run', options: { dataDir: './canvasflow-data' } })
  })

  it('reads every server option, in both "--flag value" and "--flag=value" forms, and repeats --origin', () => {
    const r = parseArgs([
      '--port', '9000', '--data', './rooms',
      '--origin', 'https://a.example', '--origin=https://b.example',
      '--tombstone-ttl', '86400000', '--max-rooms', '50', '--max-clients-per-room=20',
      '--max-messages-per-second', '0', '--max-room-bytes', '1048576',
    ])
    expect(r).toEqual({
      kind: 'run',
      options: {
        port: 9000,
        dataDir: './rooms',
        allowedOrigins: ['https://a.example', 'https://b.example'],
        tombstoneTtlMs: 86_400_000,
        maxRooms: 50,
        maxClientsPerRoom: 20,
        maxMessagesPerSecond: 0,
        maxRoomBytes: 1_048_576,
      },
    })
  })

  it('rejects bad values and unknown flags with a message that names the flag', () => {
    const bad = (args: string[]) => {
      const r = parseArgs(args)
      expect(r.kind).toBe('error')
      return r.kind === 'error' ? r.message : ''
    }
    expect(bad(['--port', 'abc'])).toContain('--port')
    expect(bad(['--port', '70000'])).toContain('--port')
    expect(bad(['--port', '1.5'])).toContain('--port')
    expect(bad(['--port'])).toContain('--port')
    expect(bad(['--port', '--data', 'x'])).toContain('--port')
    expect(bad(['--max-rooms', '0'])).toContain('--max-rooms')
    expect(bad(['--max-clients-per-room', '-3'])).toContain('--max-clients-per-room')
    expect(bad(['--max-messages-per-second', 'NaN'])).toContain('--max-messages-per-second')
    expect(bad(['--max-messages-per-second', '-1'])).toContain('--max-messages-per-second')
    expect(bad(['--max-room-bytes', ''])).toContain('--max-room-bytes')
    expect(bad(['--tombstone-ttl', '-1'])).toContain('--tombstone-ttl')
    expect(bad(['--tombstone-ttl', 'Infinity'])).toContain('--tombstone-ttl')
    expect(bad(['--origin', ''])).toContain('--origin')
    expect(bad(['--wat'])).toContain('--wat')
    expect(bad(['stray'])).toContain('stray')
  })

  it('answers --help and -h with a text that lists every flag', () => {
    for (const flag of ['--help', '-h']) {
      const r = parseArgs([flag])
      expect(r.kind).toBe('help')
      if (r.kind !== 'help') continue
      for (const f of ['--port', '--data', '--origin', '--tombstone-ttl', '--max-rooms', '--max-clients-per-room', '--max-messages-per-second', '--max-room-bytes']) expect(r.text).toContain(f)
    }
  })
})

describe('presence replies are directed', () => {
  it('answers a hello with a presence addressed to its sender', () => {
    const e = createEditor({ clientId: 'A' })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    sent.length = 0
    t.deliver({ t: 'hello', from: 'B', room: 'r', presence: presenceOf(3), v: 2 })
    const replies = sent.filter((m) => m.t === 'presence')
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ t: 'presence', from: 'A', to: 'B', v: 2 })
    c.stop()
  })

  it('ignores a presence addressed to someone else, and accepts one addressed to itself', () => {
    const e = createEditor({ clientId: 'A' })
    const { t } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    t.deliver({ t: 'presence', from: 'C', to: 'Z', presence: presenceOf(3), v: 2 })
    expect(c.peers.has('C')).toBe(false)
    t.deliver({ t: 'presence', from: 'C', to: 'A', presence: presenceOf(3), v: 2 })
    expect(c.peers.has('C')).toBe(true)
    c.stop()
  })

  it('still lets peers of a plain peer-to-peer pair see each other', async () => {
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r', user: { name: 'Ann' } }).start()
    await tick(10)
    const cb = new CollabClient(b, tb, { room: 'r', user: { name: 'Bob' } }).start()
    await tick(40)
    expect(ca.peers.get('B')?.presence.user.name).toBe('Bob')
    expect(cb.peers.get('A')?.presence.user.name).toBe('Ann')
    ca.stop()
    cb.stop()
  })

  it('a relay server forwards a directed presence to its recipient only, so a join costs O(N) presence messages', async () => {
    const server = startServer({ port: 19603, log: () => {} })
    await tick(80)
    const N = 8
    const counts = new Map<string, number>()
    const clients: CollabClient[] = []
    const join = async (i: number) => {
      const id = `c${i}`
      const e = createEditor({ clientId: id })
      const t = new WebSocketTransport('ws://localhost:19603/crowd', { WebSocket: globalThis.WebSocket })
      t.onMessage((m) => m.t === 'presence' && counts.set(id, (counts.get(id) ?? 0) + 1))
      const c = new CollabClient(e, t, { room: 'crowd', user: { name: id } }).start()
      clients.push(c)
      await tick(150)
    }
    for (let i = 0; i < N - 1; i++) await join(i)
    counts.clear()
    await join(N - 1)
    const delivered = [...counts.values()].reduce((a, b) => a + b, 0)
    // Each of the N-1 old clients answers once, to the newcomer alone. Broadcast answers would be (N-1)^2 = 49.
    expect(delivered).toBeLessThanOrEqual(2 * N)
    expect(counts.get(`c${N - 1}`)).toBe(N - 1)
    expect(clients[N - 1]!.peers.size).toBe(N - 1)
    for (const c of clients.slice(0, N - 1)) expect(c.peers.has(`c${N - 1}`)).toBe(true)
    for (const c of clients) c.stop()
    await server.close()
  })
})

describe('server: tombstone compaction on a timer', () => {
  it('forgets old tombstones in a room that stays busy, without waiting for a save by someone leaving', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const dir = tmp()
    const server = startServer({ port: 19604, log: () => {}, dataDir: dir, tombstoneTtlMs: 240_000 })
    await vi.advanceTimersByTimeAsync(0)
    await new Promise((r) => setTimeout(r, 80))
    const c = rawClient(19604, '/live')
    await new Promise((r) => setTimeout(r, 80))
    const doc = new SyncDoc('c')
    const rec = { id: 'shape:1', typeName: 'shape', x: 1, y: 2, props: { w: 1 }, meta: {} } as unknown as AnyRecord
    const add = doc.fromLocalDiff({ added: { 'shape:1': rec }, updated: {}, removed: {} })
    const del = doc.fromLocalDiff({ added: {}, updated: {}, removed: { 'shape:1': rec } })
    c.send(text(JSON.stringify({ t: 'hello', from: 'c', room: 'live' })))
    c.send(text(JSON.stringify({ t: 'ops', from: 'c', ops: add })))
    c.send(text(JSON.stringify({ t: 'ops', from: 'c', ops: del })))
    await new Promise((r) => setTimeout(r, 120))
    const room = server.rooms.get('live')!
    expect(Object.keys(room.doc.getState().records)).toContain('shape:1')
    // Five minutes pass (longer than the TTL), the connection staying alive the whole time.
    for (let i = 0; i < 15; i++) {
      await vi.advanceTimersByTimeAsync(20_000)
      c.send(text(JSON.stringify({ t: 'presence', from: 'c', presence: {} })))
      await new Promise((r) => setTimeout(r, 15))
    }
    expect(room.clients.size).toBe(1)
    expect(Object.keys(room.doc.getState().records)).not.toContain('shape:1')
    // The snapshot on disk shrank too.
    const file = readdirSync(dir).find((f) => f === 'live.json')
    expect(file).toBeDefined()
    expect(existsSync(join(dir, 'live.json'))).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8')).records['shape:1']).toBeUndefined()
    c.socket.destroy()
    await server.close()
  })
})
