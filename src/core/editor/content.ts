import type { AnyRecord, AssetRecord, BindingRecord, ShapeRecord } from '../store/records'
import { isShallow } from '../store/diff'
import { createId } from '../utils/id'

export const CONTENT_VERSION = 1

/** Portable slice of a document (clipboard, duplicate, library items). */
export interface CanvasFlowContent {
  kind: 'canvasflow/content'
  version: number
  shapes: ShapeRecord[]
  bindings: BindingRecord[]
  assets: AssetRecord[]
}

export function isCanvasFlowContent(v: unknown): v is CanvasFlowContent {
  return !!v && typeof v === 'object' && (v as { kind?: string }).kind === 'canvasflow/content' && Array.isArray((v as { shapes?: unknown }).shapes)
}

function clone<T>(v: T): T {
  const sc = (globalThis as { structuredClone?: <X>(x: X) => X }).structuredClone
  return typeof sc === 'function' ? sc(v) : JSON.parse(JSON.stringify(v))
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d)

/**
 * Fresh ids for shapes, groups and bindings so content can be inserted any number of times.
 * Pasted content is untrusted: malformed entries are dropped, record kinds are forced, and parent cycles are cut.
 */
export function remapContent(content: CanvasFlowContent, pageId: string): { shapes: ShapeRecord[]; bindings: BindingRecord[] } {
  const ids = new Map<string, string>()
  const groups = new Map<string, string>()
  const source: ShapeRecord[] = []
  for (const s of Array.isArray(content.shapes) ? content.shapes : []) {
    if (!isObject(s) || typeof s.id !== 'string' || typeof s.type !== 'string' || ids.has(s.id) || !isShallow(s)) continue
    ids.set(s.id, createId('shape'))
    source.push(s as unknown as ShapeRecord)
  }
  const shapes = source.map((s) => {
    const c = clone(s) as ShapeRecord
    c.id = ids.get(s.id)!
    c.typeName = 'shape'
    c.pageId = pageId
    c.parentId = (typeof s.parentId === 'string' && ids.get(s.parentId)) || pageId
    c.groupIds = (Array.isArray(s.groupIds) ? s.groupIds : [])
      .filter((g) => typeof g === 'string')
      .map((g) => {
        if (!groups.has(g)) groups.set(g, createId('group'))
        return groups.get(g)!
      })
    if (!isObject(c.props)) c.props = {}
    // Geometry and flags arrive from outside: a string x would turn `x + dx` into text, NaN would poison bounds.
    c.x = num(c.x, 0)
    c.y = num(c.y, 0)
    c.rotation = num(c.rotation, 0)
    c.opacity = Math.min(1, Math.max(0, num(c.opacity, 1)))
    c.locked = c.locked === true
    c.hidden = c.hidden === true
    if (!isObject(c.meta)) c.meta = {}
    return c
  })
  // A shape that is (indirectly) its own parent would never be reachable from the page; hang it on the page.
  const byId = new Map(shapes.map((s) => [s.id, s]))
  const order = new Map(shapes.map((s, i) => [s, i]))
  // The walk each shape was last seen on: one that meets an earlier walk ends there, so a deep nest is walked once, not once per shape.
  const seen = new Map<ShapeRecord, ShapeRecord>()
  for (const s of shapes) {
    let cur: ShapeRecord | undefined = s
    while (cur && !seen.has(cur)) {
      seen.set(cur, s)
      cur = byId.get(cur.parentId)
    }
    if (!cur || seen.get(cur) !== s) continue
    // A loop: cut it at its first shape in the list.
    let first = cur
    for (let p = byId.get(cur.parentId)!; p !== cur; p = byId.get(p.parentId)!) if (order.get(p)! < order.get(first)!) first = p
    first.parentId = pageId
  }
  const bindings = (Array.isArray(content.bindings) ? content.bindings : [])
    .filter(
      (b) =>
        isObject(b) && typeof b.type === 'string' && isObject(b.props) && (b.type !== 'arrow' || b.props.terminal === 'start' || b.props.terminal === 'end') && typeof b.fromId === 'string' && typeof b.toId === 'string' && ids.has(b.fromId) && ids.has(b.toId) && isShallow(b),
    )
    .map((b) => {
      const c = clone(b) as BindingRecord
      // An arrow binding is read as `props.terminal` and `props.anchor.x`: anything else would throw on every arrow update.
      if (c.type === 'arrow') {
        const p = c.props as Record<string, unknown>
        const a = isObject(p.anchor) ? p.anchor : {}
        c.props = { ...p, anchor: { x: num(a.x, 0.5), y: num(a.y, 0.5) }, isPrecise: p.isPrecise === true }
      }
      return { ...c, typeName: 'binding' as const, id: createId('binding'), fromId: ids.get(b.fromId)!, toId: ids.get(b.toId)!, meta: isObject(c.meta) ? c.meta : {} } as BindingRecord
    })
  return { shapes, bindings }
}

/**
 * A shape record from outside (a collaborator, a saved file) made safe for the editor: every base field has the kind the editor
 * reads it as (a string `x` would make `x + dx` text, a non-object `props` would throw in every shape util). Valid `props`
 * and `meta` objects keep their identity, so render caches keyed on them still hit.
 */
export function sanitizeShapeRecord(s: ShapeRecord): ShapeRecord {
  return {
    ...s,
    type: str(s.type, '__invalid__'),
    pageId: str(s.pageId, ''),
    parentId: str(s.parentId, str(s.pageId, '')),
    index: str(s.index, 'a1'),
    x: num(s.x, 0),
    y: num(s.y, 0),
    rotation: num(s.rotation, 0),
    opacity: Math.min(1, Math.max(0, num(s.opacity, 1))),
    locked: s.locked === true,
    hidden: s.hidden === true,
    groupIds: Array.isArray(s.groupIds) ? s.groupIds.filter((g) => typeof g === 'string') : [],
    props: isObject(s.props) ? s.props : {},
    meta: isObject(s.meta) ? s.meta : {},
  } as ShapeRecord
}

/**
 * A page, binding, asset or document record from a peer made safe to store, or `null` when it is not a record at all (no id, no
 * kind). Every field the app reads has the kind it is read as; a record that already does is returned as it is. A kind this
 * version does not know (a newer client, a plugin) is kept untouched.
 */
export function sanitizeRemoteRecord(r: unknown): AnyRecord | null {
  if (!isObject(r) || typeof r.id !== 'string' || !r.id || typeof r.typeName !== 'string' || !r.typeName) return null
  const obj = (v: unknown) => (isObject(v) ? v : {})
  const same = (out: Record<string, unknown>) => Object.keys(out).every((k) => out[k] === r[k]) ? (r as unknown as AnyRecord) : (out as unknown as AnyRecord)
  switch (r.typeName) {
    case 'page':
      return same({ ...r, name: str(r.name, 'Page'), index: str(r.index, 'a0'), background: str(r.background, ''), meta: obj(r.meta) })
    case 'binding':
      // A binding names two shapes; without both it binds nothing.
      if (typeof r.fromId !== 'string' || typeof r.toId !== 'string') return null
      return same({ ...r, type: str(r.type, ''), props: obj(r.props), meta: obj(r.meta) })
    case 'asset':
      return same({ ...r, type: str(r.type, 'file'), props: obj(r.props), meta: obj(r.meta) })
    case 'document':
      return same({ ...r, name: str(r.name, 'Untitled'), gridSize: typeof r.gridSize === 'number' && Number.isFinite(r.gridSize) && r.gridSize > 0 ? r.gridSize : 20, meta: obj(r.meta) })
    default:
      return r as unknown as AnyRecord
  }
}

/**
 * The assets of pasted content, kept to what an asset is: entries that are not objects, have no string id, or carry no
 * props object are dropped, and the record kind is forced (a list of "assets" must not be a way to write pages or shapes).
 */
export function cleanAssets(assets: unknown): AssetRecord[] {
  const out: AssetRecord[] = []
  for (const a of Array.isArray(assets) ? assets : []) {
    if (!isObject(a) || typeof a.id !== 'string' || !isObject(a.props) || !isShallow(a)) continue
    out.push({ ...(clone(a) as unknown as AssetRecord), typeName: 'asset', meta: isObject(a.meta) ? (a.meta as AssetRecord['meta']) : {} })
  }
  return out
}

/**
 * Props from outside (a paste, a file) made safe to hand to a shape util: anything that is not a plain object becomes
 * `{}`, then every default prop the content lacks, or holds as the wrong kind of value (a string where a number is
 * expected, `NaN`, `null`), takes the util's default. Props the defaults do not know are kept (newer versions, plugins).
 */
export function fillShapeProps(props: unknown, defaults: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = isObject(props) ? { ...props } : {}
  for (const [k, d] of Object.entries(defaults)) {
    const v = out[k]
    const kind = typeof d
    const ok = v !== undefined && v !== null && (kind === 'string' || kind === 'boolean' ? typeof v === kind : kind === 'number' ? typeof v === 'number' && Number.isFinite(v) : Array.isArray(d) ? Array.isArray(v) : kind !== 'object' || typeof v === 'object')
    if (!ok) out[k] = Array.isArray(d) ? d.slice() : d && typeof d === 'object' ? clone(d) : d
  }
  return out
}

export function serializeContent(content: CanvasFlowContent): string {
  return JSON.stringify(content)
}

export function parseContent(text: string): CanvasFlowContent | null {
  try {
    const v = JSON.parse(text)
    if (!isCanvasFlowContent(v)) return null
    // Older or hand-written content may omit the optional lists.
    return { ...v, bindings: Array.isArray(v.bindings) ? v.bindings : [], assets: Array.isArray(v.assets) ? v.assets : [] }
  } catch {
    return null
  }
}
