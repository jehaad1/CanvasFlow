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

/** Diffs are plain objects keyed by record id: an id such as `constructor` must not read as a record that is already in them. */
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** Fold `next` into `into` (mutates `into`). The result is the net change of both, in order. */
export function squashInto<R extends BaseRecord>(into: RecordsDiff<R>, next: RecordsDiff<R>): RecordsDiff<R> {
  for (const id in next.added) {
    const rec = next.added[id]!
    if (own(into.removed, id)) {
      const was = into.removed[id]!
      delete into.removed[id]
      if (was !== rec) into.updated[id] = [was, rec]
    } else {
      into.added[id] = rec
    }
  }
  for (const id in next.updated) {
    const [from, to] = next.updated[id]!
    if (own(into.added, id)) into.added[id] = to
    else if (own(into.updated, id)) {
      const orig = into.updated[id]![0]
      if (orig === to) delete into.updated[id]
      else into.updated[id] = [orig, to]
    } else into.updated[id] = [from, to]
  }
  for (const id in next.removed) {
    const rec = next.removed[id]!
    if (own(into.added, id)) delete into.added[id]
    else if (own(into.updated, id)) {
      into.removed[id] = into.updated[id]![0]
      delete into.updated[id]
    } else into.removed[id] = rec
  }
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
 * Does a JSON-ish value nest at most `max` levels? Iterative, so a hostile value cannot overflow the stack of the check
 * itself. Values deeper than this would overflow `deepEqual`, `JSON.stringify` (saving, syncing) and clones later on.
 */
export function isShallow(value: unknown, max = MAX_VALUE_DEPTH): boolean {
  if (!value || typeof value !== 'object') return true
  const stack: { v: object; d: number }[] = [{ v: value, d: 1 }]
  while (stack.length) {
    const { v, d } = stack.pop()!
    if (d > max) return false
    for (const k in v) {
      const c = (v as Record<string, unknown>)[k]
      if (c && typeof c === 'object') stack.push({ v: c, d: d + 1 })
    }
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
  const ka = Object.keys(a as object)
  const kb = Object.keys(b as object)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  return true
}

/**
 * Re-apply the change from `from` → `to` on top of `current`, touching only the fields that changed
 * (props are merged key by key). Used by undo/redo so a collaborator's concurrent edits to other fields
 * survive your undo.
 */
export function rebaseUpdate<R extends BaseRecord>(current: R, from: R, to: R): R {
  const out: Record<string, unknown> = { ...(current as unknown as Record<string, unknown>) }
  const f = from as unknown as Record<string, unknown>
  const t = to as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(f), ...Object.keys(t)])
  for (const k of keys) {
    if (deepEqual(f[k], t[k])) continue
    const fv = f[k]
    const tv = t[k]
    if ((k === 'props' || k === 'meta') && fv && tv && typeof fv === 'object' && typeof tv === 'object') {
      const merged: Record<string, unknown> = { ...((out[k] as object) ?? {}) }
      const pk = new Set([...Object.keys(fv), ...Object.keys(tv)])
      for (const p of pk) {
        const a = (fv as Record<string, unknown>)[p]
        const b = (tv as Record<string, unknown>)[p]
        if (deepEqual(a, b)) continue
        if (b === undefined) delete merged[p]
        else merged[p] = b
      }
      out[k] = merged
    } else if (tv === undefined) delete out[k]
    else out[k] = tv
  }
  return out as unknown as R
}
