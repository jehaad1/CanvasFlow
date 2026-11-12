import { beforeAll, describe, expect, it } from 'vitest'
import { SyncDoc, createEditor, type SyncDocState, type SyncOp } from '../../src/core'
import { CollabClient } from '../../src/collab/CollabClient'
import { canvasflowFunctions, canvasflowTables, ConvexTransport, type ConvexClientLike } from '../../src/convex'
import type { Message } from '../../src/collab/protocol'
import { MIB, fakeConvex, merged, replay, stateOf, type FakeConvex } from './fake-convex'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
type Push = { kind: 'ops' | 'state'; payload: string }

/** Push every one of `states` and remember them. */
async function pushStates(cx: FakeConvex, log: Push[], ...states: SyncDocState[]) {
  for (const s of states) {
    const payload = JSON.stringify(s)
    log.push({ kind: 'state', payload })
    await cx.push(payload)
  }
}
async function pushOps(cx: FakeConvex, log: Push[], ops: SyncOp[]) {
  const payload = JSON.stringify(ops)
  log.push({ kind: 'ops', payload })
  await cx.push(payload, 'ops')
}
const patch = (id: string, field: string, value: unknown, c: number, by = 'x'): SyncOp => ({ t: 'patch', id, fields: { [field]: [value, { c, id: by }] } })

/** What a fresh client ends up with: the records, then the log after them (the way ConvexTransport and CollabClient do it). */
async function clientView(cx: FakeConvex, room = 'r'): Promise<SyncDocState> {
  const { state, seq } = await cx.loadAll(room)
  const doc = new SyncDoc('view')
  doc.mergeState(state)
  // A pull answers with a bounded batch: keep asking, as the transport's subscription does.
  for (let after = seq, first = true; ; first = false) {
    const pulled = await cx.call('pull', { room, after })
    if (first) expect(pulled.reload).toBe(false)
    if (!pulled.entries.length) break
    for (const e of pulled.entries) {
      if (e.kind === 'state') doc.mergeState(JSON.parse(e.payload))
      else doc.applyRemote(JSON.parse(e.payload))
      after = e.seq
    }
  }
  return doc.getState()
}

describe('records: a 30 MB board', () => {
  // Each function call may read at most 2 MB in the fake; a step that read the whole snapshot would throw.
  const options = { compactEvery: 1, compactBytes: 600_000, loadInlineBytes: 1_000_000 }
  const pushes: Push[] = []
  let cx: FakeConvex
  let steps = 0

  beforeAll(async () => {
    cx = fakeConvex(options)
    // 100 pushes of 30 records x 10 KB: 30 MB. `compactEvery: 1` makes every push run a compaction step inside its own mutation.
    for (let k = 0; k < 100; k++) await pushStates(cx, pushes, stateOf(`b${k}_`, 30, 10_000))
    steps = await cx.drain()
  }, 120_000)

  it('compacts and loads without any call reading more than 2 MB', async () => {
    const records = cx.rows('cf_records')
    const bytes = records.reduce((n, r) => n + (r.bytes as number), 0)
    expect(bytes).toBeGreaterThan(29_000_000)
    expect(records).toHaveLength(3000)
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_chunks')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]).toMatchObject({ format: 2, upToSeq: 100 })
    expect(cx.stats.maxRead).toBeLessThanOrEqual(2 * MIB)
    expect(cx.stats.maxWriteDocs).toBeLessThanOrEqual(1500)
    expect(steps).toBeGreaterThanOrEqual(1)
    for (const r of records) expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(MIB)

    const got = await cx.loadAll()
    expect(got.seq).toBe(100)
    expect(got.pages).toBeGreaterThan(25)
    expect(got.state).toEqual(replay(pushes))
  }, 120_000)

  it('edits to a few records of the big board cost a few records, not the board', async () => {
    const small = fakeConvex(options)
    await small.push(JSON.stringify(stateOf('s', 5, 10_000)))
    await small.drain()
    const op = (id: string) => JSON.stringify([patch(id, 'props.text', 'edited', 5_000)])
    const cost = async (c: FakeConvex, id: string) => {
      await c.push(op(id), 'ops')
      c.stats.maxRead = 0
      const r = await c.step()
      expect(r.done).toBe(true)
      return c.stats.maxRead
    }
    const onSmall = await cost(small, 'shape:s0')
    const onBig = await cost(cx, 'shape:b50_3')
    pushes.push({ kind: 'ops', payload: op('shape:b50_3') })
    expect(onBig).toBeLessThan(40_000)
    expect(Math.abs(onBig - onSmall)).toBeLessThan(2_000)
  }, 120_000)

  it('a mixed workload of edits, deletes and fresh states on the big board stays under the cap and equals a plain replay', async () => {
    const ops: SyncOp[][] = []
    for (let j = 0; j < 40; j++) {
      const k = (j * 7) % 100
      const i = (j * 3) % 30
      ops.push([patch(`shape:b${k}_${i}`, 'props.text', `v${j}`.padEnd(300, 'z'), 6_000 + j, 'y'), { t: 'del', id: `shape:b${(k + 1) % 100}_${i}`, stamp: { c: 6_000 + j, id: 'y' } }])
    }
    for (const o of ops) await pushOps(cx, pushes, o)
    await pushStates(cx, pushes, stateOf('late', 20, 3_000))
    await cx.drain()
    expect(cx.stats.maxRead).toBeLessThanOrEqual(2 * MIB)
    expect((await cx.loadAll()).state).toEqual(replay(pushes))
  }, 120_000)

  it('ConvexTransport loads the paged board and a CollabClient shows it', async () => {
    const got: Message[] = []
    const t = new ConvexTransport(cx.client(), cx.fns, 'r')
    t.onMessage((m) => got.push(m))
    t.connect()
    for (let n = 0; n < 200 && !got.some((m) => m.t === 'state'); n++) await tick(50)
    t.disconnect()
    const state = got.find((m) => m.t === 'state') as Extract<Message, { t: 'state' }>
    expect(state.server).toBe(true)
    expect(state.v).toBe(2)
    expect(Object.keys(state.state.records)).toHaveLength(Object.keys((await cx.loadAll()).state.records).length)
  }, 120_000)
})

describe('records: compaction semantics', () => {
  it('a push landing between the steps of a fold is neither lost nor misnumbered', async () => {
    const cx = fakeConvex({ compactBatch: 1, compactBytes: 1 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, stateOf('a', 4, 100), stateOf('b', 4, 100), stateOf('c', 4, 100))
    const seqs: number[] = []
    for (let n = 0; n < 8; n++) {
      const r = await cx.step()
      // A push in the middle of the backlog gets the next number whether or not the log is empty right now.
      const s = stateOf(`mid${n}_`, 2, 50)
      pushes.push({ kind: 'state', payload: JSON.stringify(s) })
      seqs.push(await cx.push(JSON.stringify(s)))
      expect(await clientView(cx)).toEqual(replay(pushes))
      if (r.done && n > 5) break
    }
    expect(seqs).toEqual(seqs.map((_, i) => i + 4))
    await cx.drain()
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]!.upToSeq).toBe(seqs.at(-1))
    expect(await clientView(cx)).toEqual(replay(pushes))
    // Even with an empty log the numbers continue from what the records cover.
    expect(await cx.push(JSON.stringify(stateOf('z', 1, 10)))).toBe(seqs.at(-1)! + 1)
  })

  it('an entry too big for one step is folded in parts, and every moment in between reads right', async () => {
    const cx = fakeConvex({ compactBytes: 150_000 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, ...[0, 1, 2, 3].map((k) => stateOf(`w${k}_`, 10, 20_000)))
    await cx.drain()
    // One small entry that touches all 40 records (800 KB): the step reads ~8 of them.
    const touch: SyncOp[] = []
    for (let k = 0; k < 4; k++) for (let i = 0; i < 10; i++) touch.push(patch(`shape:w${k}_${i}`, 'props.text', `t${k}${i}`, 900 + k * 10 + i, 'p'))
    await pushOps(cx, pushes, touch)
    const expected = replay(pushes)
    let steps = 0
    let sawPartial = false
    for (;;) {
      cx.stats.maxRead = 0
      const r = await cx.step()
      steps++
      expect(cx.stats.maxRead).toBeLessThan(150_000 + 30_000)
      const head = cx.rows('cf_snapshot_heads')[0]!
      if (head.partial) {
        sawPartial = true
        expect(head.partial.seq).toBe(5)
        expect(cx.rows('cf_log')).toHaveLength(1) // the entry stays until its last part is in
      }
      expect(await clientView(cx)).toEqual(expected)
      if (r.done) break
      expect(steps).toBeLessThan(30)
    }
    expect(sawPartial).toBe(true)
    expect(steps).toBeGreaterThan(3)
    expect(cx.rows('cf_snapshot_heads')[0]!.partial).toBeUndefined()
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect((await cx.loadAll()).state).toEqual(expected)
  })

  it('every step bumps the epoch, and a reader that paged across one is told to start over', async () => {
    const cx = fakeConvex({ loadInlineBytes: 20_000 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, stateOf('e', 30, 2_000))
    await cx.drain()
    const first = await cx.load()
    expect(first.format).toBe(2)
    expect(first.cursor).not.toBeNull()
    const epoch0 = cx.rows('cf_snapshot_heads')[0]!.epoch
    expect(first.epoch).toBe(epoch0)
    expect(await cx.call('loadRecords', { room: 'r', cursor: first.cursor, epoch: first.epoch })).toMatchObject({ epoch: epoch0 })

    await pushOps(cx, pushes, [patch('shape:e0', 'props.text', 'newer', 99)])
    await cx.drain()
    expect(cx.rows('cf_snapshot_heads')[0]!.epoch).toBeGreaterThan(epoch0)
    expect(await cx.call('loadRecords', { room: 'r', cursor: first.cursor, epoch: first.epoch })).toBeNull()

    // The transport hits that mid-load, restarts, and ends with the right board.
    const base = cx.client()
    let pages = 0
    let hit = false
    const client: ConvexClientLike = {
      ...base,
      query: async (fn, args) => {
        if (fn === cx.fns.loadRecords && ++pages === 2 && !hit) {
          hit = true
          await pushOps(cx, pushes, [patch('shape:e1', 'props.text', 'during', 100)])
          await cx.drain() // a compaction lands between two pages
        }
        return base.query(fn, args)
      },
    }
    const got: Message[] = []
    const errors: unknown[] = []
    const t = new ConvexTransport(client, cx.fns, 'r', { onError: (e) => errors.push(e) })
    t.onMessage((m) => got.push(m))
    t.connect()
    await tick(150)
    t.disconnect()
    expect(hit).toBe(true)
    expect(errors).toEqual([])
    const states = got.filter((m) => m.t === 'state') as Extract<Message, { t: 'state' }>[]
    expect(states).toHaveLength(1)
    expect(states[0]!.state).toEqual(replay(pushes))
  })

  it('a record too big for one document spans several, shrinks back, and loads whole', async () => {
    const cx = fakeConvex({ snapshotChunkBytes: 5_000 })
    const pushes: Push[] = []
    const fields = (n: number, len: number, c: number): Record<string, [unknown, { c: number; id: string }]> => {
      const out: Record<string, [unknown, { c: number; id: string }]> = {}
      for (let i = 0; i < n; i++) out[`props.f${i}`] = [`${i}`.padEnd(len, i % 2 ? '€😀é' : '😀x'), { c, id: 'a' }]
      return out
    }
    await pushOps(cx, pushes, [{ t: 'put', id: 'shape:big', create: { c: 1, id: 'a' }, fields: fields(20, 1_000, 1) }, { t: 'put', id: 'shape:small', create: { c: 1, id: 'a' }, fields: fields(2, 10, 1) }])
    await cx.drain()
    const rowsOf = (id: string) => cx.rows('cf_records').filter((r) => r.recordId === id).sort((a, b) => a.part - b.part)
    const parts = rowsOf('shape:big')
    expect(parts.length).toBeGreaterThanOrEqual(4)
    expect(parts.map((p) => p.part)).toEqual(parts.map((_, i) => i))
    for (const p of parts) {
      expect(p.bytes).toBeLessThanOrEqual(5_000)
      expect(Buffer.from(p.data, 'utf8').toString('utf8')).toBe(p.data) // never cut inside a character
    }
    expect(parts.filter((p) => p.create)).toHaveLength(1)
    expect(rowsOf('shape:small')).toHaveLength(1)
    expect(await clientView(cx)).toEqual(replay(pushes))

    // Grow it, then clear most of it: surplus parts are deleted.
    await pushOps(cx, pushes, [{ t: 'patch', id: 'shape:big', fields: fields(30, 1_000, 2) }])
    await cx.drain()
    expect(rowsOf('shape:big').length).toBeGreaterThan(parts.length)
    const shrink: Record<string, [unknown, { c: number; id: string }]> = {}
    for (let i = 0; i < 30; i++) shrink[`props.f${i}`] = [null, { c: 3, id: 'a' }]
    await pushOps(cx, pushes, [{ t: 'patch', id: 'shape:big', fields: shrink }])
    await cx.drain()
    expect(await clientView(cx)).toEqual(replay(pushes))
    const after = rowsOf('shape:big')
    expect(after.length).toBeLessThanOrEqual(parts.length)
    expect(after.map((p) => p.part)).toEqual(after.map((_, i) => i))
  })

  it('a record past maxRecordBytes keeps its last good state and does not wedge the room', async () => {
    const cx = fakeConvex({ maxRecordBytes: 50_000 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, stateOf('big', 1, 100_000), stateOf('ok', 3, 100))
    await cx.drain()
    const frozen = replay(pushes)
    const edit = [patch('shape:big0', 'props.text', 'lost', 77), patch('shape:ok1', 'props.text', 'kept', 77)]
    await pushOps(cx, [], edit)
    await cx.drain()
    const view = await clientView(cx)
    expect(view.records['shape:big0']).toEqual(frozen.records['shape:big0'])
    expect(view.records['shape:ok1']!.values['props.text']).toBe('kept')
    expect(cx.rows('cf_log')).toHaveLength(0)
  })

  it('maxCompactBytes is accepted and ignored: a big snapshot keeps compacting', async () => {
    const cx = fakeConvex({ maxCompactBytes: 1_000, snapshotStepBytes: 1, compactEvery: 1 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, stateOf('a', 5, 5_000), stateOf('b', 5, 5_000))
    await expect(cx.step()).resolves.toMatchObject({ done: true })
    await pushStates(cx, pushes, stateOf('c', 5, 5_000))
    await cx.drain()
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect(cx.rows('cf_snapshot_heads')[0]!.bytes).toBe(0)
    expect(await clientView(cx)).toEqual(replay(pushes))
  })

  it('an unreadable entry is passed over and a malformed payload cannot be pushed', async () => {
    const cx = fakeConvex()
    await cx.push(JSON.stringify(stateOf('a', 2, 50)))
    cx.seed('cf_log', [{ room: 'r', seq: 2, clientId: 'x', kind: 'ops', payload: '{not json' }, { room: 'r', seq: 3, clientId: 'x', kind: 'state', payload: '{"records":null}' }])
    await cx.push(JSON.stringify(stateOf('b', 2, 50)))
    await cx.drain()
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect((await cx.loadAll()).state).toEqual(merged(stateOf('a', 2, 50), stateOf('b', 2, 50)))
    await expect(cx.push('[1', 'ops')).rejects.toThrow('malformed')
  })

  it('converges with a plain SyncDoc replay under random ops, deletes and states (tiny budgets, tiny documents)', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      let x = seed * 7919
      const rnd = (n: number) => ((x = (x * 1103515245 + 12345) & 0x7fffffff), x % n)
      const cx = fakeConvex({ compactEvery: 3, compactBatch: 2, compactBytes: 1_500, snapshotChunkBytes: 600 })
      const pushes: Push[] = []
      const ids = Array.from({ length: 9 }, (_, i) => `shape:r${i}`)
      const stamp = () => ({ c: rnd(60), id: 'abc'[rnd(3)]! })
      const fieldSet = () => {
        const f: Record<string, [unknown, { c: number; id: string }]> = {}
        for (let n = 1 + rnd(4); n--; ) f[`props.k${rnd(6)}`] = [[`s${rnd(99)}`.padEnd(rnd(120), 'q'), rnd(50), null][rnd(3)], stamp()]
        return f
      }
      for (let n = 0; n < 60; n++) {
        const roll = rnd(10)
        if (roll < 6) {
          const ops: SyncOp[] = []
          for (let m = 1 + rnd(4); m--; ) {
            const id = ids[rnd(ids.length)]!
            const k = rnd(5)
            ops.push(k === 0 ? { t: 'del', id, stamp: stamp() } : k === 1 ? { t: 'put', id, create: stamp(), fields: fieldSet() } : { t: 'patch', id, fields: fieldSet() })
          }
          await pushOps(cx, pushes, ops)
        } else if (roll < 9) {
          const records: SyncDocState['records'] = {}
          for (let m = 1 + rnd(3); m--; ) {
            const id = ids[rnd(ids.length)]!
            const f = fieldSet()
            records[id] = { values: Object.fromEntries(Object.entries(f).map(([k, [v]]) => [k, v])), stamps: Object.fromEntries(Object.entries(f).map(([k, [, s]]) => [k, s])), ...(rnd(2) ? { create: stamp() } : {}), ...(rnd(4) === 0 ? { deleted: stamp() } : {}) }
          }
          await pushStates(cx, pushes, { records, clock: rnd(80) })
        } else await cx.step()
        if (n % 15 === 0) expect(await clientView(cx)).toEqual(replay(pushes))
      }
      await cx.drain()
      expect(cx.rows('cf_log')).toHaveLength(0)
      expect((await cx.loadAll()).state).toEqual(replay(pushes))
    }
  })
})

describe('records: functions and transport', () => {
  it('authorize guards load, loadRecords and every step', async () => {
    const seen: string[] = []
    const cx = fakeConvex({}, (_c, _r, access) => void seen.push(access))
    await cx.push(JSON.stringify(stateOf('a', 1, 10)))
    await cx.step()
    await cx.load()
    await cx.call('loadRecords', { room: 'r', cursor: '', epoch: 1 })
    await cx.call('pull', { room: 'r', after: 0 })
    expect(seen).toEqual(['write', 'write', 'read', 'read', 'read'])
    const denied = fakeConvex({}, () => {
      throw new Error('nope')
    })
    await expect(denied.call('loadRecords', { room: 'r', cursor: '', epoch: 0 })).rejects.toThrow('nope')
    await expect(denied.call('load', { room: 'r' })).rejects.toThrow('nope')
    await expect(denied.call('compact', { room: 'r' })).rejects.toThrow('nope')
  })

  it('compactStep skips authorize when internalMutation is given, so a scheduled continuation can run', async () => {
    const denied = fakeConvex({ internalMutation: (def: unknown) => def }, () => {
      throw new Error('no identity')
    })
    await expect(denied.call('compactStep', { room: 'r' })).resolves.toMatchObject({ done: true })
    await expect(denied.call('compact', { room: 'r' })).rejects.toThrow('no identity')
    const open = fakeConvex({}, () => {
      throw new Error('no identity')
    })
    await expect(open.call('compactStep', { room: 'r' })).rejects.toThrow('no identity')
  })

  it('schedules the next step while entries, parts of an entry or cleanup remain', async () => {
    const cx = fakeConvex({ compactBatch: 1, compactRef: 'ref:compact' })
    await cx.push(JSON.stringify(stateOf('a', 2, 50)))
    await cx.push(JSON.stringify(stateOf('b', 2, 50)))
    let r = await cx.step()
    expect(r.done).toBe(false)
    expect(cx.scheduled).toEqual([[0, 'ref:compact', { room: 'r' }]])
    r = await cx.step()
    expect(r.done).toBe(true)
    expect(cx.scheduled).toHaveLength(1)
  })

  it('a rolled-back step leaves the room exactly as it was', async () => {
    const cx = fakeConvex({ compactBytes: 10_000_000 }, undefined, { readBytes: 60_000 })
    const pushes: Push[] = []
    await pushStates(cx, pushes, stateOf('a', 3, 20_000))
    const before = JSON.stringify([cx.rows('cf_log'), cx.rows('cf_records'), cx.rows('cf_snapshot_heads')])
    // The log entry alone is 60 KB: reading it plus the head crosses the cap, the whole mutation is undone.
    await expect(cx.step()).rejects.toThrow('read limit')
    expect(JSON.stringify([cx.rows('cf_log'), cx.rows('cf_records'), cx.rows('cf_snapshot_heads')])).toBe(before)
  })

  it('schema declares the records table with its indexes', () => {
    const defs: Record<string, { fields: unknown; indexes: [string, string[]][] }> = {}
    const defineTable = (fields: unknown) => {
      const t = { fields, indexes: [] as [string, string[]][], index(name: string, cols: string[]) { t.indexes.push([name, cols]); return t } }
      return t
    }
    const leaf = () => ({})
    const v = new Proxy({}, { get: () => leaf }) as never
    for (const [name, t] of Object.entries(canvasflowTables({ defineTable, v }))) defs[name] = t as never
    expect(defs.cf_records!.indexes).toEqual([['by_room_id', ['room', 'recordId', 'part']]])
    expect(Object.keys(defs).sort()).toEqual(['cf_log', 'cf_presence', 'cf_records', 'cf_snapshot_chunks', 'cf_snapshot_heads', 'cf_snapshots'])
    expect(canvasflowFunctions).toBeTypeOf('function')
  })
})

describe('records: protocol version', () => {
  it('a CollabClient over ConvexTransport sees no legacy peers and keeps real nulls, through compaction too', async () => {
    const cx = fakeConvex({ compactEvery: 4 })
    const make = async (id: string) => {
      const e = createEditor({ clientId: id })
      const c = new CollabClient(e, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
      return { e, c }
    }
    // The fake is one-shot (no reactive subscriptions), so give it a real-time pull loop.
    const a = await make('A')
    await tick(50)
    const id = a.e.createShape({ type: 'geo', x: 1, y: 1 })
    a.e.updateShape({ id, meta: { note: null, other: 'x' } })
    await tick(60)
    for (let i = 0; i < 6; i++) a.e.createShape({ type: 'geo', x: i * 10, y: 5 })
    await tick(100)
    await cx.drain('room')
    const b = await make('B')
    await tick(150)
    expect(a.c.legacyPeers).toBe(0)
    expect(b.c.legacyPeers).toBe(0)
    const meta = (b.e.getShape(id) as unknown as { meta: Record<string, unknown> }).meta
    expect(meta.note).toBeNull()
    expect(meta.other).toBe('x')
    expect(b.e.getCurrentPageShapes()).toHaveLength(7)
    a.c.stop()
    b.c.stop()
  })
})
