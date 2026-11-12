import type { AnyRecord } from '../store/records'

export const SCHEMA_VERSION = 2

export interface CanvasFlowSnapshot {
  schemaVersion: number
  records: AnyRecord[]
}

export interface CanvasFlowFile {
  type: 'canvasflow'
  version: number
  source?: string
  snapshot: CanvasFlowSnapshot
}

export type Migration = (records: AnyRecord[]) => AnyRecord[]

/** Ordered migrations: index i upgrades version i → i + 1. */
const migrations: Migration[] = [
  // v0 → v1: ensure shape fields introduced in 3.0 exist.
  (records) =>
    records.map((r) => {
      if (r?.typeName !== 'shape') return r
      const s = r as unknown as Record<string, unknown>
      return {
        ...{ hidden: false, locked: false, groupIds: [], meta: {}, opacity: 1, rotation: 0 },
        ...s,
      } as unknown as AnyRecord
    }),
  // v1 → v2: arrows and lines are multi-point (`mid`, `arrowKind`, line ends).
  (records) =>
    records.map((r) => {
      if (r?.typeName !== 'shape') return r
      const shape = r as unknown as { type: string; props: Record<string, unknown> }
      const props = shape.props && typeof shape.props === 'object' ? shape.props : {}
      if (shape.type === 'line') {
        const { spline, ...rest } = props
        return { ...shape, props: { arrowheadStart: 'none', arrowheadEnd: 'none', ...rest, arrowKind: rest.arrowKind ?? (spline === 'smooth' ? 'curved' : 'straight') } } as unknown as AnyRecord
      }
      if (shape.type !== 'arrow') return r
      const { kind, bend, ...rest } = props as { kind?: string; bend?: number } & Record<string, unknown>
      const start = rest.start as { x: number; y: number }
      const end = rest.end as { x: number; y: number }
      let mid = Array.isArray(rest.mid) ? (rest.mid as unknown[]) : []
      let arrowKind = (rest.arrowKind as string | undefined) ?? kind ?? 'straight'
      // A bent arrow becomes a curved arrow with one middle point where the old bend handle was. A snapshot is untrusted: with
      // anything but finite numbers there is no handle to place, and NaN must not become a coordinate.
      const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
      if (!mid.length && start && end && num(bend) && num(start.x) && num(start.y) && num(end.x) && num(end.y) && Math.abs(bend) > 0.5 && arrowKind !== 'elbow') {
        const dx = end.x - start.x
        const dy = end.y - start.y
        const len = Math.hypot(dx, dy) || 1
        mid = [{ x: (start.x + end.x) / 2 + (dy / len) * bend, y: (start.y + end.y) / 2 - (dx / len) * bend }]
        arrowKind = 'curved'
      }
      return { ...shape, props: { ...rest, mid, arrowKind } } as unknown as AnyRecord
    }),
]

const extra: Migration[] = []

/**
 * Register an app-level migration that runs after the built-in ones.
 *
 * Snapshots carry only the engine's `schemaVersion`, so an app migration cannot be version-gated and
 * runs on EVERY load of a snapshot that is not newer than this build. It must therefore be idempotent
 * (running it on already-migrated records changes nothing). Registering the same function twice is a
 * no-op (HMR, double init). A migration that throws is skipped and logged; the load still succeeds.
 * Returns an unregister function.
 */
export function registerMigration(m: Migration): () => void {
  if (!extra.includes(m)) extra.push(m)
  return () => {
    const i = extra.indexOf(m)
    if (i >= 0) extra.splice(i, 1)
  }
}

/**
 * Bring a snapshot to the current schema.
 *
 * A snapshot from a NEWER build (`schemaVersion > SCHEMA_VERSION`) is returned with its version and
 * records untouched: we cannot know what changed, so we neither run migrations over it nor claim it is
 * current. `Editor.loadSnapshot` remembers that version, opens the board read-only (an edit made here would be saved
 * under the newer label) and `getSnapshot` writes the version back, so re-saving never downgrades it.
 */
export function migrateSnapshot(snapshot: CanvasFlowSnapshot): CanvasFlowSnapshot {
  let records = Array.isArray(snapshot?.records) ? snapshot.records.slice() : []
  // Documents from disk or the network are untrusted: anything that is not a version number counts as the oldest.
  const v0 = snapshot?.schemaVersion
  const from = typeof v0 === 'number' && Number.isFinite(v0) ? Math.max(0, Math.floor(v0)) : 0
  if (from > SCHEMA_VERSION) {
    console.warn(`[canvasflow] Snapshot version ${from} is newer than ${SCHEMA_VERSION}; loading best effort and keeping its version.`)
    return { schemaVersion: from, records }
  }
  for (let v = from; v < SCHEMA_VERSION; v++) records = migrations[v]!(records)
  for (const m of extra.slice()) {
    try {
      const next = m(records)
      // Whatever an app migration hands back must still be a list of records, or the next step (and the load) would break on it.
      if (Array.isArray(next)) records = next
      else console.error('[canvasflow] app migration returned a non-array; skipped')
    } catch (err) {
      console.error('[canvasflow] app migration threw; skipped', err)
    }
  }
  return { schemaVersion: SCHEMA_VERSION, records }
}

export function toFile(snapshot: CanvasFlowSnapshot, source = 'canvasflow'): CanvasFlowFile {
  // Keep a newer build's version (see migrateSnapshot) instead of relabeling its data as ours.
  return { type: 'canvasflow', version: Math.max(SCHEMA_VERSION, Number.isFinite(snapshot?.schemaVersion) ? snapshot.schemaVersion : 0), source, snapshot }
}

export function parseFile(text: string): CanvasFlowSnapshot | null {
  try {
    const v = JSON.parse(text)
    if (v?.type === 'canvasflow' && v.snapshot && typeof v.snapshot === 'object') return v.snapshot as CanvasFlowSnapshot
    if (Array.isArray(v?.records)) return v as CanvasFlowSnapshot
    return null
  } catch {
    return null
  }
}
