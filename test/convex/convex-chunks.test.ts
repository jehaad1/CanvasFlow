import { describe, expect, it } from 'vitest'
import { SyncDoc, type SyncDocState } from '../../src/core'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'
import type { Message } from '../../src/collab/protocol'
import { fakeConvex, merged, replay, stateOf, type FakeConvex } from './fake-convex'

// Rooms stored by earlier versions: one `cf_snapshots` document, or the serialized snapshot cut into `cf_snapshot_chunks`
// behind a head. They must keep loading, and convert to records a bounded step at a time.

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
type Push = { kind: 'ops' | 'state'; payload: string }

/** Cut `text` into pieces of `size` characters, never inside a surrogate pair. */
function cut(text: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + size)
    const c = text.charCodeAt(end - 1)
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end++
    out.push(text.slice(i, end))
    i = end
  }
  return out
}

/** The chunked snapshot of the previous version: a head naming generation `gen`, and the state's JSON in pieces. */
function seedFormat1(cx: FakeConvex, state: SyncDocState, upToSeq: number, chars: number, gen = 1) {
  const parts = cut(JSON.stringify(state), chars)
  cx.seed(
    'cf_snapshot_chunks',
    parts.map((data, seq) => ({ room: 'r', generation: gen, seq, bytes: Buffer.byteLength(data), data })),
  )
  cx.seed('cf_snapshot_heads', [{ room: 'r', generation: gen, upToSeq, chunks: parts.length, bytes: parts.reduce((n, p) => n + Buffer.byteLength(p), 0) }])
  return parts.length
}
const seedLegacy = (cx: FakeConvex, state: SyncDocState, upToSeq: number) => cx.seed('cf_snapshots', [{ room: 'r', upToSeq, state: JSON.stringify(state) }])

/** What a fresh client ends up with, whatever the room's format: the snapshot (pages or inline), then the log after it. */
async function clientView(cx: FakeConvex): Promise<SyncDocState> {
  const { state, seq } = await cx.loadAll()
  const doc = new SyncDoc('view')
  doc.mergeState(state)
  for (let after = seq; ; ) {
    const pulled = await cx.call('pull', { room: 'r', after })
    if (!pulled.entries.length) break
    for (const e of pulled.entries) {
      if (e.kind === 'state') doc.mergeState(JSON.parse(e.payload))
      else doc.applyRemote(JSON.parse(e.payload))
      after = e.seq
    }
  }
  return doc.getState()
}

/** Text that is hard on a streaming JSON scanner: quotes, backslashes, braces, commas, a record look-alike, astral characters. */
const nasty = (i: number) => `${i}:"q"\\\\{"x":{}},[,]}"records":{ 😀€é \\" ${'}{'.repeat(i % 7)}`.padEnd(40 + (i % 5) * 700, '😀"}')

describe('rooms still in the chunked format of earlier versions', () => {
  it('load answers as before: inline when small, chunk by chunk when big, and a transport reads both', async () => {
    const old = merged(stateOf('o', 6, 4_000, nasty))
    const small = fakeConvex()
    seedFormat1(small, old, 5, 1_000)
    const r = await small.load()
    expect(r.format).toBeUndefined()
    expect(r.seq).toBe(5)
    expect(JSON.parse(r.state)).toEqual(merged(old))

    const big = fakeConvex({ loadInlineBytes: 1_000 })
    const count = seedFormat1(big, old, 5, 4_000)
    const late = stateOf('late', 1, 100)
    await big.push(JSON.stringify(late)) // seq 6, past the snapshot: it arrives through pull
    const first = await big.load()
    expect(first.state).toBeNull()
    expect(first.chunks).toEqual({ generation: 1, count })
    expect(await big.call('loadChunk', { room: 'r', generation: 1, seq: count })).toBeNull()
    expect(await big.call('loadChunk', { room: 'r', generation: 2, seq: 0 })).toBeNull()

    const got: Message[] = []
    const queried: string[] = []
    const base = big.client()
    const client: ConvexClientLike = { ...base, query: (fn, args) => (queried.push(fn === big.fns.loadChunk ? 'chunk' : fn === big.fns.loadRecords ? 'records' : 'other'), base.query(fn, args)) }
    const t = new ConvexTransport(client, big.fns, 'r')
    t.onMessage((m) => got.push(m))
    t.connect()
    await tick(80)
    t.disconnect()
    expect(queried.filter((q) => q === 'chunk')).toHaveLength(count)
    expect(queried).not.toContain('records')
    const states = (got.filter((m) => m.t === 'state') as Extract<Message, { t: 'state' }>[]).map((m) => m.state)
    expect(merged(...states)).toEqual(merged(old, late))
  })

  it('an old single-document snapshot still loads, and a pull behind it is told to reload', async () => {
    const cx = fakeConvex()
    const old = merged(stateOf('old', 3, 500))
    const late = stateOf('new', 2, 500)
    seedLegacy(cx, old, 7)
    expect(await cx.push(JSON.stringify(late))).toBe(8)
    const r = await cx.load()
    expect(r.seq).toBe(8)
    expect(JSON.parse(r.state)).toEqual(merged(old, late))
    expect((await cx.call('pull', { room: 'r', after: 1 })).reload).toBe(true)
  })

  it('converts a chunked snapshot to records in bounded steps; pushes keep landing and every moment reads right', async () => {
    const CAP = 100_000
    // A tight read cap: a step reads a few chunks (and the record it is assembling), never the whole snapshot (~150 KB here).
    const cx = fakeConvex({ compactBytes: 12_000, snapshotChunkBytes: 5_000 }, undefined, { readBytes: CAP })
    const old = merged(stateOf('o', 60, 0, nasty))
    // A record bigger than several chunks, so one entry straddles many.
    const hugeFields = Array.from({ length: 14 }, (_, i) => `props.f${i}`)
    old.records['shape:huge'] = {
      values: Object.fromEntries(hugeFields.map((k, i) => [k, nasty(3 + i)])),
      stamps: Object.fromEntries(hugeFields.map((k) => [k, { c: 9, id: 'o' }])),
      create: { c: 9, id: 'o' },
    }
    const chunks = seedFormat1(cx, old, 10, 3_000)
    expect(chunks).toBeGreaterThan(15)
    expect(cx.rows('cf_snapshot_heads')[0]!.bytes).toBeGreaterThan(CAP * 1.5) // the whole snapshot would not fit one call
    cx.seed('cf_log', [])
    const pushes: Push[] = []
    const expectedFrom = () => replay(pushes, [old])
    let steps = 0
    let during = 0
    for (;;) {
      // A push before every step, from "another client".
      const s = stateOf(`p${steps}_`, 1, 200)
      pushes.push({ kind: 'state', payload: JSON.stringify(s) })
      expect(await cx.push(JSON.stringify(s))).toBe(11 + steps)
      cx.stats.maxRead = 0
      const r = await cx.step()
      steps++
      expect(cx.stats.maxRead).toBeLessThan(CAP)
      const head = cx.rows('cf_snapshot_heads')[0]!
      if (head.format !== 2) {
        during++
        // Still the old snapshot for readers, nothing folded, the log keeps growing.
        expect(head.generation).toBe(1)
        expect(head.upToSeq).toBe(10)
        expect(r.done).toBe(false)
        expect(cx.rows('cf_log')).toHaveLength(steps)
      }
      if (r.done) break
      expect(steps).toBeLessThan(80)
    }
    expect(during).toBeGreaterThan(5)
    const head = cx.rows('cf_snapshot_heads')[0]!
    expect(head).toMatchObject({ format: 2, generation: 0, chunks: 0, bytes: 0 })
    expect(head.migrate).toBeUndefined()
    expect(head.cleanup).toBeUndefined()
    expect(cx.rows('cf_snapshot_chunks')).toHaveLength(0)
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect(head.upToSeq).toBe(10 + steps)
    cx.cap.readBytes = Infinity
    expect(await clientView(cx)).toEqual(expectedFrom())
    // The huge record spans several documents, none over the chunk size.
    const huge = cx.rows('cf_records').filter((r) => r.recordId === 'shape:huge')
    expect(huge.length).toBeGreaterThan(4)
    // A part stays within the chunk size unless it is a single field, which cannot be cut.
    for (const h of huge) if (Object.keys(JSON.parse(h.data).values).length > 1) expect(h.bytes).toBeLessThanOrEqual(5_000)
  })

  it('reads stay right while a conversion is half done (the old snapshot is what readers see)', async () => {
    const cx = fakeConvex({ compactBytes: 10_000 })
    const old = merged(stateOf('o', 40, 0, nasty))
    seedFormat1(cx, old, 3, 2_500)
    const pushes: Push[] = []
    const late = stateOf('late', 2, 300)
    pushes.push({ kind: 'state', payload: JSON.stringify(late) })
    await cx.push(JSON.stringify(late))
    let steps = 0
    for (;;) {
      const r = await cx.step()
      steps++
      expect(await clientView(cx)).toEqual(replay(pushes, [old]))
      if (r.done) break
    }
    expect(steps).toBeGreaterThan(3)
    expect(await clientView(cx)).toEqual(replay(pushes, [old]))
  })

  it('converts a legacy single document in bounded steps (at most 1000 records each)', async () => {
    const cx = fakeConvex({}, undefined, { writeDocs: 1_200 })
    const old = merged(stateOf('l', 2_500, 20))
    seedLegacy(cx, old, 7)
    const late = stateOf('x', 3, 50)
    expect(await cx.push(JSON.stringify(late))).toBe(8)
    let steps = 0
    for (;;) {
      const r = await cx.step()
      steps++
      const head = cx.rows('cf_snapshot_heads')[0]
      if (head?.format !== 2) {
        expect(cx.rows('cf_snapshots')).toHaveLength(1) // readers still have the document
        expect(JSON.parse((await cx.load()).state)).toEqual(merged(old, late))
      }
      if (r.done) break
      expect(steps).toBeLessThan(20)
    }
    expect(steps).toBeGreaterThanOrEqual(4)
    expect(cx.stats.maxWriteDocs).toBeLessThanOrEqual(1_200)
    expect(cx.rows('cf_snapshots')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]).toMatchObject({ format: 2, upToSeq: 8 })
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect((await cx.loadAll()).state).toEqual(merged(old, late))
    expect(await cx.push(JSON.stringify(stateOf('z', 1, 10)))).toBe(9)
  }, 30_000)

  it('the old rows are swept over steps that each read a bounded amount', async () => {
    const cx = fakeConvex({ compactBytes: 20_000 })
    const old = merged(stateOf('o', 20, 6_000))
    const chunks = seedFormat1(cx, old, 0, 5_000)
    let converted = false
    let sweeps = 0
    for (let n = 0; n < 100; n++) {
      const before = cx.rows('cf_snapshot_chunks').length
      const wasRecords = cx.rows('cf_snapshot_heads')[0]?.format === 2
      cx.stats.maxRead = 0
      const r = await cx.step()
      if (wasRecords && before > 0) {
        converted = true
        if (cx.rows('cf_snapshot_chunks').length < before) sweeps++
        // Half a step's budget plus the one piece that crosses it.
        expect(cx.stats.maxRead).toBeLessThan(10_000 + 6_000 + 1_000)
      }
      if (r.done) break
    }
    expect(converted).toBe(true)
    expect(chunks).toBeGreaterThan(20)
    expect(sweeps).toBeGreaterThan(2)
    expect(cx.rows('cf_snapshot_chunks')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]!.cleanup).toBeUndefined()
    expect((await cx.loadAll()).state).toEqual(merged(old))
  })

  it('a new room starts as records, and a head left by an unfinished older build is cleaned up', async () => {
    const fresh = fakeConvex()
    await fresh.push(JSON.stringify(stateOf('a', 2, 50)))
    await fresh.drain()
    expect(fresh.rows('cf_snapshot_heads')[0]).toMatchObject({ format: 2, upToSeq: 1 })
    expect(fresh.rows('cf_snapshots')).toHaveLength(0)

    const cx = fakeConvex()
    // An older version had started building generation 1 (three chunks written), no snapshot live yet.
    cx.seed('cf_snapshot_chunks', [0, 1, 2].map((seq) => ({ room: 'r', generation: 1, seq, bytes: 3, data: 'abc' })))
    cx.seed('cf_snapshot_heads', [{ room: 'r', generation: 0, upToSeq: 0, chunks: 0, bytes: 0, building: { generation: 1, upToSeq: 2, chunks: 5, bytes: 15, check: 'x', written: 3 } }])
    const pushes: Push[] = []
    for (const s of [stateOf('a', 2, 50), stateOf('b', 2, 50)]) {
      pushes.push({ kind: 'state', payload: JSON.stringify(s) })
      await cx.push(JSON.stringify(s))
    }
    await cx.drain()
    expect(cx.rows('cf_snapshot_chunks')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]).toMatchObject({ format: 2, upToSeq: 2 })
    expect(cx.rows('cf_snapshot_heads')[0]!.building).toBeUndefined()
    expect((await cx.loadAll()).state).toEqual(replay(pushes))
  })

  it('a chunked snapshot with a missing piece fails loudly and leaves the room untouched', async () => {
    const cx = fakeConvex()
    seedFormat1(cx, merged(stateOf('a', 6, 2_000)), 3, 1_500)
    const lost = cx.rows('cf_snapshot_chunks').find((c) => c.seq === 2)!
    cx.tables.get('cf_snapshot_chunks')!.delete(lost._id)
    const before = JSON.stringify([cx.rows('cf_records'), cx.rows('cf_snapshot_heads')])
    await expect(cx.drain()).rejects.toThrow('missing')
    expect(JSON.stringify([cx.rows('cf_records'), cx.rows('cf_snapshot_heads')])).toBe(before)
  })

  it('a client can be handed a format-2 room only if the api exports loadRecords', async () => {
    const cx = fakeConvex()
    await cx.push(JSON.stringify(stateOf('a', 2, 50)))
    await cx.drain()
    const { loadRecords: _omit, ...api } = cx.fns
    void _omit
    const errors: unknown[] = []
    const t = new ConvexTransport(cx.client(), api as never, 'r', { onError: (e) => errors.push(e) })
    t.connect()
    await tick(60)
    t.disconnect()
    expect(String((errors[0] as Error)?.message)).toContain('loadRecords')
  })
})
