/**
 * Relay server scalability and timers: what a state costs the peers, what a hello costs the room, and delays that overflow setTimeout.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncDoc, toLegacyState } from '../../src/core/index'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
let nextPort = 19850

interface Client {
  got: Message[]
  send(m: Message): void
  closed: Promise<number>
  close(): void
}

function open(port: number, room: string): Promise<Client> {
  const ws = new WebSocket(`ws://localhost:${port}/${room}`)
  const got: Message[] = []
  ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Message)
  const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ got, send: (m) => ws.send(JSON.stringify(m)), closed, close: () => ws.close() })
    ws.onerror = () => reject(new Error('could not connect'))
  })
}

/** A replica holding these shapes, written by `who`. */
function replica(who: string, shapes: Record<string, number>, clock = 0) {
  const doc = new SyncDoc(who)
  doc.clock = clock
  const added: Record<string, never> = {}
  for (const [id, x] of Object.entries(shapes)) (added as Record<string, unknown>)[id] = { id, typeName: 'shape', x }
  doc.fromLocalDiff({ added, updated: {}, removed: {} })
  return doc
}

const states = (c: Client) => c.got.filter((m): m is Extract<Message, { t: 'state' }> => m.t === 'state' && !m.server)

afterEach(() => vi.restoreAllMocks())

describe('server: a state is relayed as what it changed', () => {
  it('a reconnecting client whose replica the room already holds costs its peers nothing', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const a = await open(port, 'r')
    const b = await open(port, 'r')
    const doc = replica('A', { 's:1': 1, 's:2': 2, 's:3': 3 })
    a.send({ t: 'hello', from: 'A', room: 'r', v: 2 })
    a.send({ t: 'state', from: 'A', state: doc.getState(), v: 2 })
    b.send({ t: 'hello', from: 'B', room: 'r', v: 2 })
    await tick(120)
    // The first state is news to the room: the peer gets all three records.
    expect(states(b)).toHaveLength(1)
    expect(Object.keys(states(b)[0]!.state.records).sort()).toEqual(['s:1', 's:2', 's:3'])
    // The same replica again (A reconnects and says hello with it): nothing new, nothing relayed.
    a.send({ t: 'state', from: 'A', state: doc.getState(), v: 2 })
    await tick(120)
    expect(states(b)).toHaveLength(1)
    a.close()
    b.close()
    await server.close()
  })

  it('only the records a state changed reach the peers, and a late joiner still gets the whole document', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const a = await open(port, 'r')
    const b = await open(port, 'r')
    a.send({ t: 'hello', from: 'A', room: 'r', v: 2 })
    b.send({ t: 'hello', from: 'B', room: 'r', v: 2 })
    const doc = replica('A', { 's:1': 1, 's:2': 2, 's:3': 3 })
    a.send({ t: 'state', from: 'A', state: doc.getState(), v: 2 })
    await tick(100)
    // A edits one record and draws a new one; its replica now differs from the room's in two records.
    const edit = doc.fromLocalDiff({ added: { 's:4': { id: 's:4', typeName: 'shape', x: 4 } as never }, updated: { 's:2': [{ id: 's:2', typeName: 'shape', x: 2 } as never, { id: 's:2', typeName: 'shape', x: 20 } as never] }, removed: {} })
    expect(edit).toHaveLength(2)
    a.send({ t: 'state', from: 'A', state: doc.getState(), v: 2 })
    await tick(100)
    expect(states(b)).toHaveLength(2)
    const second = states(b)[1]!
    expect(Object.keys(second.state.records).sort()).toEqual(['s:2', 's:4'])
    expect(second.from).toBe('A')
    expect(second.state.clock).toBe(doc.clock)
    // B merges what it was told and holds what the room holds.
    const mirror = new SyncDoc('B')
    for (const s of states(b)) mirror.mergeState(s.state)
    expect(mirror.getRecords().map((r) => `${r.id}:${(r as unknown as { x: number }).x}`).sort()).toEqual(['s:1:1', 's:2:20', 's:3:3', 's:4:4'])
    const c = await open(port, 'r')
    c.send({ t: 'hello', from: 'C', room: 'r', v: 2 })
    await tick(100)
    const hello = c.got.find((m) => m.t === 'state' && m.server) as Extract<Message, { t: 'state' }>
    expect(Object.keys(hello.state.records).sort()).toEqual(['s:1', 's:2', 's:3', 's:4'])
    a.close()
    b.close()
    c.close()
    await server.close()
  })

  it('a state that is older than what the room holds is not relayed', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const a = await open(port, 'r')
    const b = await open(port, 'r')
    a.send({ t: 'hello', from: 'A', room: 'r', v: 2 })
    b.send({ t: 'hello', from: 'B', room: 'r', v: 2 })
    await tick(80)
    const stale = replica('Z', { 's:1': 1 })
    const fresh = replica('Y', { 's:1': 99 }, 50)
    a.send({ t: 'state', from: 'A', state: fresh.getState(), v: 2 })
    await tick(80)
    expect(states(b)).toHaveLength(1)
    a.send({ t: 'state', from: 'A', state: stale.getState(), v: 2 })
    await tick(80)
    expect(states(b)).toHaveLength(1)
    a.close()
    b.close()
    await server.close()
  })
})

describe('server: hello answers', () => {
  it('serializes the document once for a crowd of hellos, and again after it changes', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const writer = await open(port, 'r')
    writer.send({ t: 'hello', from: 'W', room: 'r', v: 2 })
    writer.send({ t: 'state', from: 'W', state: replica('W', { 's:1': 1, 's:2': 2 }).getState(), v: 2 })
    await tick(100)
    const spy = vi.spyOn(SyncDoc.prototype, 'getState')
    const crowd: Client[] = []
    for (let i = 0; i < 5; i++) crowd.push(await open(port, 'r'))
    crowd.forEach((c, i) => c.send({ t: 'hello', from: `C${i}`, room: 'r', v: 2 }))
    await tick(150)
    for (const c of crowd) {
      const answer = c.got.find((m) => m.t === 'state' && m.server) as Extract<Message, { t: 'state' }>
      expect(answer.to).not.toBeUndefined()
      expect(Object.keys(answer.state.records).sort()).toEqual(['s:1', 's:2'])
      expect(answer.v).toBe(2)
    }
    expect(spy).toHaveBeenCalledTimes(1)
    // An edit drops the cached copy: the next hello sees it.
    writer.send({ t: 'ops', from: 'W', ops: new SyncDoc('W2').fromLocalDiff({ added: { 's:3': { id: 's:3', typeName: 'shape', x: 3 } as never }, updated: {}, removed: {} }) })
    await tick(80)
    const late = await open(port, 'r')
    late.send({ t: 'hello', from: 'L', room: 'r', v: 2 })
    await tick(100)
    const answer = late.got.find((m) => m.t === 'state' && m.server) as Extract<Message, { t: 'state' }>
    expect(Object.keys(answer.state.records).sort()).toEqual(['s:1', 's:2', 's:3'])
    writer.close()
    late.close()
    crowd.forEach((c) => c.close())
    await server.close()
  })

  it('a protocol v1 hello still gets the v1 encoding of the same document', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const w = await open(port, 'r')
    w.send({ t: 'hello', from: 'W', room: 'r', v: 2 })
    const doc = new SyncDoc('W')
    doc.fromLocalDiff({ added: { 's:1': { id: 's:1', typeName: 'shape', note: null } as never }, updated: {}, removed: {} })
    w.send({ t: 'state', from: 'W', state: doc.getState(), v: 2 })
    await tick(100)
    const modern = await open(port, 'r')
    const legacy = await open(port, 'r')
    modern.send({ t: 'hello', from: 'M', room: 'r', v: 2 })
    legacy.send({ t: 'hello', from: 'L', room: 'r' })
    await tick(120)
    const stateOf = (c: Client) => (c.got.find((m) => m.t === 'state' && m.server) as Extract<Message, { t: 'state' }>).state
    expect(stateOf(modern)).toEqual(JSON.parse(JSON.stringify(doc.getState())))
    expect(stateOf(legacy)).toEqual(JSON.parse(JSON.stringify(toLegacyState(doc.getState()))))
    expect(stateOf(legacy)).not.toEqual(stateOf(modern))
    w.close()
    modern.close()
    legacy.close()
    await server.close()
  })
})

describe('server: delays beyond what setTimeout holds', () => {
  const spyTimers = () => {
    const delays: number[] = []
    const wrap = <T extends (...a: never[]) => unknown>(real: T) =>
      ((fn: never, ms?: number, ...rest: never[]) => {
        delays.push(ms ?? 0)
        return real(fn, ms as never, ...rest)
      }) as unknown as T
    const realInterval = globalThis.setInterval.bind(globalThis)
    const realTimeout = globalThis.setTimeout.bind(globalThis)
    vi.spyOn(globalThis, 'setInterval').mockImplementation(wrap(realInterval))
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(wrap(realTimeout))
    return delays
  }

  it('a tombstone TTL of a year does not turn the compaction timer into one that runs every millisecond', async () => {
    const delays = spyTimers()
    const server = startServer({ port: nextPort++, log: () => {}, tombstoneTtlMs: 365 * 24 * 3600 * 1000 })
    await tick(80)
    await server.close()
    expect(delays.some((d) => d > 2 ** 31 - 1)).toBe(false)
    // The timer exists and is not the 1 ms node falls back to.
    expect(delays.some((d) => d >= 60_000)).toBe(true)
  })

  it('idleRoomMs: Infinity keeps an empty room instead of dropping it a millisecond later', async () => {
    const delays = spyTimers()
    const port = nextPort++
    const server = startServer({ port, log: () => {}, idleRoomMs: Infinity })
    await tick(80)
    const a = await open(port, 'r')
    a.send({ t: 'hello', from: 'A', room: 'r', v: 2 })
    await tick(80)
    a.close()
    await a.closed
    await tick(100)
    expect(server.rooms.has('r')).toBe(true)
    expect(delays.some((d) => d > 2 ** 31 - 1)).toBe(false)
    await server.close()
  })
})

describe('server: room file names', () => {
  it('stay within what a file system allows however many capitals the room name has', async () => {
    const { roomFileName } = await import('../../src/collab/server')
    const long = 'A'.repeat(128)
    expect(roomFileName(long).length).toBeLessThanOrEqual(255)
    expect(roomFileName(long)).toBe(roomFileName(long))
    expect(roomFileName(long)).not.toBe(roomFileName(`${'A'.repeat(127)}B`))
    // Ordinary names keep the encoding that existing room files use.
    expect(roomFileName('Room')).toBe('~room.json')
    expect(roomFileName('room-1')).toBe('room-1.json')
  })

  it('a room with the longest all-capitals name is saved and comes back after a restart', async () => {
    const { mkdtempSync, readdirSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'cf-long-'))
    const name = 'Q'.repeat(128)
    try {
      const port = nextPort++
      const server = startServer({ port, dataDir: dir, log: () => {} })
      await tick(80)
      const a = await open(port, name)
      a.send({ t: 'hello', from: 'A', room: name, v: 2 })
      a.send({ t: 'state', from: 'A', state: replica('A', { 's:1': 1 }).getState(), v: 2 })
      await tick(100)
      a.close()
      await a.closed
      await tick(50)
      await server.close()
      expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toHaveLength(1)
      const port2 = nextPort++
      const again = startServer({ port: port2, dataDir: dir, log: () => {} })
      await tick(80)
      const b = await open(port2, name)
      b.send({ t: 'hello', from: 'B', room: name, v: 2 })
      await tick(100)
      const answer = b.got.find((m) => m.t === 'state' && m.server) as Extract<Message, { t: 'state' }>
      expect(Object.keys(answer.state.records)).toEqual(['s:1'])
      b.close()
      await again.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('server shutdown', () => {
  it('close resolves while a connection is still sending its request headers', async () => {
    const { connect } = await import('node:net')
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await new Promise<void>((r) => setTimeout(r, 20))
    // A client that opened TCP and sent half a request: not idle, so `http.close` alone waits for it.
    const sock = connect(port, '127.0.0.1')
    await new Promise<void>((r) => sock.once('connect', () => r()))
    sock.write('GET /room HTTP/1.1\r\nHost: localhost\r\n')
    sock.on('error', () => {})
    await new Promise<void>((r) => setTimeout(r, 20))
    const closed = await Promise.race([server.close().then(() => 'closed'), new Promise<string>((r) => setTimeout(() => r('hung'), 2000))])
    sock.destroy()
    expect(closed).toBe('closed')
  })
})

describe('server port', () => {
  it('listening resolves with the real port when port is 0', async () => {
    const server = startServer({ port: 0, log: () => {} })
    const port = await server.listening
    expect(port).toBeGreaterThan(0)
    await server.close()
  })

  it('a port that is not a whole number in range throws a clear error at once', () => {
    expect(() => startServer({ port: Number.NaN, log: () => {} })).toThrow(/whole number from 0 to 65535/)
    expect(() => startServer({ port: 70000, log: () => {} })).toThrow(/whole number from 0 to 65535/)
    const saved = process.env.PORT
    process.env.PORT = 'abc'
    try {
      expect(() => startServer({ log: () => {} })).toThrow(/PORT="abc"/)
    } finally {
      if (saved === undefined) delete process.env.PORT
      else process.env.PORT = saved
    }
  })
})
