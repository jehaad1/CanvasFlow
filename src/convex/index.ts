/**
 * CanvasFlow ⇄ Convex: realtime sync, persistence and presence on your own Convex deployment.
 *
 * Zero dependencies: you pass Convex's builders (`defineTable`, `v`, `query`, `mutation`) and client,
 * so this works with any Convex version and never bundles Convex twice.
 *
 * ```ts
 * // convex/schema.ts
 * import { defineSchema, defineTable } from 'convex/server'
 * import { v } from 'convex/values'
 * import { canvasflowTables } from 'canvasflow/convex'
 * export default defineSchema({ ...canvasflowTables({ defineTable, v }), ...yourTables })
 *
 * // convex/canvasflow.ts
 * import { query, mutation, internalMutation } from './_generated/server'
 * import { v } from 'convex/values'
 * import { canvasflowFunctions } from 'canvasflow/convex'
 * export const { load, loadRecords, loadChunk, pull, push, presence, setPresence, leave, compact, compactStep } = canvasflowFunctions({ query, mutation, v,
 *   authorize: async (ctx, room, access) => { ... throw to deny ... },
 *   compactRef: internal.canvasflow.compactStep, internalMutation }) // lets a big board's compaction continue by itself
 *
 * // client
 * const transport = new ConvexTransport(convexClient, api.canvasflow, room)
 * new CollabClient(editor, transport, { room }).start()
 * ```
 *
 * The compacted board lives in one document per record (`cf_records`, a record whose fields do not fit one document spans a few,
 * each at most `snapshotChunkBytes`), behind one small head document per room (`cf_snapshot_heads`) that holds the sequence the
 * records cover (`upToSeq`), a `format: 2` marker and an `epoch` that every compaction step bumps. A compaction step folds the
 * next bounded batch of log entries into the records those entries touch (point reads by index, merged with the very same
 * `SyncDoc` rules as a client), writes them back, advances `upToSeq` and deletes the folded entries in one mutation. What a step
 * reads depends on what it touches, never on how big the board is. `load` and `loadRecords` return the board a bounded page at a
 * time; the client pulls the log after `upToSeq`, and starts over if the epoch moved while it paged.
 *
 * Rooms stored by earlier versions (chunks in `cf_snapshot_chunks`, or one `cf_snapshots` document) keep loading as before and
 * convert to records over a few bounded compaction steps; pushes keep working meanwhile. Keep the `cf_snapshots` and
 * `cf_snapshot_chunks` tables in your schema until every room has converted (their rows are deleted as it does).
 * Deploy the new client and the new functions together.
 */
import type { SyncDocState, SyncOp } from '../core/index'
import { SyncDoc } from '../core/index'
import type { Message, Presence, Transport, TransportStatus } from '../collab/protocol'
import { PROTOCOL_VERSION } from '../collab/protocol'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any

export const CANVASFLOW_TABLES = {
  log: 'cf_log',
  /** The single-document snapshot of the oldest versions: still read, and removed when a room converts to records. */
  snapshots: 'cf_snapshots',
  /** One head per room: the sequence the records cover, the format marker and the epoch. */
  heads: 'cf_snapshot_heads',
  /** The chunked snapshot of the previous version: still read, and removed when a room converts to records. */
  chunks: 'cf_snapshot_chunks',
  /** The compacted board: one document per record (a few when a record is big). */
  records: 'cf_records',
  presence: 'cf_presence',
} as const

/** Tables for the sync log, compacted records and presence. Spread into your schema. */
export function canvasflowTables({ defineTable, v }: { defineTable: Any; v: Any }) {
  const stamp = v.object({ c: v.number(), id: v.string() })
  return {
    [CANVASFLOW_TABLES.log]: defineTable({
      room: v.string(),
      seq: v.number(),
      clientId: v.string(),
      kind: v.union(v.literal('ops'), v.literal('state')),
      payload: v.string(),
    }).index('by_room_seq', ['room', 'seq']),
    [CANVASFLOW_TABLES.snapshots]: defineTable({
      room: v.string(),
      upToSeq: v.number(),
      state: v.string(),
    }).index('by_room', ['room']),
    [CANVASFLOW_TABLES.heads]: defineTable({
      room: v.string(),
      // Format 2 uses `upToSeq`, `clock`, `epoch` and the optional fields below; `generation`, `chunks` and `bytes` are 0 there.
      // Before format 2: `generation` > 0 names the live chunk generation, 0 means a legacy `cf_snapshots` document or none.
      generation: v.number(),
      upToSeq: v.number(),
      chunks: v.number(),
      bytes: v.number(),
      format: v.optional(v.number()),
      epoch: v.optional(v.number()),
      clock: v.optional(v.number()),
      // A log entry folded only in part (one that touches more than a step may read): the entry and how many of its units are in.
      partial: v.optional(v.object({ seq: v.number(), done: v.number() })),
      // Rows of an older format are still to be deleted.
      cleanup: v.optional(v.boolean()),
      // A conversion in progress: where the next step resumes (chunk and character offset, or record index for a legacy document).
      migrate: v.optional(v.object({ next: v.number(), off: v.number(), header: v.boolean() })),
      // Written by earlier versions; never set now.
      building: v.optional(
        v.object({ generation: v.number(), upToSeq: v.number(), chunks: v.number(), bytes: v.number(), check: v.string(), written: v.number() }),
      ),
    }).index('by_room', ['room']),
    [CANVASFLOW_TABLES.chunks]: defineTable({
      room: v.string(),
      generation: v.number(),
      seq: v.number(),
      bytes: v.number(),
      data: v.string(),
    }).index('by_room_gen_seq', ['room', 'generation', 'seq']),
    [CANVASFLOW_TABLES.records]: defineTable({
      room: v.string(),
      recordId: v.string(),
      part: v.number(),
      // Part 0 carries the stamps of creation and deletion; `data` is the JSON of `{ values, stamps }` for this part's fields.
      create: v.optional(stamp),
      deleted: v.optional(stamp),
      data: v.string(),
      bytes: v.number(),
    }).index('by_room_id', ['room', 'recordId', 'part']),
    [CANVASFLOW_TABLES.presence]: defineTable({
      room: v.string(),
      clientId: v.string(),
      presence: v.string(),
      updatedAt: v.number(),
    })
      // Newest first is what the presence query reads (a bounded prefix) and oldest first is what the sweep reads.
      .index('by_room_updated', ['room', 'updatedAt'])
      .index('by_room_client', ['room', 'clientId']),
  }
}

/** The most presence JSON (bytes) the server accepts per update. */
export const PRESENCE_MAX_BYTES = 64_000

/**
 * A presence row more than this (ms) older than the room's newest row is a client that left without saying so. The `presence`
 * query does not return it, and `ConvexTransport` drops it too. Rows carry the server's clock, never a device's.
 */
export const PRESENCE_STALE_MS = 30_000

/**
 * Most bytes of client ids one call reads from presence rows. A row's presence is capped when it is written, its id is not: a few rows
 * that are nearly all id would otherwise push the query, and every newcomer's sweep, past what Convex lets one call read.
 */
const PRESENCE_ID_BYTES = 1_000_000

/** What a stored row weighs besides its `data`: its record id, and about what Convex adds to a document. Rows can be all id and no data. */
const rowBytes = (r: Any): number => (r.bytes as number) + byteLength(r.recordId as string) + 256
/** What a log entry weighs. */
const entryBytes = (e: Any): number => byteLength(e.payload as string) + byteLength(e.clientId as string)

/** Most stale rows one joining client sweeps: the sweep reads this many rows, never the whole room. */
const PRESENCE_SWEEP_BATCH = 32

export type RoomAccess = 'read' | 'write'

export interface CanvasFlowFunctionOptions<Q = Any, M = Any> {
  query: Q
  mutation: M
  v: Any
  /** Throw to deny. Called for every read and write with the Convex ctx (use ctx.auth). */
  authorize?: (ctx: Any, room: string, access: RoomAccess) => Promise<void> | void
  /**
   * Binds client ids to the authenticated caller. Return the one id this caller must use (say a hash of `ctx.auth`'s subject, the
   * same id the app hands to `createEditor({ clientId })`): `push`, `setPresence` and `leave` refuse any other id, so a client
   * cannot overwrite or delete another's presence row, or push under its id (which that client's transport skips as its own).
   * Throw to refuse the caller. A result that is not a non-empty string is refused too: an unbound caller could otherwise take
   * a bound one's id. Without this option any `clientId` is accepted, as before. Reads are not bound (any caller may read the room
   * `authorize` lets it read), and the edits inside a payload carry their own stamps, which are not checked.
   */
  identify?: (ctx: Any, room: string) => Promise<string> | string
  /** Compact the log into the records every N entries (default 400). */
  compactEvery?: number
  /**
   * One compaction step folds at most this many log entries into the records (default 200) ...
   */
  compactBatch?: number
  /**
   * ... and stops once it has read this many bytes (default 4 MB): the log entries plus the records they touch. At least one
   * entry unit is always folded, and an entry that touches more than that is folded over several steps. Convex caps what one
   * function may read (16 MiB), so a long or heavy log is compacted over several steps, never in one mutation. The same size
   * bounds what `pull` answers with.
   */
  compactBytes?: number
  /**
   * Convex's `internalMutation`. With it, `compactStep` is an internal mutation that skips `authorize`: a scheduled
   * continuation runs without the user's identity, so an `authorize` built on `ctx.auth` would refuse it. Without it,
   * `compactStep` is a public mutation that authorizes like `compact`.
   */
  internalMutation?: M
  /**
   * A reference to this file's `compactStep` mutation (`internal.canvasflow.compactStep`; pass `internalMutation` too). `compact`
   * (`api.canvasflow.compact`) also works when `authorize` does not need the caller's identity.
   * When a step leaves work behind it schedules the next one right away (`ctx.scheduler`).
   * Without it, the backlog is also worked down by the next push that crosses a `compactEvery` boundary, and by calling `compact` yourself.
   */
  compactRef?: Any
  /** Largest piece of one record stored in one document (UTF-8 bytes, default 900 KB; Convex documents cap at 1 MiB). A record that fits spans one document. */
  snapshotChunkBytes?: number
  /**
   * A page of `load` / `loadRecords` stops at the first record boundary after this many bytes (default 4 MB), so no answer
   * meets Convex's per-function read and return limits however big the board is.
   */
  loadInlineBytes?: number
  /**
   * The most a single record may take (UTF-8 bytes, default 3 MB). A record is read and rewritten whole by every step that
   * touches it, so one past this size cannot be compacted safely: later edits to it are dropped (it keeps its last good
   * state) instead of wedging the room. Records migrated from an older snapshot are never cut.
   */
  maxRecordBytes?: number
  /** @deprecated Ignored. A step no longer reads the whole snapshot, so boards of any size compact. */
  maxCompactBytes?: number
  /** @deprecated Ignored. A step's reads are bounded by `compactBytes`. */
  snapshotStepBytes?: number
  /**
   * Presence rows older than four times this (ms, default 30s) are swept when a new client joins a room. Readers do not filter by it:
   * `ConvexTransport` drops rows more than 30 s older than the room's newest row, because a query cannot read the clock.
   */
  presenceTtl?: number
  /**
   * Most presence rows the `presence` query returns (default 50): the most recently updated ones, newest first, and never rows more
   * than 30 s older than the newest. A room of N active clients would otherwise send every subscriber N rows after every round of
   * cursor moves, N squared in all; with a limit it is at most N times this. The row of the subscriber itself counts, so a
   * subscriber sees up to `presenceLimit - 1` peers. Clients past the limit are shown again as soon as they move (they become the
   * most recent) and disappear from the others' view when the limit pushes them out. `Infinity` returns every row, as before.
   */
  presenceLimit?: number
  /**
   * Shortest time (ms, default 100) between two accepted `setPresence` calls of one client in one room. A call that comes sooner
   * writes nothing, so it wakes no subscriber, and answers `{ throttled: true, retryAfter }` (ms); `ConvexTransport` then sends
   * its latest presence again after that time, so the final position is never lost. It bounds what a buggy or hostile client can
   * cost the room: at most one invalidation per interval. Keep it at or below the transport's `presenceInterval` (default
   * 150 ms). `0` accepts every call, as before.
   */
  presenceMinInterval?: number
  /** Max payload per push (bytes, default 900 KB; Convex documents cap at 1 MB). */
  maxPayload?: number
}

/** Most records one step writes: Convex caps the documents a mutation writes at 8192, and log deletes count too. */
const MAX_UNITS = 1000

const getHead = (ctx: Any, room: string): Promise<Any> =>
  ctx.db
    .query(CANVASFLOW_TABLES.heads)
    .withIndex('by_room', (q: Any) => q.eq('room', room))
    .first()

/** The room stores its board as records (format 2). */
const isRecords = (head: Any): boolean => !!head && head.format === 2

/** The previous version's chunked snapshot is live once its head names a generation; before that the room may still hold a legacy document. */
const chunked = (head: Any): boolean => !!head && head.format !== 2 && (head.generation as number) > 0

const getLegacy = (ctx: Any, room: string): Promise<Any> =>
  ctx.db
    .query(CANVASFLOW_TABLES.snapshots)
    .withIndex('by_room', (q: Any) => q.eq('room', room))
    .first()

/** The live snapshot of a room that is not in format 2: its state string (null when there is none) and the sequence it covers. */
async function readSnapshot(ctx: Any, room: string, head: Any): Promise<{ state: string | null; upToSeq: number }> {
  if (chunked(head)) {
    const parts: string[] = []
    for await (const c of ctx.db
      .query(CANVASFLOW_TABLES.chunks)
      .withIndex('by_room_gen_seq', (q: Any) => q.eq('room', room).eq('generation', head.generation))) parts.push(c.data as string)
    if (parts.length !== head.chunks) throw new Error('CanvasFlow: snapshot chunks are missing')
    return { state: parts.join(''), upToSeq: head.upToSeq as number }
  }
  const legacy = await getLegacy(ctx, room)
  return legacy ? { state: legacy.state as string, upToSeq: legacy.upToSeq as number } : { state: null, upToSeq: 0 }
}

/** Sequence the live snapshot covers, without reading it. */
async function snapshotSeq(ctx: Any, room: string, head: Any): Promise<number> {
  if (isRecords(head) || chunked(head)) return head.upToSeq as number
  return ((await getLegacy(ctx, room))?.upToSeq as number) ?? 0
}

async function lastSeq(ctx: Any, room: string): Promise<number> {
  const last = await ctx.db
    .query(CANVASFLOW_TABLES.log)
    .withIndex('by_room_seq', (q: Any) => q.eq('room', room))
    .order('desc')
    .first()
  if (last) return last.seq as number
  return snapshotSeq(ctx, room, await getHead(ctx, room))
}

/**
 * A room not in format 2 yet: snapshot + log in one state (server-side, uses the same CRDT as clients). It folds at most
 * `maxBytes` of log (at least one entry): the returned `seq` is the last entry folded, and the client pulls the rest from there.
 */
async function materialize(ctx: Any, room: string, head: Any, maxBytes: number): Promise<{ state: SyncDocState; seq: number }> {
  const doc = new SyncDoc(`convex:${room}`)
  const snap = await readSnapshot(ctx, room, head)
  if (snap.state) doc.applyState(JSON.parse(snap.state) as SyncDocState)
  let seq = snap.upToSeq
  let bytes = 0
  let taken = 0
  for await (const e of ctx.db
    .query(CANVASFLOW_TABLES.log)
    .withIndex('by_room_seq', (q: Any) => q.eq('room', room).gt('seq', snap.upToSeq))) {
    const size = entryBytes(e)
    if (taken > 0 && bytes + size > maxBytes) break
    taken++
    bytes += size
    // An entry that cannot be applied (written by something else, or by an older version) is passed over: it must
    // not make the whole room unloadable and uncompactable.
    try {
      if (e.kind === 'state') doc.applyState(JSON.parse(e.payload) as SyncDocState)
      else doc.applyOps(JSON.parse(e.payload) as SyncOp[])
    } catch {
      // skipped
    }
    seq = e.seq
  }
  return { state: doc.getState(), seq }
}

type Rec = SyncDocState['records'][string]

/** One record from its rows (in part order). */
function joinRows(rows: Any[]): Rec {
  const rec: Rec = { values: {}, stamps: {} }
  for (const r of rows) {
    const d = JSON.parse(r.data as string) as Pick<Rec, 'values' | 'stamps'>
    Object.assign(rec.values, d.values)
    Object.assign(rec.stamps, d.stamps)
    if (r.create) rec.create = r.create
    if (r.deleted) rec.deleted = r.deleted
  }
  return rec
}

/** A record as documents: its fields in groups of at most `max` bytes; the first carries the creation and deletion stamps. */
function toParts(rec: Rec, max: number): { create?: Rec['create']; deleted?: Rec['deleted']; data: string; bytes: number }[] {
  const out: { create?: Rec['create']; deleted?: Rec['deleted']; data: string; bytes: number }[] = []
  const whole = JSON.stringify({ values: rec.values, stamps: rec.stamps })
  const size = byteLength(whole)
  if (size <= max) out.push({ data: whole, bytes: size })
  else {
    let values: Rec['values'] = {}
    let stamps: Rec['stamps'] = {}
    let n = 0
    const flush = () => {
      const data = JSON.stringify({ values, stamps })
      out.push({ data, bytes: byteLength(data) })
      values = {}
      stamps = {}
      n = 0
    }
    for (const k of Object.keys(rec.values)) {
      const w = byteLength(JSON.stringify([k, rec.values[k], rec.stamps[k]])) + 2
      if (n && n + w > max - 200) flush()
      values[k] = rec.values[k]
      if (rec.stamps[k]) stamps[k] = rec.stamps[k]!
      n += w
    }
    flush()
  }
  // Exactly the fields the schema has: a stamp from an older snapshot may carry more, and Convex would refuse the document.
  if (rec.create) out[0]!.create = { c: rec.create.c, id: rec.create.id }
  if (rec.deleted) out[0]!.deleted = { c: rec.deleted.c, id: rec.deleted.id }
  return out
}

const HEADER = '{"records":{'

/** End (exclusive) of the JSON string that starts at `i`, or -1 when `s` ends first. */
function stringEnd(s: string, i: number): number {
  for (let j = i + 1; j < s.length; j++) {
    const c = s.charCodeAt(j)
    if (c === 92) j++
    else if (c === 34) return j + 1
  }
  return -1
}

/** End (exclusive) of the object or array that starts at `i`, or -1 when `s` ends first. */
function valueEnd(s: string, i: number): number {
  let depth = 0
  for (let j = i; j < s.length; j++) {
    const c = s.charCodeAt(j)
    if (c === 34) {
      j = stringEnd(s, j) - 1
      if (j < 0) return -1
    } else if (c === 123 || c === 91) depth++
    else if ((c === 125 || c === 93) && --depth === 0) return j + 1
  }
  return -1
}

/**
 * Cut the complete `"id":{record}` entries (at most `max`) out of a serialized state `{"records":{...},"clock":n}` that may end
 * in the middle of an entry: how a chunked snapshot is converted without ever holding all of it. `pos` is the offset to scan
 * from; the result carries the offset after the last entry taken, and whether the end of `records` was reached.
 */
function scanRecords(s: string, pos: number, header: boolean, max: number): { pos: number; header: boolean; items: [string, string][]; ended: boolean } {
  const items: [string, string][] = []
  if (!header) {
    if (s.length - pos < HEADER.length) return { pos, header, items, ended: false }
    if (!s.startsWith(HEADER, pos)) throw new Error('CanvasFlow: unrecognized snapshot')
    pos += HEADER.length
    header = true
  }
  while (items.length < max && pos < s.length) {
    if (s[pos] === '}') return { pos: pos + 1, header, items, ended: true }
    const idEnd = stringEnd(s, pos)
    if (idEnd < 0 || idEnd + 1 >= s.length) break
    if (s[idEnd] !== ':' || s[idEnd + 1] !== '{') throw new Error('CanvasFlow: unrecognized snapshot')
    const end = valueEnd(s, idEnd + 1)
    if (end < 0 || end >= s.length) break
    items.push([JSON.parse(s.slice(pos, idEnd)) as string, s.slice(idEnd + 1, end)])
    pos = s[end] === ',' ? end + 1 : end
  }
  return { pos, header, items, ended: false }
}

/**
 * A number that is equal for two records with the same stamps and values (53-bit hash; a collision is a record wrongly left out of
 * one push, which the next one repairs). Equal stamps alone would not do: a replica seeded with the same stamp holds a value of its own.
 */
function fingerprint(r: Rec): number {
  const text = JSON.stringify([r.create, r.deleted, r.stamps, r.values])
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** UTF-8 size of a string: Convex caps documents in bytes, and `.length` counts UTF-16 units. */
function byteLength(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/** Is `payload` JSON of the right shape for its kind? One malformed entry must not stall every client that pulls it. */
function validPayload(kind: string, payload: string): boolean {
  try {
    const value = JSON.parse(payload) as unknown
    if (kind === 'ops') return Array.isArray(value)
    return !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { records?: unknown }).records === 'object' && (value as { records?: unknown }).records !== null
  } catch {
    return false
  }
}

/** What one push carries at most from the client (UTF-8 bytes): under the server's default `maxPayload` (900 KB), with room for the envelope. */
const PUSH_BYTES = 400_000

/** `ops` as batches that each serialize within `max` bytes; an op bigger than that is split by fields, and stays whole only if one field alone is bigger. */
function splitOps(ops: SyncOp[], max: number): SyncOp[][] {
  if (byteLength(JSON.stringify(ops)) <= max) return [ops]
  const out: SyncOp[][] = []
  let cur: SyncOp[] = []
  let size = 2
  for (const op of ops.flatMap((o) => splitOp(o, max))) {
    const n = byteLength(JSON.stringify(op)) + 1
    if (cur.length && size + n > max) {
      out.push(cur)
      cur = []
      size = 2
    }
    cur.push(op)
    size += n
  }
  if (cur.length) out.push(cur)
  return out
}

/** One op as several that together change exactly the same fields (a `put` becomes a `put` plus `patch`es with the same stamps). */
function splitOp(op: SyncOp, max: number): SyncOp[] {
  if (!op || op.t === 'del' || !op.fields || typeof op.fields !== 'object' || byteLength(JSON.stringify(op)) <= max) return [op]
  const out: SyncOp[] = []
  let fields: Record<string, [unknown, { c: number; id: string }]> = {}
  let size = 0
  const flush = () => {
    out.push(op.t === 'put' && !out.length ? { t: 'put', id: op.id, create: op.create, fields } : { t: 'patch', id: op.id, fields })
    fields = {}
    size = 0
  }
  for (const [k, f] of Object.entries(op.fields)) {
    const n = byteLength(JSON.stringify([k, f])) + 1
    if (size && size + n > max - 200) flush()
    fields[k] = f
    size += n
  }
  if (Object.keys(fields).length || !out.length) flush()
  return out
}

/** A full state as states that each fit within `max` bytes; records are grouped, and a record bigger than that is sent in parts. */
function splitState(state: SyncDocState, max: number): SyncDocState[] {
  if (byteLength(JSON.stringify(state)) <= max) return [state]
  const out: SyncDocState[] = []
  let records: SyncDocState['records'] = {}
  let size = 0
  const flush = () => {
    out.push({ records, clock: state.clock })
    records = {}
    size = 0
  }
  const add = (id: string, r: SyncDocState['records'][string]) => {
    const n = byteLength(JSON.stringify(r)) + byteLength(id) + 8
    if (size && size + n > max - 200) flush()
    records[id] = r
    size += n
  }
  for (const [id, r] of Object.entries(state.records ?? {})) {
    if (!r || typeof r !== 'object' || !r.values || !r.stamps || byteLength(JSON.stringify(r)) + byteLength(id) + 8 <= max - 200) {
      add(id, r)
      continue
    }
    // A record too big for one push: its fields in groups. The first part carries `create` and `deleted`; a part without `create` merges as a patch.
    let values: Record<string, unknown> = {}
    let stamps: SyncDocState['records'][string]['stamps'] = {}
    let part = 0
    let partSize = 0
    const flushPart = () => {
      add(id, part++ === 0 ? { values, stamps, create: r.create, deleted: r.deleted } : { values, stamps })
      flush()
      values = {}
      stamps = {}
      partSize = 0
    }
    for (const [k, v] of Object.entries(r.values)) {
      const n = byteLength(JSON.stringify([k, v, r.stamps[k]])) + 1
      if (partSize && partSize + n > max - 400) flushPart()
      values[k] = v
      if (r.stamps[k]) stamps[k] = r.stamps[k]!
      partSize += n
    }
    flushPart()
  }
  if (Object.keys(records).length || !out.length) flush()
  return out
}


type Built<B> = B extends (...args: Any[]) => infer R ? R : never

export interface CanvasFlowFunctions<Q, M> {
  /** The room's board: its first page (see `loadRecords`), or for a room not converted yet the whole state or a pointer to `loadChunk`. */
  load: Built<Q>
  /** The next page of the records after a cursor (`load` and each page say where the next one starts); null when the epoch moved, so the caller loads again. */
  loadRecords: Built<Q>
  /** One piece of a snapshot of an older format that is too big for `load` to inline. */
  loadChunk: Built<Q>
  pull: Built<Q>
  presence: Built<Q>
  push: Built<M>
  setPresence: Built<M>
  leave: Built<M>
  /** One bounded compaction step (`push` runs it on its own; call this to work down a backlog). */
  compact: Built<M>
  /** The same step for scheduled continuations: internal and unauthenticated when `internalMutation` is given. */
  compactStep: Built<M>
}

/** Convex queries/mutations for a CanvasFlow room. Export them from a file in `convex/`. */
export function canvasflowFunctions<Q extends (def: Any) => Any, M extends (def: Any) => Any>(opts: CanvasFlowFunctionOptions<Q, M>): CanvasFlowFunctions<Q, M> {
  const query = opts.query as Any
  const mutation = opts.mutation as Any
  const { v } = opts
  const authorize = async (ctx: Any, room: string, access: RoomAccess) => opts.authorize?.(ctx, room, access)
  /** Refuse a client id that is not the caller's (see `identify`). */
  const bind = async (ctx: Any, room: string, clientId: string) => {
    if (!opts.identify) return
    const id = await opts.identify(ctx, room)
    if (typeof id !== 'string' || !id) throw new Error('CanvasFlow: caller has no client id')
    if (id !== clientId) throw new Error('CanvasFlow: client id does not belong to the caller')
  }
  const compactEvery = opts.compactEvery ?? 400
  const ttl = opts.presenceTtl ?? 30_000
  const presenceLimit = Math.max(1, Math.floor(opts.presenceLimit ?? 50) || 50)
  const minInterval = Math.max(0, opts.presenceMinInterval ?? 100)
  const maxPayload = opts.maxPayload ?? 900_000

  const compactBatch = Math.max(1, opts.compactBatch ?? 200)
  const compactBytes = Math.max(1, opts.compactBytes ?? 4_000_000)
  const chunkBytes = Math.max(1, opts.snapshotChunkBytes ?? 900_000)
  const pageBytes = Math.max(1, opts.loadInlineBytes ?? 4_000_000)
  const maxRecord = Math.max(1, opts.maxRecordBytes ?? 3_000_000)
  const T = CANVASFLOW_TABLES

  const next = async (ctx: Any, room: string, done: boolean, upToSeq: number) => {
    if (!done && opts.compactRef && ctx.scheduler) await ctx.scheduler.runAfter(0, opts.compactRef, { room })
    return { done, upToSeq }
  }

  /** The rows of one record, in part order. */
  const rowsOf = async (ctx: Any, room: string, id: string): Promise<Any[]> => {
    const rows: Any[] = []
    for await (const r of ctx.db.query(T.records).withIndex('by_room_id', (q: Any) => q.eq('room', room).eq('recordId', id))) rows.push(r)
    return rows.sort((a, b) => (a.part as number) - (b.part as number))
  }

  /** Write a record into its rows (`rows` are the ones it has now): changed parts are patched, missing ones inserted, surplus ones deleted. */
  const saveRecord = async (ctx: Any, room: string, id: string, rows: Any[], rec: Rec) => {
    const parts = toParts(rec, chunkBytes)
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!
      const doc: Any = { room, recordId: id, part: i, data: p.data, bytes: p.bytes }
      if (p.create) doc.create = p.create
      if (p.deleted) doc.deleted = p.deleted
      if (rows[i]) await ctx.db.patch(rows[i]._id, doc)
      else await ctx.db.insert(T.records, doc)
    }
    for (let i = parts.length; i < rows.length; i++) await ctx.db.delete(rows[i]._id)
  }

  /** A page of records after `after` (all of them when undefined): whole records only, stopping at the first boundary past `pageBytes`. */
  const readPage = async (ctx: Any, room: string, head: Any, after?: string): Promise<{ state: string; cursor: string | null }> => {
    const out: string[] = []
    let rows: Any[] = []
    // A record in one row is that row's text with its stamps added; only one in several rows has to be read and written again.
    const flush = () => {
      const r = rows[0]
      if (!r || r.recordId === '__proto__') return
      let text: string
      if (rows.length > 1) text = JSON.stringify(joinRows(rows))
      else {
        text = (r.data as string).slice(0, -1)
        if (r.create) text += `,"create":${JSON.stringify(r.create)}`
        if (r.deleted) text += `,"deleted":${JSON.stringify(r.deleted)}`
        text += '}'
      }
      out.push(`${JSON.stringify(r.recordId)}:${text}`)
    }
    let bytes = 0
    let cursor: string | null = null
    for await (const r of ctx.db
      .query(T.records)
      .withIndex('by_room_id', (q: Any) => (after === undefined ? q.eq('room', room) : q.eq('room', room).gt('recordId', after)))) {
      if (rows.length && r.recordId !== rows[0].recordId) {
        if (bytes >= pageBytes) {
          cursor = rows[0].recordId as string
          break
        }
        flush()
        rows = []
      }
      bytes += rowBytes(r)
      rows.push(r)
    }
    flush()
    return { state: `{"records":{${out.join(',')}},"clock":${JSON.stringify((head.clock as number) ?? 0)}}`, cursor }
  }

  /** Delete what an older format left behind, within half a step's read budget (at least one piece). True while some remains. */
  const sweep = async (ctx: Any, room: string): Promise<{ read: number; more: boolean }> => {
    let read = 0
    const old = await getLegacy(ctx, room)
    if (old) {
      read += byteLength(old.state as string)
      await ctx.db.delete(old._id)
    }
    const doomed: Any[] = []
    let more = false
    for await (const c of ctx.db.query(T.chunks).withIndex('by_room_gen_seq', (q: Any) => q.eq('room', room))) {
      if (doomed.length && read >= compactBytes / 2) {
        more = true
        break
      }
      doomed.push(c)
      read += c.bytes as number
    }
    for (const c of doomed) await ctx.db.delete(c._id)
    return { read, more }
  }

  /** The head of a room with nothing to convert (new, or a head with no snapshot behind it). */
  const fresh = async (ctx: Any, room: string, head: Any): Promise<Any> => {
    const base = { generation: 0, upToSeq: 0, chunks: 0, bytes: 0, format: 2, epoch: ((head?.epoch as number) ?? 0) + 1, clock: 0 }
    if (!head) return { ...base, _id: await ctx.db.insert(T.heads, { room, ...base }), room }
    // A build an older version left unfinished may have left chunks.
    const cleanup = head.building ? true : undefined
    await ctx.db.patch(head._id, { ...base, building: undefined, migrate: undefined, cleanup })
    return { ...head, ...base, building: undefined, migrate: undefined, cleanup }
  }

  /** Make the head format 2 once every record is in; the snapshot's rows are then swept by later steps. */
  const flip = async (ctx: Any, room: string, head: Any | null, upToSeq: number, clock: number, cleanup: boolean): Promise<void> => {
    const live = {
      generation: 0,
      upToSeq,
      chunks: 0,
      bytes: 0,
      format: 2,
      epoch: ((head?.epoch as number) ?? 0) + 1,
      clock: Number.isSafeInteger(clock) && clock >= 0 ? clock : 0,
    }
    if (head) await ctx.db.patch(head._id, { ...live, building: undefined, migrate: undefined, cleanup: cleanup || undefined })
    else await ctx.db.insert(T.heads, cleanup ? { room, ...live, cleanup } : { room, ...live })
  }

  /** Remember where the conversion stands (a head is created for a room that has none). */
  const mark = async (ctx: Any, room: string, head: Any | null, migrate: { next: number; off: number; header: boolean }): Promise<void> => {
    if (head) await ctx.db.patch(head._id, { migrate })
    else await ctx.db.insert(T.heads, { room, generation: 0, upToSeq: 0, chunks: 0, bytes: 0, migrate })
  }

  /**
   * One bounded step of converting a room from an older format to records. Readers keep using the old snapshot (the head is not
   * format 2 until the last record is in), nothing is folded meanwhile, and the old rows are swept afterwards. Returns the head to
   * go on with when there is nothing to convert, otherwise the step's own result.
   */
  const migrate = async (ctx: Any, room: string, head: Any): Promise<{ head?: Any; step?: { done: boolean; upToSeq: number } }> => {
    const m = head?.migrate ?? { next: 0, off: 0, header: false }
    if (!chunked(head)) {
      const legacy = await getLegacy(ctx, room)
      if (!legacy) return { head: await fresh(ctx, room, head) }
      const snap = JSON.parse(legacy.state as string) as SyncDocState
      const records = snap && typeof snap.records === 'object' && snap.records ? snap.records : {}
      const ids = Object.keys(records)
      let i = m.next
      let read = byteLength(legacy.state as string)
      for (; i < ids.length && i - m.next < MAX_UNITS && (i === m.next || read < compactBytes); i++) {
        const rec = records[ids[i]!]
        if (!rec || typeof rec !== 'object' || !rec.values || !rec.stamps) continue
        await saveRecord(ctx, room, ids[i]!, await rowsOf(ctx, room, ids[i]!), rec)
        read += byteLength(JSON.stringify(rec))
      }
      if (i < ids.length) await mark(ctx, room, head, { next: i, off: 0, header: true })
      else {
        await flip(ctx, room, head, legacy.upToSeq as number, snap?.clock, !!head?.building)
        await ctx.db.delete(legacy._id)
      }
      return { step: await next(ctx, room, false, legacy.upToSeq as number) }
    }
    // The chunks of the live generation read as one JSON text; cut it into records without ever holding more than a few chunks.
    const gen = head.generation as number
    const starts: number[] = []
    let text = ''
    let k = m.next
    let read = 0
    const more = async () => {
      const c = await ctx.db
        .query(T.chunks)
        .withIndex('by_room_gen_seq', (q: Any) => q.eq('room', room).eq('generation', gen).eq('seq', k))
        .first()
      if (!c) throw new Error('CanvasFlow: snapshot chunks are missing')
      read += c.bytes as number
      starts.push(text.length)
      text += k === m.next ? (c.data as string).slice(m.off) : (c.data as string)
      k++
    }
    let pos = 0
    let header = m.header as boolean
    let written = 0
    let ended = false
    for (;;) {
      const r = scanRecords(text, pos, header, MAX_UNITS - written)
      pos = r.pos
      header = r.header
      ended = r.ended
      for (const [id, json] of r.items) {
        await saveRecord(ctx, room, id, await rowsOf(ctx, room, id), JSON.parse(json) as Rec)
        written++
      }
      if (ended || written >= MAX_UNITS || (written > 0 && read >= compactBytes)) break
      if (k >= (head.chunks as number)) throw new Error('CanvasFlow: snapshot is truncated')
      await more()
    }
    if (ended) {
      while (k < (head.chunks as number)) await more()
      let clock = 0
      try {
        clock = (JSON.parse(`{${text.slice(pos).replace(/^,/, '')}`) as { clock?: number }).clock ?? 0
      } catch {
        // no clock: the records' own stamps move it on
      }
      await flip(ctx, room, head, head.upToSeq as number, clock, true)
    } else {
      let idx = starts.length - 1
      while (idx > 0 && starts[idx]! > pos) idx--
      const done = pos >= text.length
      await mark(ctx, room, head, { next: done ? k : m.next + idx, off: done ? 0 : (idx === 0 ? m.off : 0) + pos - starts[idx]!, header })
    }
    return { step: await next(ctx, room, false, head.upToSeq as number) }
  }

  /**
   * One bounded fold: the next log entries (at most `compactBatch`, and until `compactBytes` have been read, entries and touched
   * records together) are applied with `SyncDoc` to only the records they touch, which are read by index and written back; then
   * `upToSeq` moves and the folded entries go, all in this mutation. An entry too big for what is left of the budget is folded in
   * parts (the head remembers how many of its units are in; merging is idempotent, so a reader that sees it twice is unharmed).
   */
  const fold = async (ctx: Any, room: string, head: Any): Promise<{ done: boolean; upToSeq: number }> => {
    let read = 0
    let cleaning = !!head.cleanup
    if (cleaning) {
      const s = await sweep(ctx, room)
      read = s.read
      cleaning = s.more
    }
    const doc = new SyncDoc(`convex:${room}`)
    doc.clock = (head.clock as number) ?? 0
    const loaded = new Map<string, { rows: Any[]; skip: boolean }>()
    const touched = new Set<string>()
    const skipped = (id: string) => loaded.get(id)?.skip === true
    const folded: Any[] = []
    let seq = head.upToSeq as number
    let partial = head.partial as { seq: number; done: number } | undefined
    let units = 0
    let exhausted = true
    for await (const e of ctx.db
      .query(T.log)
      .withIndex('by_room_seq', (q: Any) => q.eq('room', room).gt('seq', seq))) {
      const size = entryBytes(e)
      const progress = () => units > 0 || folded.length > 0
      if (folded.length >= compactBatch || (progress() && read + size > compactBytes)) {
        exhausted = false
        break
      }
      read += size
      // An entry that cannot be read (written by something else, or by an older version) is passed over: it must not make the room uncompactable.
      let ids: (string | undefined)[] | null = null
      let apply: (from: number, to: number) => void = () => {}
      try {
        const value = JSON.parse(e.payload as string) as Any
        if (e.kind === 'state') {
          const keys = Object.keys(value.records)
          ids = keys
          apply = (a, b) => {
            const records: SyncDocState['records'] = {}
            for (const id of keys.slice(a, b)) if (!skipped(id)) records[id] = value.records[id]
            for (const id of doc.applyState({ records, clock: value.clock })) touched.add(id)
          }
        } else if (Array.isArray(value)) {
          ids = value.map((op: Any) => (op && typeof op.id === 'string' ? (op.id as string) : undefined))
          apply = (a, b) => {
            for (const id of doc.applyOps((value as SyncOp[]).slice(a, b).filter((op) => !(op && skipped(op.id))))) touched.add(id)
          }
        }
      } catch {
        ids = null
      }
      if (!ids) {
        folded.push(e)
        seq = e.seq as number
        partial = undefined
        continue
      }
      const from = partial && partial.seq === e.seq ? partial.done : 0
      let i = from
      for (; i < ids.length; i++) {
        const id = ids[i]
        if (id !== undefined && !loaded.has(id)) {
          if (progress() && (read >= compactBytes || loaded.size >= MAX_UNITS)) break
          const rows = await rowsOf(ctx, room, id)
          read += rows.reduce((n, r) => n + rowBytes(r), 0)
          const skip = rows.reduce((n, r) => n + (r.bytes as number), 0) > maxRecord
          if (rows.length && !skip) doc.applyState({ records: { [id]: joinRows(rows) }, clock: 0 })
          loaded.set(id, { rows, skip })
        }
        units++
      }
      try {
        apply(from, i)
      } catch {
        // skipped
      }
      if (i < ids.length) {
        exhausted = false
        if (i > 0) partial = { seq: e.seq as number, done: i }
        break
      }
      folded.push(e)
      seq = e.seq as number
      partial = undefined
    }
    if (!folded.length && !units && cleaning === !!head.cleanup) return next(ctx, room, !cleaning && exhausted && !partial, seq)
    if (folded.length || units) {
      const state = doc.getState().records
      for (const [id, l] of loaded) {
        // Own keys only: an op naming `toString` or `__proto__` (never applied) would otherwise find a function or Object.prototype here.
        const rec = Object.prototype.hasOwnProperty.call(state, id) ? state[id] : undefined
        if (rec && !l.skip && touched.has(id)) await saveRecord(ctx, room, id, l.rows, rec)
      }
      // The head moves before the entries go: a push that swallows a failed step may commit what the step wrote, and entries gone
      // while `upToSeq` stayed behind would be entries a lagging client never gets (stale ones left behind harm nobody).
      await ctx.db.patch(head._id, { upToSeq: seq, clock: Math.max(doc.clock, (head.clock as number) ?? 0), epoch: ((head.epoch as number) ?? 0) + 1, partial, cleanup: cleaning || undefined })
      for (const e of folded) await ctx.db.delete(e._id)
    } else await ctx.db.patch(head._id, { cleanup: cleaning || undefined })
    return next(ctx, room, !cleaning && exhausted && !partial, seq)
  }

  /**
   * The compaction a push owes at a `compactEvery` boundary, which must never fail the push (a failed push is rolled back, so
   * the next one recomputes the same sequence and fails the same way: the room could not be written again until repaired).
   * With `compactRef` and `internalMutation` the step is scheduled: it runs as its own transaction, so a failure there touches
   * nothing the push wrote. Without them it runs inline and a failure is swallowed. Convex commits what a mutation wrote even
   * when the mutation catches an error, so the step must be safe to stop anywhere: a fold only rewrites records with the merge
   * of log entries that stay in the log until the head moves (merging is idempotent), and a conversion looks up the rows of a
   * record before writing it, so a retry patches the rows a stopped one inserted instead of adding duplicates.
   */
  const compactAfterPush = async (ctx: Any, room: string): Promise<void> => {
    try {
      if (opts.compactRef && opts.internalMutation && ctx.scheduler) await ctx.scheduler.runAfter(0, opts.compactRef, { room })
      else await compact(ctx, room)
    } catch {
      // The log keeps growing until the next boundary or a call to `compact`; the push itself stands.
    }
  }

  /** One bounded compaction step: converts a room of an older format a piece at a time, then folds log entries into records. */
  const compact = async (ctx: Any, room: string): Promise<{ done: boolean; upToSeq: number }> => {
    let head = await getHead(ctx, room)
    if (!isRecords(head)) {
      const m = await migrate(ctx, room, head)
      if (m.step) return m.step
      head = m.head
    }
    return fold(ctx, room, head)
  }

  return {
    /**
     * The room's board and the cursor to pull the log from. Format 2: the first page of records (`state`), the `epoch` they belong
     * to and, when more pages follow, the `cursor` to hand to `loadRecords`; `seq` is the sequence the records cover.
     * A room not converted yet answers as before: the state (snapshot + log) inline, or, above `loadInlineBytes`, `state` null
     * and `chunks` naming the pieces `loadChunk` serves.
     */
    load: query({
      args: { room: v.string() },
      handler: async (ctx: Any, { room }: { room: string }) => {
        await authorize(ctx, room, 'read')
        const head = await getHead(ctx, room)
        if (isRecords(head)) {
          const page = await readPage(ctx, room, head)
          return { format: 2, state: page.state, cursor: page.cursor, seq: head.upToSeq as number, epoch: (head.epoch as number) ?? 0 }
        }
        if (chunked(head) && (head.bytes as number) > pageBytes)
          return { state: null, seq: head.upToSeq as number, chunks: { generation: head.generation as number, count: head.chunks as number } }
        const { state, seq } = await materialize(ctx, room, head, compactBytes)
        return { state: JSON.stringify(state), seq }
      },
    }),
    /** The page of records after `cursor`; null once the room's epoch is not `epoch` any more (a compaction ran), so the caller loads again. */
    loadRecords: query({
      args: { room: v.string(), cursor: v.string(), epoch: v.number() },
      handler: async (ctx: Any, { room, cursor, epoch }: { room: string; cursor: string; epoch: number }) => {
        await authorize(ctx, room, 'read')
        const head = await getHead(ctx, room)
        if (!isRecords(head) || ((head.epoch as number) ?? 0) !== epoch) return null
        const page = await readPage(ctx, room, head, cursor)
        return { state: page.state, cursor: page.cursor, epoch }
      },
    }),
    /** One piece of a chunked snapshot of an older format (see `load`); null once that generation is no longer live, so the caller loads again. */
    loadChunk: query({
      args: { room: v.string(), generation: v.number(), seq: v.number() },
      handler: async (ctx: Any, { room, generation, seq }: { room: string; generation: number; seq: number }) => {
        await authorize(ctx, room, 'read')
        const head = await getHead(ctx, room)
        if (!chunked(head) || head.generation !== generation) return null
        const c = await ctx.db
          .query(T.chunks)
          .withIndex('by_room_gen_seq', (q: Any) => q.eq('room', room).eq('generation', generation).eq('seq', seq))
          .first()
        return (c?.data as string | undefined) ?? null
      },
    }),
    /** Log entries after a cursor (reactive: clients subscribe). */
    pull: query({
      args: { room: v.string(), after: v.number() },
      handler: async (ctx: Any, { room, after }: { room: string; after: number }) => {
        await authorize(ctx, room, 'read')
        // At most 500 entries and about `compactBytes` of payload per answer: a client behind a big backlog catches up over several answers.
        const entries: Any[] = []
        let bytes = 0
        for await (const e of ctx.db
          .query(T.log)
          .withIndex('by_room_seq', (q: Any) => q.eq('room', room).gt('seq', after))) {
          const size = entryBytes(e)
          if (entries.length >= 500 || (entries.length > 0 && bytes + size > compactBytes)) break
          entries.push(e)
          bytes += size
        }
        // A compaction moved past our cursor: tell the client to reload.
        const covered = await snapshotSeq(ctx, room, await getHead(ctx, room))
        const reload = covered > after && (!entries.length || entries[0].seq > after + 1)
        return {
          reload,
          entries: entries.map((e: Any) => ({ seq: e.seq, clientId: e.clientId, kind: e.kind, payload: e.payload })),
        }
      },
    }),
    /** One bounded compaction step for a room (see `compactBatch`); call it again while `done` is false. `push` runs it on its own. */
    compact: mutation({
      args: { room: v.string() },
      handler: async (ctx: Any, { room }: { room: string }) => {
        await authorize(ctx, room, 'write')
        return compact(ctx, room)
      },
    }),
    /** The scheduled continuation of `compact` (see `compactRef`). Internal when `internalMutation` is given. */
    compactStep: (opts.internalMutation ?? mutation)({
      args: { room: v.string() },
      handler: async (ctx: Any, { room }: { room: string }) => {
        if (!opts.internalMutation) await authorize(ctx, room, 'write')
        return compact(ctx, room)
      },
    }),
    /** Append ops or a full state from a client. */
    push: mutation({
      args: { room: v.string(), clientId: v.string(), kind: v.union(v.literal('ops'), v.literal('state')), payload: v.string() },
      handler: async (ctx: Any, a: { room: string; clientId: string; kind: 'ops' | 'state'; payload: string }) => {
        await authorize(ctx, a.room, 'write')
        await bind(ctx, a.room, a.clientId)
        if (byteLength(a.payload) > maxPayload) throw new Error('CanvasFlow: payload too large; send smaller batches')
        if (!validPayload(a.kind, a.payload)) throw new Error('CanvasFlow: malformed payload')
        const seq = (await lastSeq(ctx, a.room)) + 1
        await ctx.db.insert(T.log, { room: a.room, seq, clientId: a.clientId, kind: a.kind, payload: a.payload })
        if (seq % compactEvery === 0) await compactAfterPush(ctx, a.room)
        return seq
      },
    }),
    presence: query({
      args: { room: v.string() },
      handler: async (ctx: Any, { room }: { room: string }) => {
        await authorize(ctx, room, 'read')
        // The newest rows only, read lazily: the work of one run is bounded by the limit however many clients the room has ever had.
        const out: { clientId: string; presence: string; updatedAt: number }[] = []
        let ids = 0
        for await (const r of ctx.db
          .query(T.presence)
          .withIndex('by_room_updated', (q: Any) => q.eq('room', room))
          .order('desc')) {
          // Older than the newest by more than the stale window: a client that left without a goodbye, and everything behind it.
          if (out.length && out[0]!.updatedAt - r.updatedAt > PRESENCE_STALE_MS) break
          out.push({ clientId: r.clientId, presence: r.presence, updatedAt: r.updatedAt })
          ids += byteLength(r.clientId as string)
          if (out.length >= presenceLimit || ids > PRESENCE_ID_BYTES) break
        }
        return out
      },
    }),
    setPresence: mutation({
      args: { room: v.string(), clientId: v.string(), presence: v.string() },
      handler: async (ctx: Any, a: { room: string; clientId: string; presence: string }) => {
        await authorize(ctx, a.room, 'read')
        await bind(ctx, a.room, a.clientId)
        if (byteLength(a.presence) > PRESENCE_MAX_BYTES) throw new Error('CanvasFlow: presence too large')
        const now = Date.now()
        const row = await ctx.db
          .query(T.presence)
          .withIndex('by_room_client', (q: Any) => q.eq('room', a.room).eq('clientId', a.clientId))
          .first()
        if (row) {
          // Too soon after this client's last accepted write: write nothing, so no subscriber's query re-runs.
          const since = now - row.updatedAt
          if (since >= 0 && since < minInterval) return { throttled: true, retryAfter: Math.ceil(minInterval - since) }
          // A refresh touches one row: scanning the room here would make every client's heartbeat conflict with every other's.
          await ctx.db.patch(row._id, { presence: a.presence, updatedAt: now })
          return
        }
        await ctx.db.insert(T.presence, { ...a, updatedAt: now })
        // A newcomer sweeps the stalest rows of this room: oldest first, so it stops at the first live one, and at most a batch.
        const stale: Any[] = []
        let ids = 0
        for await (const s of ctx.db
          .query(T.presence)
          .withIndex('by_room_updated', (q: Any) => q.eq('room', a.room))
          .order('asc')) {
          if (now - s.updatedAt <= ttl * 4 || stale.length >= PRESENCE_SWEEP_BATCH || ids > PRESENCE_ID_BYTES) break
          stale.push(s)
          ids += byteLength(s.clientId as string)
        }
        for (const s of stale) await ctx.db.delete(s._id)
      },
    }),
    leave: mutation({
      args: { room: v.string(), clientId: v.string() },
      handler: async (ctx: Any, a: { room: string; clientId: string }) => {
        await authorize(ctx, a.room, 'read')
        await bind(ctx, a.room, a.clientId)
        const row = await ctx.db
          .query(T.presence)
          .withIndex('by_room_client', (q: Any) => q.eq('room', a.room).eq('clientId', a.clientId))
          .first()
        if (row) await ctx.db.delete(row._id)
      },
    }),
  }
}

// ---------------------------------------------------------------------------------------------
// Client transport

/** The subset of `ConvexClient` (convex/browser) the transport needs. `ConvexReactClient` works too via `.watchQuery`. */
export interface ConvexClientLike {
  query(fn: Any, args: Any): Promise<Any>
  mutation(fn: Any, args: Any): Promise<Any>
  onUpdate(fn: Any, args: Any, cb: (value: Any) => void, onError?: (e: Error) => void): (() => void) | { unsubscribe(): void }
  connectionState?(): { isWebSocketConnected: boolean }
}

/** Function references from `api.<yourFile>` (the exports of `canvasflowFunctions`). */
export interface CanvasFlowConvexApi {
  load: Any
  /** Pages of a board past `loadInlineBytes`; export it with the rest (needed once a room is stored as records). */
  loadRecords?: Any
  /** Only for rooms still in the chunked format of earlier versions. */
  loadChunk?: Any
  pull: Any
  push: Any
  presence: Any
  setPresence: Any
  leave: Any
}

/**
 * Transport for `CollabClient` on Convex: reactive pull, ordered log, presence, offline queue
 * (mutations retry when the socket reconnects), compaction-aware reloads.
 */
export class ConvexTransport implements Transport {
  status: TransportStatus = 'offline'
  private msgFns = new Set<(m: Message) => void>()
  private statusFns = new Set<(s: TransportStatus) => void>()
  private cursor = 0
  private unsubPull: (() => void) | null = null
  private unsubPresence: (() => void) | null = null
  private clientId = ''
  private presenceTimer: ReturnType<typeof setTimeout> | null = null
  private pendingPresence: Presence | null = null
  private statusTimer: ReturnType<typeof setInterval> | null = null
  private seenPeers = new Map<string, number>()
  /** Pushes not yet handed to the client, oldest first (in order; one at a time). */
  private outbox: { clientId: string; kind: 'ops' | 'state'; value: SyncOp[] | SyncDocState; bytes: number }[] = []
  private outboxBytes = 0
  /** Where the outbox stood after the last merge: it merges again only once it has doubled from there. */
  private outboxFloor = 0
  private draining = false
  private reloadAttempts = 0
  /** Bumped by every connect() and disconnect(): work that began under an older one must not touch the transport. */
  private generation = 0
  private reloadingGeneration = -1
  /** The board has been delivered since the last connect(): only then does the socket's state say whether we are online. */
  private loaded = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** What the room held when the board was last loaded (record id to fingerprint): a full state the client sends back leaves out the records that still match. */
  private base: Map<string, number> | null = null

  constructor(
    private client: ConvexClientLike,
    private api: CanvasFlowConvexApi,
    private room: string,
    private opts: {
      /** Shortest time between presence updates sent to the server (ms, default 150). */
      presenceInterval?: number
      /** Hears about failures: a subscription error, a failed reload (it retries on its own), a rejected push, an unreadable entry, a presence update too big or refused (once per run of the same trouble). */
      onError?: (e: unknown) => void
      /** Largest push (UTF-8 bytes) the transport sends; bigger edits and states are split into several. Keep it below the server's `maxPayload`. Default 400 000. */
      maxPushBytes?: number
      /**
       * Most bytes of edits kept waiting while the connection is down (default 4 000 000). Past it, the waiting edits
       * are merged into one full-state push (every stamp kept, so nothing is lost) instead of piling up one by one.
       */
      maxOutboxBytes?: number
    } = {},
  ) {}

  onMessage(fn: (m: Message) => void) {
    this.msgFns.add(fn)
    return () => this.msgFns.delete(fn)
  }

  onStatus(fn: (s: TransportStatus) => void) {
    this.statusFns.add(fn)
    return () => this.statusFns.delete(fn)
  }

  private setStatus(s: TransportStatus) {
    if (s === this.status) return
    this.status = s
    for (const fn of this.statusFns) fn(s)
  }

  private deliver(m: Message) {
    for (const fn of this.msgFns) fn(m)
  }

  private sub(fn: Any, args: Any, cb: (v: Any) => void): () => void {
    const r = this.client.onUpdate(fn, args, cb, (e) => this.opts.onError?.(e))
    return typeof r === 'function' ? r : () => r.unsubscribe()
  }

  connect() {
    if (this.unsubPresence) return
    const generation = ++this.generation
    this.loaded = false
    this.setStatus('connecting')
    void this.reload()
    this.unsubPresence = this.sub(this.api.presence, { room: this.room }, (rows: { clientId: string; presence: string; updatedAt: number }[]) => {
      if (generation !== this.generation) return
      // Rows are stamped by the server's clock, so age is measured against the newest row (ours refreshes every few seconds), never this device's clock.
      let newest = 0
      for (const r of rows) if (r.updatedAt > newest) newest = r.updatedAt
      const live = new Set<string>()
      for (const r of rows) {
        if (r.clientId === this.clientId || newest - r.updatedAt > PRESENCE_STALE_MS) continue
        live.add(r.clientId)
        if (this.seenPeers.get(r.clientId) === r.updatedAt) continue
        this.seenPeers.set(r.clientId, r.updatedAt)
        try {
          this.deliver({ t: 'presence', from: r.clientId, presence: JSON.parse(r.presence) as Presence, v: PROTOCOL_VERSION })
        } catch {
          // ignore malformed presence
        }
      }
      for (const id of [...this.seenPeers.keys()]) {
        if (!live.has(id)) {
          this.seenPeers.delete(id)
          this.deliver({ t: 'bye', from: id })
        }
      }
    })
    if (this.client.connectionState) {
      this.statusTimer = setInterval(() => {
        // Until the board has loaded the socket being up proves nothing: the load is retried on its own backoff.
        if (!this.loaded) return
        this.setStatus(this.client.connectionState!().isWebSocketConnected ? 'online' : 'offline')
      }, 1500)
    }
  }

  private async reload() {
    // One reload at a time: a burst of "reload" answers from the pull subscription would start a burst of loads.
    const generation = this.generation
    if (this.reloadingGeneration === generation) return
    this.reloadingGeneration = generation
    try {
      const r = await this.fetchState()
      if (generation !== this.generation) return
      this.cursor = r.seq
      this.base = new Map()
      for (const id of Object.keys(r.state.records ?? {})) {
        const rec = r.state.records[id]
        if (rec && typeof rec === 'object') this.base.set(id, fingerprint(rec))
      }
      this.reloadAttempts = 0
      this.loaded = true
      this.deliver({ t: 'state', from: `convex:${this.room}`, state: r.state, v: PROTOCOL_VERSION, server: true })
      this.setStatus('online')
      this.subscribePull()
    } catch (e) {
      if (generation !== this.generation) return
      this.opts.onError?.(e)
      // A failed re-load leaves us behind a compaction: not loaded again until one succeeds, and the retry below must run.
      this.loaded = false
      this.setStatus('offline')
      // 1 s, 2 s, 4 s ... up to 30 s (with some jitter, so a fleet of clients does not retry in step).
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.reloadAttempts++, 16) * (0.75 + Math.random() * 0.5))
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        if (!this.loaded) void this.reload()
      }, delay)
    } finally {
      if (this.reloadingGeneration === generation) this.reloadingGeneration = -1
    }
  }

  /**
   * The room state. Records (format 2): the first page from `load`, the rest page by page from `loadRecords`; a compaction that
   * moves the epoch mid-way restarts the load. Servers that still store the older formats answer with the state inline, or
   * piece by piece through `loadChunk`.
   */
  private async fetchState(): Promise<{ state: SyncDocState; seq: number }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = (await this.client.query(this.api.load, { room: this.room })) as {
        format?: number
        state: string | null
        seq: number
        epoch?: number
        cursor?: string | null
        chunks?: { generation: number; count: number }
      }
      if (r.format === 2) {
        if (!this.api.loadRecords) throw new Error('CanvasFlow: the room is stored as records but the api has no loadRecords')
        const whole = JSON.parse(r.state!) as SyncDocState
        let cursor = r.cursor ?? null
        while (cursor !== null) {
          const page = (await this.client.query(this.api.loadRecords, { room: this.room, cursor, epoch: r.epoch ?? 0 })) as { state: string; cursor: string | null; epoch: number } | null
          if (!page || page.epoch !== r.epoch) break
          const more = JSON.parse(page.state) as SyncDocState
          Object.assign(whole.records, more.records)
          cursor = page.cursor
        }
        if (cursor === null) return { state: whole, seq: r.seq }
        continue
      }
      if (r.state !== null && r.state !== undefined) return { state: JSON.parse(r.state) as SyncDocState, seq: r.seq }
      if (!r.chunks || !this.api.loadChunk) throw new Error('CanvasFlow: the snapshot is chunked but the api has no loadChunk')
      const parts: string[] = []
      for (let i = 0; i < r.chunks.count; i++) {
        const part = (await this.client.query(this.api.loadChunk, { room: this.room, generation: r.chunks.generation, seq: i })) as string | null
        if (part === null) break
        parts.push(part)
      }
      if (parts.length === r.chunks.count) return { state: JSON.parse(parts.join('')) as SyncDocState, seq: r.seq }
    }
    throw new Error('CanvasFlow: the snapshot kept changing while it loaded')
  }

  private subscribePull() {
    this.unsubPull?.()
    const generation = this.generation
    this.unsubPull = this.sub(this.api.pull, { room: this.room, after: this.cursor }, (r: { reload: boolean; entries: { seq: number; clientId: string; kind: 'ops' | 'state'; payload: string }[] }) => {
      if (generation !== this.generation) return
      if (r.reload) {
        void this.reload()
        return
      }
      if (!r.entries.length) return
      for (const e of r.entries) {
        if (e.seq <= this.cursor) continue
        this.cursor = e.seq
        if (e.clientId === this.clientId) continue
        // An entry nobody can read is skipped (its seq is passed), not allowed to stall the entries behind it.
        try {
          if (e.kind === 'state') this.deliver({ t: 'state', from: e.clientId, state: JSON.parse(e.payload) as SyncDocState, v: PROTOCOL_VERSION })
          else this.deliver({ t: 'ops', from: e.clientId, ops: JSON.parse(e.payload) as SyncOp[] })
        } catch (err) {
          this.opts.onError?.(err)
        }
      }
      // Move the subscription window forward.
      this.subscribePull()
    })
  }

  send(msg: Message) {
    switch (msg.t) {
      case 'hello':
        this.clientId = msg.from
        // The store holds presence and nothing is sent to its peers when a client joins: the greeting's presence is the newcomer's
        // first one, so the others see it now rather than at its next heartbeat.
        if (msg.presence) this.sendPresence(msg.presence)
        break
      case 'ops':
        this.clientId = msg.from
        // One push the server would refuse is edits lost for good: split a big batch (a large paste) into pushes that fit.
        for (const batch of splitOps(msg.ops, this.opts.maxPushBytes ?? PUSH_BYTES)) this.enqueue(msg.from, 'ops', batch)
        break
      case 'state':
        // Directed state replies are peer-to-peer only; Convex is the source of truth.
        if (msg.to) break
        {
          // A client greets the room with its whole replica after every reconnect: the room already holds most of it, so only the records that
          // differ from what was loaded go out (a 30 MB board that did not change is no push at all, not 75).
          const base = this.base
          const records = msg.state.records
          let state = msg.state
          if (base && records && typeof records === 'object') {
            const changed: SyncDocState['records'] = {}
            let any = false
            for (const id of Object.keys(records)) {
              const rec = records[id]
              if (rec && typeof rec === 'object' && base.get(id) === fingerprint(rec)) continue
              changed[id] = rec!
              any = true
            }
            if (!any) break
            state = { ...msg.state, records: changed }
          }
          for (const part of splitState(state, this.opts.maxPushBytes ?? PUSH_BYTES)) this.enqueue(msg.from, 'state', part)
        }
        break
      case 'presence':
        this.clientId = msg.from
        this.sendPresence(msg.presence)
        break
      case 'bye':
        // A presence update still waiting its turn would bring us back right after we left.
        if (this.presenceTimer) clearTimeout(this.presenceTimer)
        this.presenceTimer = null
        this.pendingPresence = null
        void this.client.mutation(this.api.leave, { room: this.room, clientId: msg.from }).catch(() => {})
        break
    }
  }

  /** The latest presence goes out at most once per `presenceInterval`. */
  private sendPresence(presence: Presence, delay = this.opts.presenceInterval ?? 150) {
    this.pendingPresence = presence
    if (this.presenceTimer) return
    const generation = this.generation
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null
      const p = this.pendingPresence
      const json = p && this.fitPresence(p)
      if (json)
        this.client.mutation(this.api.setPresence, { room: this.room, clientId: this.clientId, presence: json }).then(
          (res: { throttled?: boolean; retryAfter?: number } | undefined) => {
            this.presenceFailing = false
            // The server held this update back (it came sooner than its minimum interval): send the latest again once that has passed,
            // unless something newer is already waiting, we said goodbye, or the transport was closed. The final position is never lost.
            if (res && res.throttled && p && generation === this.generation && this.pendingPresence === p && !this.presenceTimer)
              this.sendPresence(p, Math.max(1, Math.min(Number(res.retryAfter) || 0, 5000)))
          },
          (e) => this.reportPresence(e),
        )
    }, delay)
  }

  /**
   * The presence as JSON the server will accept: too large, it is thinned (laser trail, then the selection) before it is sent,
   * and when even that is not enough it is not sent. Either way `onError` hears about it once, until a presence fits again.
   */
  private fitPresence(p: Presence): string | null {
    let json = JSON.stringify(p)
    if (byteLength(json) <= PRESENCE_MAX_BYTES) {
      this.oversizeReported = false
      return json
    }
    const size = byteLength(json)
    const thin: Presence = { ...p, laser: p.laser.slice(-20) }
    json = JSON.stringify(thin)
    if (byteLength(json) > PRESENCE_MAX_BYTES) {
      thin.selectedIds = thin.selectedIds.slice(0, 20)
      json = JSON.stringify(thin)
    }
    if (byteLength(json) > PRESENCE_MAX_BYTES) {
      this.reportOversize(new Error(`CanvasFlow: presence is ${size} bytes (limit ${PRESENCE_MAX_BYTES}) even when thinned; not sent`))
      return null
    }
    this.reportOversize(new Error(`CanvasFlow: presence is ${size} bytes (limit ${PRESENCE_MAX_BYTES}); sent without its laser trail and part of its selection`))
    return json
  }

  private oversizeReported = false
  private presenceFailing = false
  // One report per run of the same trouble: presence goes out several times a second, so an error must not repeat at that rate.
  private reportOversize(e: unknown) {
    if (this.oversizeReported) return
    this.oversizeReported = true
    this.opts.onError?.(e)
  }
  private reportPresence(e: unknown) {
    if (this.presenceFailing) return
    this.presenceFailing = true
    this.opts.onError?.(e)
  }

  /**
   * Keep writes ordered; Convex retries mutations across reconnects. While one push is stuck (offline), the rest wait here;
   * past `maxOutboxBytes` they are merged into a single full-state push, so memory stays bounded and no edit is dropped.
   */
  private enqueue(clientId: string, kind: 'ops' | 'state', value: SyncOp[] | SyncDocState) {
    const bytes = byteLength(JSON.stringify(value))
    this.outbox.push({ clientId, kind, value, bytes })
    this.outboxBytes += bytes
    if (this.outbox.length > 1 && this.outboxBytes > Math.max(this.opts.maxOutboxBytes ?? 4_000_000, this.outboxFloor * 2)) this.mergeOutbox()
    void this.drain()
  }

  /** Replace everything waiting with one full state holding the same stamped fields (merging is idempotent and order-free). */
  private mergeOutbox() {
    const doc = new SyncDoc('outbox')
    for (const j of this.outbox) {
      if (j.kind === 'ops') doc.applyOps(j.value as SyncOp[])
      else doc.applyState(j.value as SyncDocState)
    }
    const clientId = this.outbox[this.outbox.length - 1]!.clientId
    this.outbox = splitState(doc.getState(), this.opts.maxPushBytes ?? PUSH_BYTES).map((value) => ({ clientId, kind: 'state' as const, value, bytes: byteLength(JSON.stringify(value)) }))
    this.outboxBytes = this.outbox.reduce((n, j) => n + j.bytes, 0)
    this.outboxFloor = this.outboxBytes
  }

  private async drain() {
    if (this.draining) return
    this.draining = true
    try {
      // Start on a later turn, like a promise chain would: callers may send several messages in a row first.
      await Promise.resolve()
      while (this.outbox.length) {
        const job = this.outbox.shift()!
        this.outboxBytes -= job.bytes
        if (!this.outbox.length) this.outboxBytes = this.outboxFloor = 0
        try {
          await this.client.mutation(this.api.push, { room: this.room, clientId: job.clientId, kind: job.kind, payload: JSON.stringify(job.value) })
        } catch (e) {
          this.opts.onError?.(e)
        }
      }
    } finally {
      this.draining = false
    }
  }

  disconnect() {
    this.generation++
    this.unsubPull?.()
    this.unsubPresence?.()
    this.unsubPull = this.unsubPresence = null
    if (this.statusTimer) clearInterval(this.statusTimer)
    if (this.presenceTimer) clearTimeout(this.presenceTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.statusTimer = this.presenceTimer = this.retryTimer = null
    this.seenPeers.clear()
    this.loaded = false
    this.setStatus('offline')
  }
}
