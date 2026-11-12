import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { PROTOCOL_VERSION, isModernVersion, type Message, type Transport, type TransportStatus } from '../../src/collab/protocol'
import { isReservedRoomName, startServer } from '../../src/collab/server'
import { WebSocketTransport, createMemoryTransportPair } from '../../src/collab/transports'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

/** A transport the test drives by hand: it records what the client sends and delivers what the test says. */
function handTransport() {
  const sent: Message[] = []
  const fns = new Set<(m: Message) => void>()
  const statusFns = new Set<(s: TransportStatus) => void>()
  const t: Transport & { deliver(m: Message): void } = {
    status: 'online',
    send: (m) => void sent.push(JSON.parse(JSON.stringify(m)) as Message),
    onMessage: (fn) => (fns.add(fn), () => fns.delete(fn)),
    onStatus: (fn) => (statusFns.add(fn), () => statusFns.delete(fn)),
    connect() {},
    disconnect() {},
    deliver: (m) => fns.forEach((fn) => fn(m)),
  }
  return { t, sent }
}

const presence = { user: { id: 'L', name: 'Legacy', color: '#e03131' }, cursor: null, pageId: 'p', selectedIds: [], viewport: { x: 0, y: 0, w: 10, h: 10 }, laser: [], tool: 'select', editingId: null, time: 5 }

describe('protocol version', () => {
  it('is 2, and only a number of 2 or more counts as modern', () => {
    expect(PROTOCOL_VERSION).toBe(2)
    expect(isModernVersion(2)).toBe(true)
    expect(isModernVersion(3)).toBe(true)
    for (const v of [undefined, 1, 0, '2', null, Number.NaN]) expect(isModernVersion(v)).toBe(false)
  })

  it('a client stamps v on hello, state and presence', async () => {
    const e = createEditor({ clientId: 'A' })
    e.createShape({ type: 'geo', x: 1, y: 1 })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    t.deliver({ t: 'hello', from: 'B', room: 'r', v: 2 })
    await tick(5)
    const by = (k: string) => sent.filter((m) => m.t === k)
    expect(by('hello').length).toBeGreaterThan(0)
    expect(by('state').length).toBeGreaterThan(0)
    expect(by('presence').length).toBeGreaterThan(0)
    for (const m of [...by('hello'), ...by('state'), ...by('presence')]) expect((m as { v?: number }).v).toBe(PROTOCOL_VERSION)
    c.stop()
  })
})

describe('null compatibility with legacy peers', () => {
  const setup = (peerVersion: number | undefined) => {
    const e = createEditor({ clientId: 'A' })
    const id = e.createShape({ type: 'geo', x: 1, y: 1 })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    t.deliver({ t: 'presence', from: 'L', presence, ...(peerVersion ? { v: peerVersion } : {}) })
    return { e, id, t, sent, c }
  }
  const lastOps = (sent: Message[]) => JSON.stringify(sent.filter((m) => m.t === 'ops').at(-1))

  it('sends a real null as a plain null while a peer without v is known, and with the tag once it leaves', async () => {
    const { e, id, t, sent, c } = setup(undefined)
    expect(c.legacyPeers).toBe(1)
    e.updateShape({ id, meta: { note: null } })
    await tick(40)
    expect(lastOps(sent)).toContain('"meta.note"')
    expect(lastOps(sent)).not.toContain('__cfNull')
    // A state sent now is legacy-encoded too.
    t.deliver({ t: 'hello', from: 'L', room: 'r' })
    const state = sent.filter((m) => m.t === 'state').at(-1)
    expect(JSON.stringify(state)).not.toContain('__cfNull')
    // The legacy peer says goodbye: back to the tag.
    t.deliver({ t: 'bye', from: 'L' })
    expect(c.legacyPeers).toBe(0)
    e.updateShape({ id, meta: { other: null } })
    await tick(40)
    expect(lastOps(sent)).toContain('__cfNull')
    c.stop()
  })

  it('keeps the tag between modern peers, and a peer that upgrades stops counting as legacy', async () => {
    const { e, id, t, sent, c } = setup(2)
    expect(c.legacyPeers).toBe(0)
    e.updateShape({ id, meta: { note: null } })
    await tick(40)
    expect(lastOps(sent)).toContain('__cfNull')
    t.deliver({ t: 'presence', from: 'L', presence })
    expect(c.legacyPeers).toBe(1)
    t.deliver({ t: 'presence', from: 'L', presence, v: 2 })
    expect(c.legacyPeers).toBe(0)
    c.stop()
  })

  it('still reads a plain null from a legacy peer as a cleared field', async () => {
    const { e, id, t, c } = setup(undefined)
    e.updateShape({ id, meta: { note: 'x' } })
    await tick(40)
    const doc = c.doc.getState().records[id]!
    t.deliver({ t: 'ops', from: 'L', ops: [{ t: 'patch', id, fields: { 'meta.note': [null, { c: doc.stamps['meta.note']!.c + 5, id: 'L' }] } }] })
    expect((e.getShape(id) as unknown as { meta: Record<string, unknown> }).meta.note).toBeUndefined()
    c.stop()
  })
})

describe('hello answers', () => {
  it('peer-to-peer rooms (no server) keep answering hellos with a full state', async () => {
    const e = createEditor({ clientId: 'A' })
    e.createShape({ type: 'geo', x: 1, y: 1 })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    sent.length = 0
    t.deliver({ t: 'hello', from: 'B', room: 'r', v: 2 })
    expect(sent.filter((m) => m.t === 'state' && m.to === 'B')).toHaveLength(1)
    c.stop()
  })

  it('stops answering once the server has sent its marked state', () => {
    const e = createEditor({ clientId: 'A' })
    e.createShape({ type: 'geo', x: 1, y: 1 })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    const answers = () => sent.filter((m) => m.t === 'state' && m.to === 'B').length
    t.deliver({ t: 'hello', from: 'B', room: 'r', v: 2 })
    expect(answers()).toBe(1)
    t.deliver({ t: 'state', from: 'server:r', to: 'A', state: { records: {}, clock: 0 }, v: 2, server: true })
    t.deliver({ t: 'hello', from: 'B', room: 'r', v: 2 })
    t.deliver({ t: 'hello', from: 'C', room: 'r', v: 2 })
    expect(answers()).toBe(1)
    expect(sent.filter((m) => m.t === 'state' && m.to === 'C')).toHaveLength(0)
    // Presence still goes out so the newcomer sees us.
    expect(sent.filter((m) => m.t === 'presence').length).toBeGreaterThan(0)
    c.stop()
  })

  it('a state for another client, or without the server mark, does not silence this one', () => {
    const e = createEditor({ clientId: 'A' })
    e.createShape({ type: 'geo', x: 1, y: 1 })
    const { t, sent } = handTransport()
    const c = new CollabClient(e, t, { room: 'r' }).start()
    t.deliver({ t: 'state', from: 'server:r', to: 'someone-else', state: { records: {}, clock: 0 }, v: 2, server: true })
    t.deliver({ t: 'state', from: 'B', state: { records: {}, clock: 0 }, v: 2 })
    sent.length = 0
    t.deliver({ t: 'hello', from: 'C', room: 'r', v: 2 })
    expect(sent.filter((m) => m.t === 'state' && m.to === 'C')).toHaveLength(1)
    c.stop()
  })

  it('two memory clients without a server still sync through each other', async () => {
    const a = createEditor({ clientId: 'A' })
    const id = a.createShape({ type: 'geo', x: 1, y: 1 })
    const b = createEditor({ clientId: 'B' })
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const cb = new CollabClient(b, tb, { room: 'r' }).start()
    await tick()
    expect(b.getShape(id)).toBeDefined()
    ca.stop()
    cb.stop()
  })
})

// ------------------------------------------------------------------------------------------------
// The real server

let nextPort = 19310
const wsUrl = (port: number, room: string) => `ws://localhost:${port}/${room}`

function counted(port: number, room: string) {
  const t = new WebSocketTransport(wsUrl(port, room), { WebSocket: globalThis.WebSocket })
  const counts = { sentState: 0, sentHello: 0, gotState: 0, gotServerState: 0 }
  const send = t.send.bind(t)
  t.send = (m: Message) => {
    if (m.t === 'state') counts.sentState++
    if (m.t === 'hello') counts.sentHello++
    send(m)
  }
  t.onMessage((m) => {
    if (m.t === 'state') {
      counts.gotState++
      if (m.server) counts.gotServerState++
    }
  })
  return { t, counts }
}

describe('server protocol', () => {
  it('answers a hello with its own v and a marked state, forwards the hello untouched, and sends v1 peers the legacy encoding', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const a = new WebSocketTransport(wsUrl(port, 'p'), { WebSocket: globalThis.WebSocket })
    const b = new WebSocketTransport(wsUrl(port, 'p'), { WebSocket: globalThis.WebSocket })
    const gotA: Message[] = []
    const gotB: Message[] = []
    a.onMessage((m) => gotA.push(m))
    b.onMessage((m) => gotB.push(m))
    a.connect()
    b.connect()
    await tick(150)
    // A puts a record with a real null into the room.
    const stamp = { c: 1, id: 'A' }
    a.send({ t: 'state', from: 'A', v: 2, state: { clock: 1, records: { 'shape:1': { values: { typeName: 'shape', 'props.n': { __cfNull: true } }, stamps: { typeName: stamp, 'props.n': stamp }, create: stamp } } } })
    await tick(80)
    a.send({ t: 'hello', from: 'A', room: 'p', v: 2 })
    b.send({ t: 'hello', from: 'B', room: 'p' })
    // Poll rather than guess a delay: a loaded machine can be slow to answer.
    const answered = () => gotA.some((m) => m.t === 'state' && m.to === 'A') && gotB.some((m) => m.t === 'state' && m.to === 'B') && gotA.some((m) => m.t === 'hello') && gotB.some((m) => m.t === 'hello')
    for (let i = 0; i < 60 && !answered(); i++) await tick(50)
    const stateA = gotA.find((m) => m.t === 'state' && m.to === 'A') as Extract<Message, { t: 'state' }>
    expect(stateA.v).toBe(PROTOCOL_VERSION)
    expect(stateA.server).toBe(true)
    expect(stateA.from).toBe('server:p')
    expect(JSON.stringify(stateA.state)).toContain('__cfNull')
    const stateB = gotB.find((m) => m.t === 'state' && m.to === 'B') as Extract<Message, { t: 'state' }>
    expect(stateB.v).toBe(PROTOCOL_VERSION)
    expect(JSON.stringify(stateB.state)).not.toContain('__cfNull')
    expect(stateB.state.records['shape:1']!.values['props.n']).toBeNull()
    // Hellos reach the other peer exactly as sent (v kept, or absent).
    expect(gotB.find((m) => m.t === 'hello' && m.from === 'A')).toMatchObject({ v: 2 })
    expect('v' in (gotA.find((m) => m.t === 'hello' && m.from === 'B') as object)).toBe(false)
    a.disconnect()
    b.disconnect()
    await server.close()
  })

  it('a room of N clients exchanges O(N) full states, not O(N squared)', async () => {
    for (const n of [4, 8]) {
      const port = nextPort++
      const server = startServer({ port, log: () => {} })
      await tick(80)
      const members: { e: ReturnType<typeof createEditor>; c: CollabClient; counts: ReturnType<typeof counted>['counts'] }[] = []
      const made: string[] = []
      let seed = 7 + n
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
      for (let i = 0; i < n; i++) {
        const e = createEditor({ clientId: `c${n}-${i}` })
        e.setViewport(800, 600)
        const { t, counts } = counted(port, 'big')
        const c = new CollabClient(e, t, { room: 'big' }).start()
        members.push({ e, c, counts })
        // Some members bring a shape, as an editing room would.
        if (rnd() < 0.5) made.push(e.createShape({ type: 'geo', x: i * 10, y: i }))
        await tick(70 + Math.floor(rnd() * 40))
      }
      await tick(250)
      const sent = members.reduce((s, m) => s + m.counts.sentState, 0)
      const hellos = members.reduce((s, m) => s + m.counts.sentHello, 0)
      expect(hellos).toBe(n)
      // Everyone got the server's marked answer, and the clients' own states stay linear in the room size.
      for (const m of members) expect(m.counts.gotServerState).toBeGreaterThanOrEqual(1)
      expect(sent).toBeLessThanOrEqual(2 * n)
      expect(sent).toBeLessThan(n * (n - 1))
      // Nothing was lost on the way: every member sees every shape.
      for (const m of members) for (const id of made) expect(m.e.getShape(id), `${n} clients`).toBeDefined()
      // Edits still flow after the joins.
      members[n - 1]!.e.updateShape({ id: made[0] ?? members[0]!.e.createShape({ type: 'geo' }), x: 321 })
      await tick(150)
      for (const m of members) m.c.stop()
      await tick(60)
      await server.close()
    }
  }, 30_000)
})

describe('server: tombstoneTtlMs', () => {
  const run = async (opts: { tombstoneTtlMs?: number }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-tomb-'))
    const port = nextPort++
    const server = startServer({ port, dataDir: dir, log: () => {}, ...opts })
    await tick(80)
    const e = createEditor({ clientId: 'T' })
    e.setViewport(800, 600)
    const c = new CollabClient(e, new WebSocketTransport(wsUrl(port, 'tomb'), { WebSocket: globalThis.WebSocket }), { room: 'tomb' }).start()
    await tick(150)
    const keep = e.createShape({ type: 'geo', x: 1, y: 1 })
    const gone = e.createShape({ type: 'geo', x: 2, y: 2 })
    await tick(100)
    e.deleteShapes([gone])
    await tick(100)
    c.stop()
    await tick(150)
    await server.close()
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
    const saved = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) as { records: Record<string, { deleted?: unknown; deletedSeen?: number }> }
    rmSync(dir, { recursive: true, force: true })
    return { saved, keep, gone }
  }

  it('keeps tombstones by default', async () => {
    const { saved, keep, gone } = await run({})
    expect(saved.records[keep]).toBeDefined()
    expect(saved.records[gone]?.deleted).toBeDefined()
    // The age is written to disk so it survives a restart.
    expect(typeof saved.records[gone]?.deletedSeen).toBe('number')
  })

  it('drops old tombstones when it saves, and never a live record', async () => {
    const { saved, keep, gone } = await run({ tombstoneTtlMs: 20 })
    expect(saved.records[gone]).toBeUndefined()
    expect(saved.records[keep]).toBeDefined()
    expect(saved.records[keep]!.deleted).toBeUndefined()
  })

  it('keeps tombstones younger than the TTL', async () => {
    const { saved, gone } = await run({ tombstoneTtlMs: 60_000 })
    expect(saved.records[gone]?.deleted).toBeDefined()
  })
})

// ------------------------------------------------------------------------------------------------
// Origins and reserved names

/** Send a bare WebSocket handshake and return the response status line. */
function handshake(port: number, path: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve) => {
    const s = netConnect({ port, host: '127.0.0.1' })
    s.on('error', () => resolve('error'))
    s.on('data', (d) => {
      resolve(d.toString().split('\r\n')[0]!)
      s.destroy()
    })
    const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')
    s.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`)
  })
}

describe('server: allowedOrigins', () => {
  it('refuses a missing or unlisted Origin with 403 before the upgrade, and accepts a listed one', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {}, allowedOrigins: ['https://app.example.com', 'http://localhost:5173/'] })
    await tick(80)
    expect(await handshake(port, '/r')).toContain('403')
    expect(await handshake(port, '/r', { Origin: 'https://evil.example' })).toContain('403')
    expect(await handshake(port, '/r', { Origin: 'https://app.example.com.evil.example' })).toContain('403')
    expect(await handshake(port, '/r', { Origin: 'null' })).toContain('403')
    expect(await handshake(port, '/r', { Origin: 'https://app.example.com' })).toContain('101')
    expect(await handshake(port, '/r', { Origin: 'HTTPS://APP.EXAMPLE.COM' })).toContain('101')
    expect(await handshake(port, '/r', { Origin: 'http://localhost:5173' })).toContain('101')
    await server.close()
  })

  it('accepts any origin when the option is not set', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    expect(await handshake(port, '/r')).toContain('101')
    expect(await handshake(port, '/r', { Origin: 'https://anywhere.example' })).toContain('101')
    await server.close()
  })

  it('an empty list refuses every browser', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {}, allowedOrigins: [] })
    await tick(80)
    expect(await handshake(port, '/r', { Origin: 'https://app.example.com' })).toContain('403')
    await server.close()
  })
})

describe('server: reserved room names', () => {
  it('knows the Windows device names in any case, and nothing else', () => {
    for (const n of ['CON', 'con', 'Prn', 'AUX', 'nul', 'COM1', 'com9', 'LPT1', 'lpt9', 'NuL']) expect(isReservedRoomName(n), n).toBe(true)
    for (const n of ['COM0', 'COM10', 'LPT0', 'console', 'con1', 'my-con', 'room', 'a', 'NULL', 'comm1']) expect(isReservedRoomName(n), n).toBe(false)
  })

  const closeCode = (port: number, room: string) =>
    new Promise<{ code?: number; opened: boolean }>((resolve) => {
      const ws = new WebSocket(wsUrl(port, room))
      let opened = false
      ws.onopen = () => {
        opened = true
        setTimeout(() => {
          ws.close()
          resolve({ opened })
        }, 150)
      }
      ws.onclose = (e) => resolve({ code: e.code, opened })
      ws.onerror = () => {}
    })

  it('closes a reserved name with 1008 when rooms are saved to disk, and allows it in memory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-names-'))
    const disk = nextPort++
    const mem = nextPort++
    const withDir = startServer({ port: disk, dataDir: dir, log: () => {} })
    const memory = startServer({ port: mem, log: () => {} })
    await tick(80)
    for (const room of ['CON', 'nul', 'Com3', 'LPT9']) expect((await closeCode(disk, room)).code, room).toBe(1008)
    expect((await closeCode(disk, 'console')).code).toBeUndefined()
    expect((await closeCode(mem, 'CON')).opened).toBe(true)
    await withDir.close()
    await memory.close()
    rmSync(dir, { recursive: true, force: true })
  })
})
