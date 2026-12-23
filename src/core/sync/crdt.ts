import { own } from '../utils/own'
import type { AnyRecord } from '../store/records'
import type { RecordsDiff } from '../store/diff'
import { deepEqual, isShallow } from '../store/diff'

/**
 * Lamport stamp: counter + client id (tie-break). Stamps order by counter, then by client id (plain string comparison, the
 * same on every replica). Two writes with the very same stamp and different values (two replicas that share a client id) are
 * ordered by their JSON text, so even that case converges.
 */
export interface Stamp {
  c: number
  id: string
}

export function stampGreater(a: Stamp | undefined, b: Stamp | undefined): boolean {
  if (!a) return false
  if (!b) return true
  return a.c > b.c || (a.c === b.c && a.id > b.id)
}

type Flat = Record<string, unknown>

/**
 * Clocks at or above this are not real Lamport time; a peer sending one would wedge every replica (every later local
 * stamp would be rejected as invalid, so edits would silently stop). Valid clocks are integers in `[0, MAX_CLOCK)`.
 */
const MAX_CLOCK = 2 ** 48

function validStamp(s: unknown): s is Stamp {
  const x = s as Stamp | null
  return !!x && typeof x === 'object' && typeof x.id === 'string' && Number.isSafeInteger(x.c) && x.c >= 0 && x.c < MAX_CLOCK
}

/** Order for two different values written with the very same stamp: the larger JSON text wins, on every replica. */
function valueWins(incoming: unknown, current: unknown): boolean {
  return !deepEqual(incoming, current) && String(JSON.stringify(incoming)) > String(JSON.stringify(current))
}

/** Field names a remote peer may set: never `id`, never anything that would reach a prototype. */
function validField(k: string): boolean {
  return k !== 'id' && (k.charCodeAt(k.length - 1) !== 95 || (k !== '__proto__' && !k.endsWith('.__proto__')))
}

export type SyncOp =
  | { t: 'put'; id: string; create: Stamp; fields: Record<string, [unknown, Stamp]> }
  | { t: 'patch'; id: string; fields: Record<string, [unknown, Stamp]> }
  | { t: 'del'; id: string; stamp: Stamp }

interface RecordState {
  values: Flat
  stamps: Record<string, Stamp>
  create?: Stamp
  deleted?: Stamp
  /** Local time (ms) this record was first seen deleted; absent while it is alive. Never sent to peers. */
  seen?: number
}

export interface SyncDocState {
  records: Record<string, { values: Flat; stamps: Record<string, Stamp>; create?: Stamp; deleted?: Stamp; deletedSeen?: number }>
  clock: number
}

/** Options for {@link SyncDoc.getState}. */
export interface StateEncoding {
  /** Write real `null` fields the way protocol v1 peers read them (absent). Use it while a peer without `v` is in the room. */
  legacy?: boolean
  /** Include when each deletion was first seen (`deletedSeen`), for a snapshot kept on disk. Never put it on the wire. */
  seen?: boolean
}

/**
 * On the wire a field value of `null` has always meant "this field was cleared" (absent). A field whose
 * real value is `null` is therefore sent as this tag, so it round-trips as `null` rather than vanishing.
 * Protocol v1 peers (messages without `v`) never send the tag and would store it as an ordinary object value, so while one is
 * in the room a sender re-encodes with `toLegacyOps` / `getState({ legacy: true })`: the real `null` goes out as `null`
 * (cleared), exactly as v1 always read it. A plain `null` from any peer still clears.
 */
const NULL_TAG_KEY = '__cfNull'
const isTagShaped = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && NULL_TAG_KEY in v
/**
 * A real value → its wire form: `null` is the tag, and a user value that happens to look like the tag is wrapped
 * (`{__cfNull:{v}}`) so it can never be read back as `null`.
 */
function encodeField(v: unknown): unknown {
  if (typeof v !== 'object') return v
  if (v === null) return { [NULL_TAG_KEY]: true }
  return isTagShaped(v) ? { [NULL_TAG_KEY]: { v } } : v
}
/** Decode a stored field value: tag → real `null`; wire `null`/`undefined` → absent (returns undefined). */
function decodeField(v: unknown): unknown {
  if (typeof v !== 'object') return v
  if (v === null) return undefined
  if (!isTagShaped(v)) return v
  const inner = v[NULL_TAG_KEY]
  if (inner === true) return null
  if (inner && typeof inner === 'object' && 'v' in inner) return (inner as { v: unknown }).v
  return v
}

/** A stored field value → its protocol v1 form: the null tag becomes a plain `null` (cleared), a wrapped lookalike is unwrapped. */
const legacyField = (v: unknown): unknown => (isTagShaped(v) ? decodeField(v) : v)
function legacyFields(fields: unknown): unknown {
  if (!fields || typeof fields !== 'object') return fields
  const out: Record<string, unknown> = {}
  for (const [k, f] of Object.entries(fields)) out[k] = Array.isArray(f) ? [legacyField(f[0]), ...f.slice(1)] : f
  return out
}
/**
 * Re-encode ops for a protocol v1 peer, which has no `{__cfNull}` tag: a field whose real value is `null` is written as
 * `null` (v1 reads it as cleared, as it always did). Pure: the input is not changed. Modern peers keep the tag.
 */
export function toLegacyOps(ops: SyncOp[]): SyncOp[] {
  return ops.map((op) => (op && op.t !== 'del' && op.fields ? ({ ...op, fields: legacyFields(op.fields) } as SyncOp) : op))
}
/** The v1 form of a whole state (see {@link toLegacyOps}). Pure. */
export function toLegacyState(state: SyncDocState): SyncDocState {
  const records: SyncDocState['records'] = {}
  for (const [id, r] of Object.entries(state.records)) {
    const values: Flat = {}
    for (const [k, v] of Object.entries(r.values)) values[k] = legacyField(v)
    records[id] = { ...r, values }
  }
  return { ...state, records }
}

/**
 * Field names repeat on every record, and building one (`'props.' + 'w'`, or cutting it back) costs more than what is done with
 * it: each is made once and looked up after that. Names come off the wire, so the tables stop growing at a fixed size.
 */
const names = <T>(make: (k: string) => T): ((k: string) => T) => {
  const made = new Map<string, T>()
  return (k) => {
    let v = made.get(k)
    if (v === undefined) {
      v = make(k)
      if (made.size < 2000) made.set(k, v)
    }
    return v
  }
}
const FLAT_KEY = { props: /* @__PURE__ */ names((k) => `props.${k}`), meta: /* @__PURE__ */ names((k) => `meta.${k}`) }
/** Flat field name → its key inside `props` or `meta` (null: a field of the record itself). */
const subKey = /* @__PURE__ */ names((k) => (k.startsWith('props.') ? k.slice(6) : k.startsWith('meta.') ? k.slice(5) : null))

/** Record → flat field map ("props.w", "meta.name", "x"…). */
export function flattenRecord(r: AnyRecord): Flat {
  const out: Flat = {}
  const rec = r as unknown as Record<string, unknown>
  for (const k in rec) {
    if (k === 'id' || !own(rec, k)) continue
    const v = rec[k]
    if ((k === 'props' || k === 'meta') && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = '{}'
      const sub = v as Record<string, unknown>
      for (const pk in sub) if (own(sub, pk)) out[FLAT_KEY[k](pk)] = encodeField(sub[pk])
    } else out[k] = encodeField(v)
  }
  return out
}

export function unflattenRecord(id: string, flat: Flat): AnyRecord {
  const out: Record<string, unknown> = { id }
  for (const k in flat) {
    if (!own(flat, k)) continue
    const sub = subKey(k)
    if (sub !== null) {
      const dv = decodeField(flat[k])
      const top = k.charCodeAt(0) === 112 ? 'props' : 'meta'
      if (dv !== undefined) ((out[top] as Record<string, unknown>) ?? (out[top] = {}))[sub] = dv
    } else if (k === 'props' || k === 'meta') {
      if (!out[k]) out[k] = {}
    } else {
      const dv = decodeField(flat[k])
      if (dv !== undefined) out[k] = dv
    }
  }
  return out as unknown as AnyRecord
}

function isStateAlive(st: RecordState | undefined): boolean {
  return !!st && !!st.create && (!st.deleted || stampGreater(st.create, st.deleted))
}

/**
 * Field-level last-writer-wins replica. Every client keeps one; local diffs become ops, remote ops
 * merge deterministically, so all replicas converge regardless of delivery order or duplicates.
 */
export class SyncDoc {
  clock = 0
  /** Wall clock in ms, used only to date tombstones (see `compactTombstones`). Replaceable for tests. */
  now: () => number = () => Date.now()
  private states = new Map<string, RecordState>()

  constructor(public readonly clientId: string) {}

  /**
   * Next local stamp: one past the highest clock seen (every accepted remote stamp is observed), so for any field a local
   * edit is strictly newer than what this replica holds. Clocks stop at `MAX_CLOCK - 1`. A peer that sent a stamp at that
   * limit leaves nothing above it: the local clock stays there, and a write at the limit ranks against the peer's by client
   * id (the larger id wins) on every replica, so they still converge; the loser's value is simply overwritten.
   */
  private tick(): Stamp {
    // The clock is a public field: repair a bad value rather than stamp with it. At the very top of the range it
    // holds (instead of growing past what peers accept), so a local edit is still a valid stamp, never a rejected one.
    const now = Number.isSafeInteger(this.clock) && this.clock >= 0 ? Math.min(this.clock, MAX_CLOCK - 1) : 0
    this.clock = Math.min(now + 1, MAX_CLOCK - 1)
    return { c: this.clock, id: this.clientId }
  }

  isAlive(id: string): boolean {
    return isStateAlive(this.states.get(id))
  }

  /** The live record with this id, as the replica holds it (undefined when it is unknown or deleted). */
  getRecord(id: string): AnyRecord | undefined {
    const st = this.states.get(id)
    return isStateAlive(st) ? unflattenRecord(id, st!.values) : undefined
  }

  /** Known to this replica and deleted (a record it has never heard of is not: it may still be on its way). */
  isDeleted(id: string): boolean {
    const st = this.states.get(id)
    return !!st?.deleted && !isStateAlive(st)
  }

  /** The deleted record of a kind whose deletion is the newest, as it was when deleted (to bring the last page back, say). */
  lastDeleted(typeName: string): AnyRecord | undefined {
    let best: [string, RecordState] | undefined
    for (const e of this.states) {
      const st = e[1]
      if (st.deleted && st.create && !isStateAlive(st) && st.values.typeName === typeName && (!best || stampGreater(st.deleted, best[1].deleted))) best = e
    }
    return best && unflattenRecord(best[0], best[1].values)
  }

  /** Seed from an existing document without generating ops. */
  seed(records: AnyRecord[]) {
    const st: Stamp = { c: 0, id: this.clientId }
    for (let i = 0; i < records.length; i++) {
      const r = records[i]!
      if (this.states.has(r.id)) continue
      const values = flattenRecord(r)
      const stamps: Record<string, Stamp> = {}
      for (const k in values) stamps[k] = st
      this.states.set(r.id, { values, stamps, create: st })
    }
  }

  /** Convert a local diff into ops (and record them in the replica). */
  fromLocalDiff(diff: RecordsDiff): SyncOp[] {
    const ops: SyncOp[] = []
    const write = (op: SyncOp) => {
      this.applyOp(op)
      ops.push(op)
    }
    for (const id in diff.added) {
      if (id === '__proto__') continue
      const rec = diff.added[id]! as AnyRecord
      const stamp = this.tick()
      const values = flattenRecord(rec)
      const prev = this.states.get(id)
      // Known id (deleted, or created before): clear the fields that no longer exist.
      if (prev) for (const k in prev.values) if (!own(values, k)) values[k] = null
      // Starts as a copy, filled in below: the same keys at once are cheaper than one by one.
      const fields = { ...values } as Record<string, [unknown, Stamp]>
      for (const k in values) fields[k] = [values[k], stamp]
      write({ t: 'put', id, create: stamp, fields })
    }
    for (const id in diff.updated) {
      if (id === '__proto__') continue
      const [from, to] = diff.updated[id]! as [AnyRecord, AnyRecord]
      const a = flattenRecord(from)
      const b = flattenRecord(to)
      const stamp = this.tick()
      const fields: Record<string, [unknown, Stamp]> = {}
      let count = 0
      for (const k in { ...a, ...b }) {
        const bv = own(b, k) ? b[k] : undefined
        if (own(a, k) ? a[k] === bv || deepEqual(a[k], bv) : bv === undefined) continue
        fields[k] = [bv === undefined ? null : bv, stamp]
        count++
      }
      if (!count) continue
      // Unknown to the replica (e.g. created before sync started): send the full record.
      if (!this.states.get(id)?.create) {
        const all: Record<string, [unknown, Stamp]> = {}
        for (const k in b) all[k] = [b[k], stamp]
        write({ t: 'put', id, create: stamp, fields: all })
      } else write({ t: 'patch', id, fields })
    }
    for (const id in diff.removed) {
      write({ t: 'del', id, stamp: this.tick() })
    }
    return ops
  }

  /** The last stamp accepted off the wire: an op's fields share one, so it is checked, and kept in memory, once. */
  private last: Stamp = { c: NaN, id: '' }

  /**
   * A stamp off the wire as this replica keeps it (and the clock past it), or undefined when it is not one. Only `c` and `id` are kept:
   * anything else on it would be stored, saved and sent on with every copy of the document, past the depth cap that values have.
   */
  private accept(s: unknown): Stamp | undefined {
    const { last } = this
    const x = s as Stamp | null
    if (!x || x.c !== last.c || x.id !== last.id) {
      if (!validStamp(x)) return
      this.last = { c: x.c, id: x.id }
    }
    if (this.last.c > this.clock) this.clock = this.last.c
    return this.last
  }

  /**
   * Merge what a `put` (with `create`) or a `patch` (without) says about a record. The fields come as `[value, stamp]` pairs (an op),
   * or as values with their stamps beside them (a state). A record that nothing was accepted for is not remembered: it would be
   * room in memory, in the file and in every joiner's copy that no change ever accounted for.
   */
  private applyFields(id: unknown, create: unknown, fields: unknown, beside?: Record<string, unknown>): boolean {
    if (typeof id !== 'string' || id === '__proto__' || !fields || typeof fields !== 'object') return false
    const made = this.accept(create)
    if (!made && create !== undefined) return false
    const all = fields as Flat
    const known = this.states.get(id)
    // The first word of a record has nothing to compare with. Its maps start as copies, which is cheaper than key by key.
    const st: RecordState = known ?? { values: { ...all }, stamps: { ...all } as Record<string, Stamp> }
    let changed = stampGreater(made, st.create)
    if (changed) st.create = made
    for (const k in all) {
      if (!own(all, k)) continue
      const f = all[k] as unknown[]
      const val = beside ? f : Array.isArray(f) ? f[0] : undefined
      // A value nested tens of thousands deep would make saving, syncing and comparing it overflow the stack, for every replica.
      const ok = validField(k) && (beside || Array.isArray(f)) && !(val && typeof val === 'object' && !isShallow(val))
      const s = ok && this.accept(beside ? beside[k] : f[1])
      const cur = known && own(st.stamps, k) ? st.stamps[k] : undefined
      if (s && (stampGreater(s, cur) || (cur && s.c === cur.c && s.id === cur.id && valueWins(val, st.values[k])))) {
        st.stamps[k] = s
        st.values[k] = val
        changed = true
      } else if (!known) {
        delete st.values[k]
        delete st.stamps[k]
      }
    }
    if (known) this.track(st)
    else if (changed) this.states.set(id, st)
    return changed
  }

  private applyDelete(id: unknown, stamp: unknown): boolean {
    const s = typeof id === 'string' && id !== '__proto__' && this.accept(stamp)
    if (!s) return false
    let st = this.states.get(id as string)
    if (!st) this.states.set(id as string, (st = { values: {}, stamps: {} }))
    const changed = stampGreater(s, st.deleted)
    if (changed) st.deleted = s
    this.track(st)
    return changed
  }

  private applyOp(op: SyncOp): boolean {
    // Ops come off the wire: anything malformed is dropped, never thrown on.
    if (!op || typeof op !== 'object') return false
    if (op.t === 'del') return this.applyDelete(op.id, op.stamp)
    // A `put` without a valid creation stamp is malformed (null is never one), a `patch` has none.
    if (op.t === 'put') return this.applyFields(op.id, op.create ?? null, op.fields)
    return op.t === 'patch' && this.applyFields(op.id, undefined, op.fields)
  }

  /** Date a record's deletion the first time this replica sees it, and forget the date if the record comes back. */
  private track(st: RecordState) {
    const dead = !!st.deleted && !(st.create && stampGreater(st.create, st.deleted))
    if (!dead) st.seen = undefined
    else if (st.seen === undefined) st.seen = this.now()
  }

  /**
   * Merge remote ops. Returns records to write and ids to remove so the local store matches the
   * replica.
   */
  applyRemote(ops: SyncOp[]): { put: AnyRecord[]; remove: string[] } {
    return this.materialize(this.applyOps(ops))
  }

  /** `applyRemote` for a replica nobody draws (a server): the ids it changed, without building their records. @internal */
  applyOps(ops: SyncOp[]): Set<string> {
    const touched = new Set<string>()
    if (Array.isArray(ops)) for (let i = 0; i < ops.length; i++) if (this.applyOp(ops[i]!)) touched.add(ops[i]!.id)
    return touched
  }

  materialize(ids: Iterable<string>): { put: AnyRecord[]; remove: string[] } {
    const put: AnyRecord[] = []
    const remove: string[] = []
    for (const id of ids) {
      const st = this.states.get(id)
      if (!st) continue
      if (isStateAlive(st)) put.push(unflattenRecord(id, st.values))
      else remove.push(id)
    }
    return { put, remove }
  }

  /** Every live record (used to build the store for a late joiner). */
  getRecords(): AnyRecord[] {
    return this.materialize(this.states.keys()).put
  }

  /** The whole replica, for the wire or for disk. `{ legacy: true }` writes real `null` fields the protocol v1 way. */
  getState(enc: StateEncoding = {}): SyncDocState {
    const records: SyncDocState['records'] = {}
    for (const [id, st] of this.states) {
      const r: SyncDocState['records'][string] = { values: { ...st.values }, stamps: { ...st.stamps }, create: st.create, deleted: st.deleted }
      if (enc.seen && st.seen !== undefined) r.deletedSeen = st.seen
      records[id] = r
    }
    const out = { records, clock: this.clock }
    return enc.legacy ? toLegacyState(out) : out
  }

  /**
   * Merge a full state (initial sync). Returns the changes to apply locally. `trustSeen` reads each record's `deletedSeen`
   * (only for a snapshot this server wrote itself: from a peer it would let anyone age tombstones out early).
   */
  mergeState(state: SyncDocState, opts: { trustSeen?: boolean } = {}): { put: AnyRecord[]; remove: string[] } {
    return this.materialize(this.applyState(state, opts))
  }

  /** `mergeState`, answering only the ids it changed (see `applyOps`). @internal */
  applyState(state: SyncDocState, opts: { trustSeen?: boolean } = {}): Set<string> {
    const records = state && typeof state.records === 'object' && state.records ? state.records : {}
    if (Number.isSafeInteger(state?.clock) && state.clock >= 0 && state.clock < MAX_CLOCK && state.clock > this.clock) this.clock = state.clock
    const touched = new Set<string>()
    for (const [id, r] of Object.entries(records)) {
      if (!r || typeof r !== 'object' || !r.values || !r.stamps || typeof r.values !== 'object' || typeof r.stamps !== 'object') continue
      if (this.applyFields(id, r.create || undefined, r.values, r.stamps)) touched.add(id)
      if (r.deleted && this.applyDelete(id, r.deleted)) touched.add(id)
    }
    if (opts.trustSeen) {
      const now = this.now()
      for (const [id, r] of Object.entries(records)) {
        const st = this.states.get(id)
        if (st && st.seen !== undefined && r && Number.isFinite(r.deletedSeen) && r.deletedSeen! <= now) st.seen = Math.min(st.seen, r.deletedSeen!)
      }
    }
    return touched
  }

  /** Drop tombstones older than the given clock. */
  compact(beforeClock: number) {
    for (const [id, st] of this.states) if (!this.isAlive(id) && st.deleted && st.deleted.c < beforeClock) this.states.delete(id)
  }

  /**
   * Forget records whose deletion this replica first saw more than `ttlMs` ago; returns how many. Live records are never
   * touched. A tombstone is what stops a stale copy of a deleted record from coming back, so the trade-off is: a client that
   * was offline longer than the TTL, and still holds the record, brings it back to life when it reconnects. Only the server
   * should do this (it keeps the merged replica); a replica that forgets a tombstone can no longer refuse the old record.
   */
  compactTombstones(ttlMs: number, now: number = this.now()): number {
    if (!(ttlMs >= 0)) return 0
    let dropped = 0
    for (const [id, st] of this.states) {
      if (st.deleted && st.seen !== undefined && now - st.seen > ttlMs && !this.isAlive(id)) {
        this.states.delete(id)
        dropped++
      }
    }
    return dropped
  }
}
