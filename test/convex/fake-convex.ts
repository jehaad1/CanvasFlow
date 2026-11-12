import { SyncDoc, type SyncDocState } from '../../src/core'
import { canvasflowFunctions, type ConvexClientLike } from '../../src/convex'

/**
 * A small in-memory Convex: tables with real indexes (point reads stay cheap on a 30 MB board), a transaction per function call
 * with rollback, and Convex-like limits per call (bytes and documents read, documents written) that throw when crossed.
 */
export type Row = Record<string, any> & { _id: string }

const INDEXES: Record<string, string[]> = {
  by_room_seq: ['room', 'seq'],
  by_room_id: ['room', 'recordId', 'part'],
  by_room_gen_seq: ['room', 'generation', 'seq'],
  by_room: ['room'],
  by_room_updated: ['room', 'updatedAt'],
  by_room_client: ['room', 'clientId'],
}

export interface Caps {
  /** Bytes one function call may read (Convex: 16 MiB; the tests use a far smaller one to prove the reads are bounded). */
  readBytes: number
  /** Documents one call may read. */
  readDocs: number
  /** Documents one mutation may write (inserts, patches, deletes). */
  writeDocs: number
  /** Bytes one mutation may write. */
  writeBytes: number
}

export const DEFAULT_CAPS: Caps = { readBytes: 2 * 1024 * 1024, readDocs: 16_384, writeDocs: 8_192, writeBytes: 4 * 1024 * 1024 }

/** What one query run read (an index prefix, or a whole table) and what one mutation wrote: the fake's model of Convex's reactivity. */
interface ReadSet {
  table: string
  fields: string[]
  prefix: string
}
interface Write {
  table: string
  rows: Row[]
}

const MUTATIONS = new Set(['push', 'compact', 'compactStep', 'setPresence', 'leave'])
const size = (row: unknown) => Buffer.byteLength(JSON.stringify(row))

export function fakeConvex(options: Record<string, unknown> = {}, authorize?: (ctx: unknown, room: string, access: string) => void, caps: Partial<Caps> = {}) {
  const cap = { ...DEFAULT_CAPS, ...caps }
  const tables = new Map<string, Map<string, Row>>()
  const versions = new Map<string, number>()
  const indexCache = new Map<string, { version: number; groups: Map<string, Row[]> }>()
  const stats = { insertedBytes: 0, maxRead: 0, maxReadDocs: 0, maxWriteDocs: 0, maxWriteBytes: 0, calls: 0 }
  const scheduled: unknown[][] = []
  let id = 0
  const table = (n: string) => tables.get(n) ?? (tables.set(n, new Map()), tables.get(n)!)
  const bump = (n: string) => versions.set(n, (versions.get(n) ?? 0) + 1)
  const owner = (rid: string) => rid.slice(0, rid.lastIndexOf(':'))

  const groupsOf = (name: string, idx: string, m: number) => {
    const key = `${name}|${idx}|${m}`
    const version = versions.get(name) ?? 0
    const hit = indexCache.get(key)
    if (hit && hit.version === version) return hit.groups
    const fields = INDEXES[idx]!
    const groups = new Map<string, Row[]>()
    for (const r of table(name).values()) {
      const k = JSON.stringify(fields.slice(0, m).map((f) => r[f]))
      const g = groups.get(k)
      if (g) g.push(r)
      else groups.set(k, [r])
    }
    const rest = fields.slice(m)
    for (const g of groups.values())
      g.sort((a, b) => {
        for (const f of rest) if (a[f] !== b[f]) return a[f] < b[f] ? -1 : 1
        return 0
      })
    indexCache.set(key, { version, groups })
    return groups
  }

  /** The database one function call sees. */
  const makeDb = (meter: { read: number; docs: number; wdocs: number; wbytes: number }, undo: (() => void)[], reads: ReadSet[], writes: Write[]) => {
    const countRead = (row: Row) => {
      meter.read += size(row)
      meter.docs++
      if (meter.read > cap.readBytes) throw new Error(`fake convex: read limit exceeded (${meter.read} > ${cap.readBytes} bytes)`)
      if (meter.docs > cap.readDocs) throw new Error(`fake convex: too many documents read (${meter.docs})`)
    }
    const countWrite = (bytes: number) => {
      meter.wdocs++
      meter.wbytes += bytes
      if (meter.wdocs > cap.writeDocs) throw new Error(`fake convex: too many documents written (${meter.wdocs})`)
      if (meter.wbytes > cap.writeBytes) throw new Error(`fake convex: write limit exceeded (${meter.wbytes} > ${cap.writeBytes} bytes)`)
    }
    return {
      query(name: string) {
        let rows: Row[] = [...table(name).values()]
        reads.push({ table: name, fields: [], prefix: '[]' })
        let desc = false
        const api = {
          withIndex(idx: string, f: (q: any) => any) {
            const conds: { op: string; field: string; value: any }[] = []
            const q: any = {}
            for (const op of ['eq', 'gt', 'gte', 'lt', 'lte']) q[op] = (field: string, value: any) => (conds.push({ op, field, value }), q)
            f(q)
            const fields = INDEXES[idx]
            if (!fields) throw new Error(`fake convex: unknown index ${idx}`)
            let m = 0
            while (m < conds.length && conds[m]!.op === 'eq' && conds[m]!.field === fields[m]) m++
            const prefix = JSON.stringify(fields.slice(0, m).map((_, i) => conds[i]!.value))
            rows = groupsOf(name, idx, m).get(prefix) ?? []
            reads[reads.length - 1] = { table: name, fields: fields.slice(0, m), prefix }
            const rest = conds.slice(m)
            if (rest.length) {
              const ops: Record<string, (a: any, b: any) => boolean> = { eq: (a, b) => a === b, gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b }
              rows = rows.filter((r) => rest.every((c) => ops[c.op]!(r[c.field], c.value)))
            }
            return api
          },
          order: (o: string) => ((desc = o === 'desc'), api),
          first: async () => {
            const r = (desc ? rows[rows.length - 1] : rows[0]) ?? null
            if (r) countRead(r)
            return r
          },
          collect: async () => {
            const out = desc ? rows.slice().reverse() : rows
            for (const r of out) countRead(r)
            return out
          },
          take: async (n: number) => {
            const out = (desc ? rows.slice().reverse() : rows).slice(0, n)
            for (const r of out) countRead(r)
            return out
          },
          async *[Symbol.asyncIterator]() {
            // Lazy, like Convex: a row is read (and counted) only when the loop asks for it.
            const out = desc ? rows.slice().reverse() : rows
            for (const r of out) {
              countRead(r)
              yield r
            }
          },
        }
        return api
      },
      insert: async (name: string, doc: any) => {
        for (const [k, v] of Object.entries(doc)) if (v === undefined) throw new Error(`fake convex: undefined is not a Convex value (${name}.${k})`)
        const row = { ...doc, _id: `${name}:${++id}` }
        const bytes = size(doc)
        countWrite(bytes)
        writes.push({ table: name, rows: [row] })
        stats.insertedBytes += bytes
        table(name).set(row._id, row)
        bump(name)
        undo.push(() => {
          table(name).delete(row._id)
          bump(name)
        })
        return row._id
      },
      patch: async (rid: string, p: any) => {
        const name = owner(rid)
        const row = table(name).get(rid)
        if (!row) throw new Error(`fake convex: no document ${rid}`)
        const before = { ...row }
        countWrite(size(p))
        writes.push({ table: name, rows: [before, { ...row, ...p }] })
        for (const [k, v] of Object.entries(p)) if (v === undefined) delete row[k]
        Object.assign(row, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)))
        bump(name)
        undo.push(() => {
          for (const k of Object.keys(row)) delete row[k]
          Object.assign(row, before)
          bump(name)
        })
      },
      delete: async (rid: string) => {
        const name = owner(rid)
        const row = table(name).get(rid)
        if (!row) return
        countWrite(0)
        writes.push({ table: name, rows: [row] })
        table(name).delete(rid)
        bump(name)
        undo.push(() => {
          table(name).set(rid, row)
          bump(name)
        })
      },
    }
  }

  /** One function call as one transaction with its own limits. Queries keep what they read; a committed mutation wakes the subscriptions that read it. */
  const runTraced = async (fn: { handler: (ctx: any, args: any) => Promise<any> }, args: any, extra: Record<string, unknown> = {}) => {
    const meter = { read: 0, docs: 0, wdocs: 0, wbytes: 0 }
    const undo: (() => void)[] = []
    const reads: ReadSet[] = []
    const writes: Write[] = []
    const ctx = { db: makeDb(meter, undo, reads, writes), scheduler: { runAfter: async (...a: unknown[]) => void scheduled.push(a) }, ...extra }
    stats.calls++
    try {
      const value = await fn.handler(ctx, args)
      wake(writes)
      return { value, reads }
    } catch (e) {
      for (const u of undo.reverse()) u()
      throw e
    } finally {
      stats.maxRead = Math.max(stats.maxRead, meter.read)
      stats.maxReadDocs = Math.max(stats.maxReadDocs, meter.docs)
      stats.maxWriteDocs = Math.max(stats.maxWriteDocs, meter.wdocs)
      stats.maxWriteBytes = Math.max(stats.maxWriteBytes, meter.wbytes)
    }
  }
  const run = async (fn: { handler: (ctx: any, args: any) => Promise<any> }, args: any, extra: Record<string, unknown> = {}) => (await runTraced(fn, args, extra)).value

  /**
   * Live queries, like Convex's: a subscription re-runs after a mutation wrote a row inside something it read (an index prefix is as
   * fine as the fake gets: a range read inside it counts as the whole prefix, so this over-wakes, never under-wakes). Re-runs are
   * batched until `flush()`, the way a deployment batches the changes of one moment into one update per subscriber.
   */
  interface Sub {
    fn: { handler: (ctx: any, args: any) => Promise<any> }
    args: any
    cb: (v: any) => void
    reads: ReadSet[]
    dirty: boolean
    closed: boolean
  }
  const subs = new Set<Sub>()
  const delivered = { updates: 0, rows: 0, initial: 0 }
  const keyOf = (r: Row, fields: string[]) => JSON.stringify(fields.map((f) => r[f]))
  function wake(writes: Write[]) {
    if (!subs.size) return
    for (const sub of subs)
      if (!sub.dirty && sub.reads.some((rd) => writes.some((w) => w.table === rd.table && w.rows.some((r) => keyOf(r, rd.fields) === rd.prefix)))) sub.dirty = true
  }
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)
  const flush = async () => {
    for (const sub of [...subs]) {
      if (!sub.dirty || sub.closed) continue
      sub.dirty = false
      const r = await runTraced(sub.fn, sub.args)
      sub.reads = r.reads
      delivered.updates++
      delivered.rows += count(r.value)
      sub.cb(r.value)
    }
  }
  /** A client whose subscriptions stay live: `flush()` delivers what the mutations since the last flush changed. */
  const reactiveClient = (): ConvexClientLike => ({
    query: (fn, args) => run(fn, args),
    mutation: (fn, args) => run(fn, args),
    onUpdate(fn, args, cb) {
      const sub: Sub = { fn, args, cb, reads: [], dirty: false, closed: false }
      subs.add(sub)
      void runTraced(fn, args).then((r) => {
        if (sub.closed) return
        sub.reads = r.reads
        delivered.initial += count(r.value)
        cb(r.value)
      })
      return () => {
        sub.closed = true
        subs.delete(sub)
      }
    },
  })

  const v = new Proxy({}, { get: () => (..._a: any[]) => ({}) }) as any
  const wrap = (def: any) => def
  const fns = canvasflowFunctions({ query: wrap, mutation: wrap, v, authorize: authorize as never, compactEvery: 1_000_000, ...options }) as any
  const rows = (name: string) => [...(tables.get(name)?.values() ?? [])] as Row[]
  const client = (): ConvexClientLike => ({
    query: (fn, args) => run(fn, args),
    mutation: (fn, args) => run(fn, args),
    onUpdate(fn, args, cb) {
      void run(fn, args).then(cb)
      return () => {}
    },
  })
  const call = (name: keyof typeof fns, args: any) => run(fns[name], args)
  void MUTATIONS

  return {
    fns,
    tables,
    stats,
    scheduled,
    rows,
    client,
    reactiveClient,
    flush,
    delivered,
    call,
    run,
    cap,
    /** Put rows straight into a table (fixtures for older formats). */
    seed: (name: string, docs: Record<string, any>[]) => {
      for (const d of docs) {
        const row = { ...d, _id: `${name}:${++id}` }
        table(name).set(row._id, row)
      }
      bump(name)
    },
    push: (payload: string, kind: 'ops' | 'state' = 'state', room = 'r') => call('push', { room, clientId: 'c', kind, payload }) as Promise<number>,
    load: (room = 'r') => call('load', { room }),
    step: (room = 'r') => call('compact', { room }) as Promise<{ done: boolean; upToSeq: number }>,
    drain: async (room = 'r', max = 2000) => {
      let n = 0
      for (;;) {
        n++
        const r = await call('compact', { room })
        if (r.done) return n
        if (n > max) throw new Error('compaction never finished')
      }
    },
    /** The board as a client gets it: the first page from `load`, then `loadRecords` pages. */
    loadAll: async (room = 'r') => {
      const first = await call('load', { room })
      if (first.format !== 2) {
        // A room not converted yet: the state inline, or (a chunked snapshot over `loadInlineBytes`) `state` null and the pieces behind `loadChunk`.
        if (first.state !== null) return { state: JSON.parse(first.state) as SyncDocState, seq: first.seq as number, pages: 1, epoch: undefined as number | undefined }
        const parts: string[] = []
        for (let i = 0; i < first.chunks.count; i++) {
          const part = await call('loadChunk', { room, generation: first.chunks.generation, seq: i })
          if (part === null) throw new Error('generation moved while paging')
          parts.push(part)
        }
        return { state: JSON.parse(parts.join('')) as SyncDocState, seq: first.seq as number, pages: first.chunks.count, epoch: undefined as number | undefined }
      }
      const state = JSON.parse(first.state) as SyncDocState
      let cursor = first.cursor as string | null
      let pages = 1
      while (cursor !== null) {
        const p = await call('loadRecords', { room, cursor, epoch: first.epoch })
        if (!p) throw new Error('epoch moved while paging')
        Object.assign(state.records, (JSON.parse(p.state) as SyncDocState).records)
        cursor = p.cursor
        pages++
      }
      return { state, seq: first.seq as number, pages, epoch: first.epoch as number }
    },
  }
}

export type FakeConvex = ReturnType<typeof fakeConvex>

/** A state of `count` records, each carrying `size` characters of text (distinct per record so nothing dedupes). */
export function stateOf(prefix: string, count: number, size: number, text = (i: number) => `${prefix}${i}:`.padEnd(size, 'abcdefghij')): SyncDocState {
  const records: SyncDocState['records'] = {}
  for (let i = 0; i < count; i++) {
    const stamp = { c: i + 1, id: prefix }
    records[`shape:${prefix}${i}`] = {
      values: { id: `shape:${prefix}${i}`, typeName: 'shape', 'props.text': text(i) },
      stamps: { id: stamp, typeName: stamp, 'props.text': stamp },
      create: stamp,
    }
  }
  return { records, clock: count }
}

/** What a client holding every one of `states` would have. */
export function merged(...states: SyncDocState[]): SyncDocState {
  const doc = new SyncDoc('expected')
  for (const s of states) doc.mergeState(JSON.parse(JSON.stringify(s)))
  return doc.getState()
}

/** A plain replay of pushes, in order, the way any client would apply them. */
export function replay(pushes: { kind: 'ops' | 'state'; payload: string }[], from: SyncDocState[] = []): SyncDocState {
  const doc = new SyncDoc('expected')
  for (const s of from) doc.mergeState(JSON.parse(JSON.stringify(s)))
  for (const p of pushes) {
    if (p.kind === 'state') doc.mergeState(JSON.parse(p.payload))
    else doc.applyRemote(JSON.parse(p.payload))
  }
  return doc.getState()
}

export const MIB = 1024 * 1024
