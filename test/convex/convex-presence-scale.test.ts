import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConvexTransport, PRESENCE_STALE_MS } from '../../src/convex'
import type { Message, Presence } from '../../src/collab/protocol'
import { fakeConvex, type FakeConvex } from './fake-convex'

// Presence at scale: a cursor move wakes every subscriber of the room, so what one round of moves costs (rows sent to subscribers)
// must not grow with the square of the room. A limit on the rows of a result, a minimum interval per client and a bounded sweep
// keep the work of every write and every subscriber bounded.

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const ROOM = 'r'
const move = (cx: FakeConvex, clientId: string, x: number) => cx.call('setPresence', { room: ROOM, clientId, presence: JSON.stringify({ x }) })

afterEach(() => vi.useRealTimers())

/**
 * N clients, each subscribed to the room's presence, each moving its cursor once per round (150 ms apart, the transport's default
 * interval). Returns the rows sent to subscribers in the last round: every subscriber re-runs once per round (the changes of one
 * moment are batched into one update, which is the best case for the old unbounded query).
 */
async function rowsPerRound(n: number, options: Record<string, unknown>, rounds = 3) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_000_000)
  const cx = fakeConvex(options)
  const client = cx.reactiveClient()
  const lastRows: number[] = new Array(n).fill(0)
  const ids = Array.from({ length: n }, (_, i) => `c${i}`)
  ids.forEach((_, i) => client.onUpdate(cx.fns.presence, { room: ROOM }, (rows: unknown[]) => (lastRows[i] = rows.length)))
  await tick(1)
  for (const id of ids) await move(cx, id, 0)
  await cx.flush()
  let sent = 0
  let maxPerSubscriber = 0
  for (let round = 1; round <= rounds; round++) {
    vi.advanceTimersByTime(150)
    cx.delivered.rows = cx.delivered.updates = 0
    for (const id of ids) await move(cx, id, round)
    await cx.flush()
    sent = cx.delivered.rows
    maxPerSubscriber = Math.max(...lastRows)
  }
  return { sent, maxPerSubscriber, writes: cx.stats.calls }
}

describe('convex presence scale: rows sent per round of cursor moves', () => {
  const LIMIT = 50
  const sizes = [10, 50, 200]
  const unbounded = { presenceLimit: Infinity, presenceMinInterval: 0 }

  it('unbounded (the old query) sends N squared rows per round', async () => {
    for (const n of sizes) expect((await rowsPerRound(n, unbounded)).sent).toBe(n * n)
  })

  it('by default a subscriber never gets more than the limit, so a round sends at most N times the limit', async () => {
    const table: Record<string, unknown>[] = []
    for (const n of sizes) {
      const before = (await rowsPerRound(n, unbounded)).sent
      const after = await rowsPerRound(n, {})
      table.push({ N: n, before, after: after.sent, perSubscriber: after.maxPerSubscriber })
      expect(after.maxPerSubscriber).toBeLessThanOrEqual(LIMIT)
      expect(after.sent).toBe(n * Math.min(n, LIMIT))
      expect(after.sent).toBeLessThanOrEqual(n * LIMIT)
    }
    // Linear once the limit is reached: four times the clients, four times the rows (not sixteen).
    const at = (n: number) => (table.find((t) => t.N === n)!.after as number)
    expect(at(200)).toBe(4 * 50 * 50)
    expect(at(200) / at(50)).toBeLessThanOrEqual(4)
    if (process.env.CF_BENCH) console.table(table)
  })

  it('presenceLimit is configurable', async () => {
    const r = await rowsPerRound(30, { presenceLimit: 8 })
    expect(r.maxPerSubscriber).toBe(8)
    expect(r.sent).toBe(30 * 8)
  })
})

describe('convex presence query', () => {
  it('returns the most recently updated rows, newest first, up to the limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex({ presenceLimit: 3 })
    for (let i = 0; i < 6; i++) {
      await move(cx, `c${i}`, i)
      vi.advanceTimersByTime(10)
    }
    expect((await cx.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)).toEqual(['c5', 'c4', 'c3'])
    // An old client that moves again is the most recent, and pushes the oldest of the three out.
    vi.advanceTimersByTime(200)
    await move(cx, 'c0', 99)
    expect((await cx.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)).toEqual(['c0', 'c5', 'c4'])
  })

  it('does not return a client that left without a goodbye (older than the newest by the stale window)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex()
    await move(cx, 'ghost', 1)
    vi.advanceTimersByTime(PRESENCE_STALE_MS + 1)
    await move(cx, 'alive', 2)
    expect((await cx.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)).toEqual(['alive'])
    // Within the window it is still there.
    const cy = fakeConvex()
    await move(cy, 'recent', 1)
    vi.advanceTimersByTime(PRESENCE_STALE_MS - 1)
    await move(cy, 'alive', 2)
    expect((await cy.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)).toEqual(['alive', 'recent'])
  })

  it('reads a bounded number of rows however many clients the room has had', async () => {
    const cx = fakeConvex({ presenceLimit: 20 })
    const now = Date.now()
    cx.seed('cf_presence', Array.from({ length: 2000 }, (_, i) => ({ room: ROOM, clientId: `c${i}`, presence: '{}', updatedAt: now - i })))
    cx.stats.maxReadDocs = 0
    const rows = await cx.call('presence', { room: ROOM })
    expect(rows).toHaveLength(20)
    expect(cx.stats.maxReadDocs).toBeLessThanOrEqual(21)
  })

  it('only the room asked for is read', async () => {
    const cx = fakeConvex()
    await cx.call('setPresence', { room: 'other', clientId: 'x', presence: '{}' })
    await cx.call('setPresence', { room: ROOM, clientId: 'y', presence: '{}' })
    expect((await cx.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)).toEqual(['y'])
  })
})

describe('convex setPresence write coalescing', () => {
  it('a flood from one client is one write and wakes subscribers once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex()
    const client = cx.reactiveClient()
    let seen: { presence: string }[] = []
    client.onUpdate(cx.fns.presence, { room: ROOM }, (rows) => (seen = rows))
    await tick(1)
    await move(cx, 'hostile', 0)
    await cx.flush()
    cx.delivered.updates = 0
    const answers = []
    for (let i = 1; i <= 100; i++) answers.push(await move(cx, 'hostile', i))
    await cx.flush()
    expect(answers.every((a) => a && a.throttled && a.retryAfter > 0 && a.retryAfter <= 100)).toBe(true)
    expect(cx.delivered.updates).toBe(0)
    expect(JSON.parse(seen[0]!.presence).x).toBe(0)
    expect(cx.rows('cf_presence')).toHaveLength(1)
    // After the interval the next one lands.
    vi.advanceTimersByTime(100)
    expect(await move(cx, 'hostile', 101)).toBeUndefined()
    await cx.flush()
    expect(cx.delivered.updates).toBe(1)
    expect(JSON.parse(seen[0]!.presence).x).toBe(101)
  })

  it('the interval is per client: one client being throttled does not hold back another', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex()
    await move(cx, 'a', 1)
    await move(cx, 'b', 1)
    expect(await move(cx, 'a', 2)).toMatchObject({ throttled: true })
    expect(await move(cx, 'b', 2)).toMatchObject({ throttled: true })
    expect(await move(cx, 'c', 1)).toBeUndefined()
  })

  it('presenceMinInterval is configurable and 0 accepts everything, as before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const slow = fakeConvex({ presenceMinInterval: 1000 })
    await move(slow, 'a', 1)
    vi.advanceTimersByTime(500)
    expect(await move(slow, 'a', 2)).toMatchObject({ throttled: true, retryAfter: 500 })
    vi.advanceTimersByTime(500)
    expect(await move(slow, 'a', 3)).toBeUndefined()
    const off = fakeConvex({ presenceMinInterval: 0 })
    await move(off, 'a', 1)
    expect(await move(off, 'a', 2)).toBeUndefined()
    expect(JSON.parse(off.rows('cf_presence')[0]!.presence).x).toBe(2)
  })

  it('a throttled call still has to be the caller\'s own (identify runs first)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex({ identify: (ctx: { user: string }) => ctx.user })
    const as = (user: string, clientId: string) => cx.run(cx.fns.setPresence, { room: ROOM, clientId, presence: '{}' }, { user })
    await as('alice', 'alice')
    await expect(as('mallory', 'alice')).rejects.toThrow('does not belong')
    expect(await as('alice', 'alice')).toMatchObject({ throttled: true })
  })
})

describe('convex presence sweep is bounded', () => {
  it('a newcomer reads and deletes only a batch of stale rows, not the room', async () => {
    const cx = fakeConvex({ presenceTtl: 1000 })
    const now = Date.now()
    cx.seed('cf_presence', Array.from({ length: 500 }, (_, i) => ({ room: ROOM, clientId: `old${i}`, presence: '{}', updatedAt: now - 3_600_000 + i })))
    cx.seed('cf_presence', Array.from({ length: 100 }, (_, i) => ({ room: ROOM, clientId: `live${i}`, presence: '{}', updatedAt: now - 10 })))
    cx.stats.maxReadDocs = 0
    cx.stats.maxWriteDocs = 0
    await move(cx, 'new', 1)
    expect(cx.stats.maxReadDocs).toBeLessThanOrEqual(40)
    expect(cx.stats.maxWriteDocs).toBeLessThanOrEqual(40)
    expect(cx.rows('cf_presence').filter((r) => r.clientId.startsWith('old'))).toHaveLength(500 - 32)
    // The rest go over the next joins; live rows are never touched.
    for (let i = 0; i < 20; i++) await move(cx, `n${i}`, 1)
    expect(cx.rows('cf_presence').filter((r) => r.clientId.startsWith('old'))).toHaveLength(0)
    expect(cx.rows('cf_presence').filter((r) => r.clientId.startsWith('live'))).toHaveLength(100)
  })

  it('stale rows sit behind the live ones, so they never take a slot of the limit', async () => {
    const cx = fakeConvex({ presenceTtl: 1000, presenceLimit: 5 })
    const now = Date.now()
    cx.seed('cf_presence', Array.from({ length: 50 }, (_, i) => ({ room: ROOM, clientId: `old${i}`, presence: '{}', updatedAt: now - 3_600_000 + i })))
    for (let i = 0; i < 4; i++) await move(cx, `c${i}`, i)
    const ids = (await cx.call('presence', { room: ROOM })).map((r: { clientId: string }) => r.clientId)
    expect(ids.sort()).toEqual(['c0', 'c1', 'c2', 'c3'])
  })
})

describe('ConvexTransport presence under the server interval', () => {
  const presence = (name: string, x: number): Presence => ({
    user: { id: name, name, color: '#888888' },
    cursor: { x, y: 0 },
    pageId: 'page:p',
    selectedIds: [],
    viewport: { x: 0, y: 0, w: 100, h: 100 },
    laser: [],
    tool: 'select',
    editingId: null,
    time: 1,
  })
  const cursorX = (cx: FakeConvex, id: string) => JSON.parse(cx.rows('cf_presence').find((r) => r.clientId === id)!.presence).cursor.x

  it('an update the server held back is sent again, so the final position lands', async () => {
    const cx = fakeConvex({ presenceMinInterval: 80 })
    const t = new ConvexTransport(cx.client(), cx.fns, ROOM, { presenceInterval: 1 })
    t.connect()
    await tick(5)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 1), v: 2 })
    await tick(10)
    expect(cursorX(cx, 'A')).toBe(1)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 2), v: 2 })
    await tick(20)
    expect(cursorX(cx, 'A')).toBe(1) // held back
    await tick(150)
    expect(cursorX(cx, 'A')).toBe(2) // and sent again
    t.disconnect()
  })

  it('a newer update replaces the held-back one instead of both being sent', async () => {
    const cx = fakeConvex({ presenceMinInterval: 80 })
    const sent: number[] = []
    const inner = cx.client()
    const client = { ...inner, mutation: (fn: unknown, args: { presence?: string }) => (args.presence && sent.push(JSON.parse(args.presence).cursor.x), inner.mutation(fn, args)) }
    const t = new ConvexTransport(client, cx.fns, ROOM, { presenceInterval: 1 })
    t.connect()
    await tick(5)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 1), v: 2 })
    await tick(10)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 2), v: 2 })
    await tick(10)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 3), v: 2 })
    await tick(200)
    expect(cursorX(cx, 'A')).toBe(3)
    expect(sent).not.toContain(undefined)
    expect(sent.filter((x) => x === 2).length).toBeLessThanOrEqual(1)
    t.disconnect()
  })

  it('saying goodbye cancels a held-back update, so the client does not come back', async () => {
    const cx = fakeConvex({ presenceMinInterval: 80 })
    const t = new ConvexTransport(cx.client(), cx.fns, ROOM, { presenceInterval: 1 })
    t.connect()
    await tick(5)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 1), v: 2 })
    await tick(10)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 2), v: 2 })
    await tick(10)
    t.send({ t: 'bye', from: 'A' })
    await tick(200)
    expect(cx.rows('cf_presence')).toHaveLength(0)
    t.disconnect()
  })

  it('a closed transport does not send a held-back update', async () => {
    const cx = fakeConvex({ presenceMinInterval: 80 })
    const t = new ConvexTransport(cx.client(), cx.fns, ROOM, { presenceInterval: 1 })
    t.connect()
    await tick(5)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 1), v: 2 })
    await tick(10)
    t.send({ t: 'presence', from: 'A', presence: presence('A', 2), v: 2 })
    await tick(10)
    t.disconnect()
    await tick(200)
    expect(cursorX(cx, 'A')).toBe(1)
  })

  it('departed clients disappear promptly: a leave reaches the others on the next update, even in a room past the limit', async () => {
    const cx = fakeConvex({ presenceLimit: 3, presenceMinInterval: 0 })
    const client = cx.reactiveClient()
    const t = new ConvexTransport(client, cx.fns, ROOM, { presenceInterval: 1 })
    const seen: Message[] = []
    t.onMessage((m) => seen.push(m))
    t.connect()
    await tick(10)
    for (const id of ['p1', 'p2']) await cx.call('setPresence', { room: ROOM, clientId: id, presence: JSON.stringify(presence(id, 1)) })
    await cx.flush()
    expect(seen.filter((m) => m.t === 'presence').map((m) => m.from).sort()).toEqual(['p1', 'p2'])
    await cx.call('leave', { room: ROOM, clientId: 'p1' })
    await cx.flush()
    expect(seen.some((m) => m.t === 'bye' && m.from === 'p1')).toBe(true)
    t.disconnect()
  })

  it('a peer pushed out by the limit is dropped, and shown again when it moves', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const cx = fakeConvex({ presenceLimit: 3, presenceMinInterval: 0 })
    const client = cx.reactiveClient()
    const t = new ConvexTransport(client, cx.fns, ROOM, { presenceInterval: 1 })
    const seen: Message[] = []
    t.onMessage((m) => seen.push(m))
    t.connect()
    await vi.waitFor(() => expect(cx.stats.calls).toBeGreaterThan(0))
    const set = async (id: string, x: number) => {
      vi.advanceTimersByTime(10)
      await cx.call('setPresence', { room: ROOM, clientId: id, presence: JSON.stringify(presence(id, x)) })
      await cx.flush()
    }
    for (const id of ['p1', 'p2', 'p3', 'p4']) await set(id, 1)
    expect(seen.some((m) => m.t === 'bye' && m.from === 'p1')).toBe(true)
    seen.length = 0
    await set('p1', 2)
    expect(seen.some((m) => m.t === 'presence' && m.from === 'p1')).toBe(true)
    t.disconnect()
  })
})
