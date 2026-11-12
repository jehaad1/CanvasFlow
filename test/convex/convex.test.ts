import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core'
import { CollabClient } from '../../src/collab/CollabClient'
import { canvasflowFunctions, ConvexTransport, type ConvexClientLike } from '../../src/convex'

// ---- A tiny in-memory Convex: enough of ctx.db, validators and a reactive client. ----
type Row = Record<string, any> & { _id: string }
function fakeConvex(options: Record<string, unknown> = { compactEvery: 5 }) {
  const tables = new Map<string, Row[]>()
  let id = 0
  const table = (n: string) => tables.get(n) ?? (tables.set(n, []), tables.get(n)!)
  const db = {
    query(name: string) {
      let rows = [...table(name)]
      let desc = false
      const api = {
        withIndex(_idx: string, f: (q: any) => any) {
          const conds: ((r: Row) => boolean)[] = []
          const q: any = {
            eq: (k: string, v: any) => (conds.push((r) => r[k] === v), q),
            gt: (k: string, v: any) => (conds.push((r) => r[k] > v), q),
            lte: (k: string, v: any) => (conds.push((r) => r[k] <= v), q),
            lt: (k: string, v: any) => (conds.push((r) => r[k] < v), q),
          }
          f(q)
          rows = rows.filter((r) => conds.every((c) => c(r))).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
          return api
        },
        order(o: string) {
          desc = o === 'desc'
          return api
        },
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
      for (const rows of tables.values()) {
        const r = rows.find((x) => x._id === rid)
        if (r) Object.assign(r, p)
      }
    },
    delete: async (rid: string) => {
      for (const [k, rows] of tables) tables.set(k, rows.filter((x) => x._id !== rid))
    },
  }
  const v = new Proxy({}, { get: () => (..._a: any[]) => ({}) }) as any
  const wrap = (def: any) => def
  const fns = canvasflowFunctions({ query: wrap, mutation: wrap, v, ...options })
  const subs = new Set<() => void>()
  const client = (): ConvexClientLike => ({
    query: (fn, args) => fn.handler({ db }, args),
    mutation: async (fn, args) => {
      const r = await fn.handler({ db }, args)
      for (const s of [...subs]) s()
      return r
    },
    onUpdate(fn, args, cb) {
      const run = () => void fn.handler({ db }, args).then(cb)
      subs.add(run)
      run()
      return () => subs.delete(run)
    },
  })
  return { fns, client, tables, db }
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe('Convex adapter', () => {
  it('two editors sync through Convex, compaction keeps late joiners correct', async () => {
    const cx = fakeConvex()
    const a = createEditor({ clientId: 'A' })
    const ca = new CollabClient(a, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
    await tick()
    const ids: string[] = []
    for (let i = 0; i < 12; i++) {
      ids.push(a.createShape({ type: 'geo', x: i * 10, y: 0 }))
      await tick(20)
    }
    // Compaction ran (log trimmed, snapshot written).
    expect(cx.tables.get('cf_snapshot_heads')?.length).toBe(1)
    const b = createEditor({ clientId: 'B' })
    const cb = new CollabClient(b, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
    await tick(80)
    expect(b.getCurrentPageShapes()).toHaveLength(12)
    expect(b.getPages().map((p) => p.id)).toEqual(a.getPages().map((p) => p.id))
    b.updateShape({ id: ids[0]!, x: 999 })
    await tick(80)
    expect(a.getShape(ids[0]!)!.x).toBe(999)
    a.deleteShapes([ids[1]!])
    await tick(80)
    expect(b.getShape(ids[1]!)).toBeUndefined()
    ca.stop()
    cb.stop()
  })

  it('compaction folds a bounded chunk per step and a late joiner still sees everything', async () => {
    // Every 4th push compacts, but a step folds only 3 entries: the log is worked down over several steps.
    const cx = fakeConvex({ compactEvery: 4, compactBatch: 3 })
    const a = createEditor({ clientId: 'A' })
    const ca = new CollabClient(a, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
    await tick()
    for (let i = 0; i < 14; i++) {
      a.createShape({ type: 'geo', x: i * 10, y: 0 })
      await tick(20)
    }
    const snapshot = () => cx.tables.get('cf_snapshot_heads')![0]!
    const log = () => (cx.tables.get('cf_log') ?? []) as Row[]
    // The snapshot moved in steps of 3 at most, so it still trails the head.
    expect(snapshot().upToSeq % 3).toBe(0)
    expect(log().length).toBeGreaterThan(0)
    expect(log().every((e) => e.seq > snapshot().upToSeq)).toBe(true)
    // A client that joins mid-backlog gets the snapshot plus the rest of the log.
    const b = createEditor({ clientId: 'B' })
    const cb = new CollabClient(b, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
    await tick(80)
    expect(b.getCurrentPageShapes()).toHaveLength(14)
    // Drain with the public mutation, one bounded step at a time.
    let steps = 0
    for (;;) {
      const before = log().length
      const r = await (cx.fns.compact as any).handler({ db: cx.db }, { room: 'room' })
      steps++
      expect(before - log().length).toBeLessThanOrEqual(3)
      if (r.done) break
      expect(steps).toBeLessThan(20)
    }
    expect(log()).toHaveLength(0)
    const c = createEditor({ clientId: 'C' })
    const cc = new CollabClient(c, new ConvexTransport(cx.client(), cx.fns, 'room'), { room: 'room' }).start()
    await tick(80)
    expect(c.getCurrentPageShapes()).toHaveLength(14)
    // A client with a cursor behind the snapshot is told to reload, not left with a gap.
    const pulled = await (cx.fns.pull as any).handler({ db: cx.db }, { room: 'room', after: 1 })
    expect(pulled.reload).toBe(true)
    ca.stop()
    cb.stop()
    cc.stop()
  })
})
