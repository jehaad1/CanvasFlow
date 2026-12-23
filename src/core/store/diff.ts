import { own } from '../utils/own'
import type { BaseRecord } from './records'

export interface RecordsDiff<R extends BaseRecord = BaseRecord> {
  added: Record<string, R>
  updated: Record<string, [from: R, to: R]>
  removed: Record<string, R>
}

export function emptyDiff<R extends BaseRecord = BaseRecord>(): RecordsDiff<R> {
  return { added: {}, updated: {}, removed: {} }
}

export function isDiffEmpty(d: RecordsDiff): boolean {
  for (const _ in d.added) return false
  for (const _ in d.updated) return false
  for (const _ in d.removed) return false
  return true
}

/** Fold one added record into `into` (mutates `into`). Like the two below, returns how many records the diff grew by: 1, 0 or -1. */
export function addInto<R extends BaseRecord>(into: RecordsDiff<R>, id: string, rec: R): number {
  if (own(into.removed, id)) {
    const was = into.removed[id]!
    delete into.removed[id]
    if (was === rec) return -1
    into.updated[id] = [was, rec]
    return 0
  }
  const grew = own(into.added, id) ? 0 : 1
  into.added[id] = rec
  return grew
}

/** Fold one updated record into `into` (mutates `into`). */
export function updateInto<R extends BaseRecord>(into: RecordsDiff<R>, id: string, from: R, to: R): number {
  if (own(into.added, id)) into.added[id] = to
  else if (own(into.updated, id)) {
    const orig = into.updated[id]![0]
    if (orig === to) {
      delete into.updated[id]
      return -1
    }
    into.updated[id] = [orig, to]
  } else {
    into.updated[id] = [from, to]
    return 1
  }
  return 0
}

/** Fold one removed record into `into` (mutates `into`). */
export function removeInto<R extends BaseRecord>(into: RecordsDiff<R>, id: string, rec: R): number {
  if (own(into.added, id)) {
    delete into.added[id]
    return -1
  }
  const known = own(into.updated, id)
  into.removed[id] = known ? into.updated[id]![0] : rec
  if (!known) return 1
  delete into.updated[id]
  return 0
}

/** Fold `next` into `into` (mutates `into`). The result is the net change of both, in order. */
export function squashInto<R extends BaseRecord>(into: RecordsDiff<R>, next: RecordsDiff<R>): RecordsDiff<R> {
  for (const id in next.added) addInto(into, id, next.added[id]!)
  for (const id in next.updated) {
    const u = next.updated[id]!
    updateInto(into, id, u[0], u[1])
  }
  for (const id in next.removed) removeInto(into, id, next.removed[id]!)
  return into
}

export function squashDiffs<R extends BaseRecord>(diffs: RecordsDiff<R>[]): RecordsDiff<R> {
  const out = emptyDiff<R>()
  for (const d of diffs) squashInto(out, d)
  return out
}

export function invertDiff<R extends BaseRecord>(d: RecordsDiff<R>): RecordsDiff<R> {
  const out = emptyDiff<R>()
  for (const id in d.added) out.removed[id] = d.added[id]!
  for (const id in d.removed) out.added[id] = d.removed[id]!
  for (const id in d.updated) {
    const [from, to] = d.updated[id]!
    out.updated[id] = [to, from]
  }
  return out
}

export function cloneDiff<R extends BaseRecord>(d: RecordsDiff<R>): RecordsDiff<R> {
  return { added: { ...d.added }, updated: { ...d.updated }, removed: { ...d.removed } }
}

export function diffIds(d: RecordsDiff): Set<string> {
  const s = new Set<string>()
  for (const id in d.added) s.add(id)
  for (const id in d.updated) s.add(id)
  for (const id in d.removed) s.add(id)
  return s
}

/** The deepest a value out of a document or off the wire may nest. Real records stay under ten levels. */
export const MAX_VALUE_DEPTH = 64

/**
 * Does a JSON-ish value nest at most `max` levels? Depth is bounded by `max` (64), so recursion never
 * overflows the stack and allocates nothing. Values deeper than this would overflow `deepEqual`,
 * `JSON.stringify` (saving, syncing) and clones later on.
 */
export function isShallow(value: unknown, max = MAX_VALUE_DEPTH): boolean {
  if (!value || typeof value !== 'object') return true
  if (max < 1) return false
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const c = value[i]
      if (c && typeof c === 'object' && !isShallow(c, max - 1)) return false
    }
    return true
  }
  for (const k in value) {
    const c = (value as Record<string, unknown>)[k]
    if (c && typeof c === 'object' && !isShallow(c, max - 1)) return false
  }
  return true
}

/** Structural equality for JSON-ish values. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a !== a && b !== b) return true // NaN
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  let countA = 0
  for (const k in ao) {
    if (!own(ao, k)) continue
    countA++
    if (!own(bo, k) || !deepEqual(ao[k], bo[k])) return false
  }
  let countB = 0
  for (const k in bo) if (own(bo, k)) countB++
  return countA === countB
}

/**
 * Re-apply the change from `from` → `to` on top of `current`, touching only the fields that changed
 * (props are merged key by key). Used by undo/redo so a collaborator's concurrent edits to other fields
 * survive your undo.
 */
export function rebaseUpdate<R extends BaseRecord>(current: R, from: R, to: R): R {
  if (current === from) return to
  const out: Record<string, unknown> = { ...(current as unknown as Record<string, unknown>) }
  const f = from as unknown as Record<string, unknown>
  const t = to as unknown as Record<string, unknown>
  const applyKey = (k: string) => {
    if (k === '__proto__') return
    const fv = f[k]
    const tv = t[k]
    if (fv === tv || deepEqual(fv, tv)) return
    if ((k === 'props' || k === 'meta') && fv && tv && typeof fv === 'object' && typeof tv === 'object') {
      const fObj = fv as Record<string, unknown>
      const tObj = tv as Record<string, unknown>
      const merged: Record<string, unknown> = { ...((out[k] as object) ?? {}) }
      const applyProp = (p: string) => {
        if (p === '__proto__') return
        const a = fObj[p]
        const b = tObj[p]
        if (a === b || deepEqual(a, b)) return
        if (b === undefined) delete merged[p]
        else merged[p] = b
      }
      for (const p in fObj) if (own(fObj, p)) applyProp(p)
      for (const p in tObj) if (own(tObj, p) && !own(fObj, p)) applyProp(p)
      out[k] = merged
    } else if (tv === undefined) delete out[k]
    else out[k] = tv
  }
  for (const k in f) if (own(f, k)) applyKey(k)
  for (const k in t) if (own(t, k) && !own(f, k)) applyKey(k)
  return out as unknown as R
}
