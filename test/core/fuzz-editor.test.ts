/**
 * Seeded, model-based fuzzer for the core Editor.
 *
 * Every seed builds a fresh editor and applies a random sequence of operations (API calls, tool gestures, keyboard,
 * remote changes, snapshots, undo/redo). After EVERY operation a set of invariants is checked; a violation throws an
 * error that names the seed and prints the operation log, so `FUZZ_SEED=<n> npx vitest run test/core/fuzz-editor` replays it.
 *
 * Environment: FUZZ_SEEDS (default 500), FUZZ_BASE (first seed, default 1), FUZZ_OPS (default 60), FUZZ_SEED (one seed).
 */
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TestEditor } from './helpers'
import type { Editor } from '../../src/core/editor/Editor'
import type { BindingRecord, PageRecord, ShapeRecord } from '../../src/core/store/records'
import type { CanvasFlowSnapshot } from '../../src/core/editor/migrations'
import { STYLE_DEFINITIONS } from '../../src/core/styles'
import type { StyleKey } from '../../src/core/styles'
import { GEO_KINDS } from '../../src/core/shapes/GeoShape'
import { compareIndex, indexBetween } from '../../src/core/utils/fractional-index'
import { Box } from '../../src/core/math/box'
import { exportToSvgString } from '../../src/core/render/export'
import { createSpecFromShapes, ensureSpecAsset } from '../../src/core/plugins'
import type { ShapeSpec } from '../../src/core/shapes/SpecShape'

// ---------------------------------------------------------------------------------------------------------------------
// PRNG

class Rng {
  private s: number
  constructor(seed: number) {
    this.s = seed >>> 0
  }
  next(): number {
    // mulberry32
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(n: number): number {
    return Math.floor(this.next() * n)
  }
  range(a: number, b: number): number {
    return a + this.next() * (b - a)
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)]!
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Violations

if (process.env.FUZZ_FRAMES) Error.stackTraceLimit = Number(process.env.FUZZ_FRAMES)
class Violation extends Error {}

const TEXTS = ['', 'hello', 'a long line of text that wraps around a few times when measured', 'مرحبا بالعالم', 'x\ny\nz', '   ', '‮‏?', '😀😀', 'line1\r\nline2']
const HOSTILE = [NaN, Infinity, -Infinity, -5, 0, 1e308, -1e308, 1e15, undefined, 1e-9, 5e-324, -0]

type AnyShape = ShapeRecord & { props: Record<string, any> }

interface Ctx {
  seed: number
  T: TestEditor
  e: Editor
  r: Rng
  log: string[]
  /** Records right after the last history reset (start, clearHistory, loadSnapshot): what undoing everything must reach. */
  baseline: ReturnType<Editor['getSnapshot']>['records']
  /** A remote change was applied since the baseline: undo/redo equality is not promised any more. */
  remoted: boolean
  /** A remote change was applied at any point: two peers may legitimately pick the same sibling index. */
  remoteEver: boolean
  snapshots: CanvasFlowSnapshot[]
  big: boolean
}

// ---------------------------------------------------------------------------------------------------------------------
// Stable serialization (records compared ignoring key order, keeping NaN/undefined distinguishable)

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, val) => {
    if (typeof val === 'number' && !Number.isFinite(val)) return `#${val}`
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const o: Record<string, unknown> = {}
      for (const k of Object.keys(val).sort()) o[k] = (val as Record<string, unknown>)[k]
      return o
    }
    return val
  })
}

function recordMap(records: readonly { id: string }[]): Map<string, string> {
  return new Map(records.map((r) => [r.id, stable(r)]))
}

function firstDifference(a: readonly { id: string }[], b: readonly { id: string }[]): string | null {
  const A = recordMap(a)
  const B = recordMap(b)
  for (const [id, s] of A) {
    if (!B.has(id)) return `record ${id} missing on the right: ${s.slice(0, 300)}`
    if (B.get(id) !== s) {
      const t = B.get(id)!
      let i = 0
      while (i < s.length && s[i] === t[i]) i++
      return `record ${id} differs at offset ${i}:\n  left  ...${s.slice(Math.max(0, i - 80), i + 160)}\n  right ...${t.slice(Math.max(0, i - 80), i + 160)}`
    }
  }
  for (const [id, s] of B) if (!A.has(id)) return `record ${id} missing on the left: ${s.slice(0, 300)}`
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// Random value helpers

const num = (c: Ctx, lo = -400, hi = 1400) => c.r.range(lo, hi)
const hostileNum = (c: Ctx): number => c.r.pick(HOSTILE) as number
/** Mostly sane, sometimes hostile. */
const anyNum = (c: Ctx, lo = -400, hi = 1400, p = 0.12): number => (c.r.chance(p) ? hostileNum(c) : num(c, lo, hi))
const size = (c: Ctx) => (c.r.chance(0.1) ? c.r.pick([0, -10, 1e-6, 1e7, NaN, Infinity]) : c.r.range(5, 400))

function pageShapes(c: Ctx): ShapeRecord[] {
  return c.e.getCurrentPageShapes()
}
function allShapes(c: Ctx): ShapeRecord[] {
  return Array.from(c.e.store.ofType<ShapeRecord>('shape').values())
}
function pickId(c: Ctx): string {
  const on = pageShapes(c)
  const all = allShapes(c)
  const p = c.r.next()
  if (on.length && p < 0.88) return c.r.pick(on).id
  if (all.length && p < 0.95) return c.r.pick(all).id
  return `bogus_${c.r.int(5)}`
}
function pickIds(c: Ctx, max = 5): string[] {
  const n = c.r.int(max + 1)
  const out: string[] = []
  for (let i = 0; i < n; i++) out.push(pickId(c))
  if (c.r.chance(0.1)) out.push(...out.slice(0, 2)) // duplicates
  return out
}
function pickSelectionish(c: Ctx): string[] {
  return c.r.chance(0.5) ? c.e.getSelectedIds().slice() : pickIds(c)
}
function frames(c: Ctx): ShapeRecord[] {
  return allShapes(c).filter((s) => s.type === 'frame')
}
function pickPageId(c: Ctx): string {
  const pages = c.e.getPages()
  return c.r.chance(0.05) ? 'page_bogus' : c.r.pick(pages).id
}
function pickParent(c: Ctx): string {
  const fr = frames(c)
  const p = c.r.next()
  if (fr.length && p < 0.55) return c.r.pick(fr).id
  if (p < 0.8) return c.e.currentPageId
  if (p < 0.9) return pickPageId(c)
  return pickId(c)
}
function modifiers(c: Ctx) {
  return { shift: c.r.chance(0.15), alt: c.r.chance(0.1), ctrl: c.r.chance(0.08), meta: c.r.chance(0.08) }
}
function screenPoint(c: Ctx): [number, number] {
  const on = pageShapes(c)
  if (on.length && c.r.chance(0.7)) {
    const s = c.r.pick(on)
    const b = c.e.getShapePageBounds(s)
    if (b && Number.isFinite(b.x + b.y + b.w + b.h)) {
      const p = c.e.pageToScreen({ x: b.x + c.r.range(-10, b.w + 10), y: b.y + c.r.range(-10, b.h + 10) })
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) return [p.x, p.y]
    }
  }
  return [c.r.range(-50, 1050), c.r.range(-50, 850)]
}

// ---------------------------------------------------------------------------------------------------------------------
// Shape generation

function randomProps(c: Ctx, type: string): Record<string, any> {
  const r = c.r
  const props: Record<string, any> = {}
  switch (type) {
    case 'geo':
      props.geo = r.pick(GEO_KINDS)
      props.w = size(c)
      props.h = size(c)
      if (r.chance(0.3)) props.text = r.pick(TEXTS)
      if (r.chance(0.3)) props.fill = r.pick(['none', 'semi', 'solid', 'hachure', 'dots'])
      break
    case 'note':
      if (r.chance(0.5)) props.text = r.pick(TEXTS)
      break
    case 'text':
      props.text = r.pick(TEXTS)
      props.autoSize = r.chance(0.5)
      if (!props.autoSize) props.w = size(c)
      break
    case 'draw':
    case 'highlight': {
      const n = r.int(30)
      const pts = []
      for (let i = 0; i < n; i++) pts.push({ x: r.range(-50, 300), y: r.range(-50, 300), z: r.next() })
      props.points = pts
      props.isComplete = r.chance(0.7)
      if (type === 'draw') props.isClosed = r.chance(0.2)
      break
    }
    case 'line': {
      const n = 2 + r.int(4)
      const pts = []
      for (let i = 0; i < n; i++) pts.push({ x: r.range(-100, 300), y: r.range(-100, 300) })
      props.points = pts
      props.arrowKind = r.pick(['straight', 'curved'])
      break
    }
    case 'arrow':
      props.start = { x: r.range(-100, 600), y: r.range(-100, 600) }
      props.end = { x: r.range(-100, 600), y: r.range(-100, 600) }
      props.arrowKind = r.pick(['straight', 'curved', 'elbow'])
      if (r.chance(0.4)) props.mid = [{ x: r.range(0, 300), y: r.range(0, 300) }]
      if (r.chance(0.3)) props.text = r.pick(TEXTS)
      break
    case 'frame':
      props.w = size(c)
      props.h = size(c)
      if (r.chance(0.4)) props.name = r.pick(TEXTS)
      break
    case 'image':
    case 'embed':
      props.w = size(c)
      props.h = size(c)
      break
    case 'spec':
      props.w = size(c)
      props.h = size(c)
      break
  }
  return props
}

/** Order keys a peer or a file may carry: wrong kind, trailing zero, out-of-range head, lookalikes of valid keys. */
const BAD_INDEXES = ['', 'a0', 'A', 'zz', '!!', 'a 1', 'a10', 'a', 'Zz', 'a1', 'a1V', '\u0000', 'é']

const SHAPE_TYPES = ['geo', 'geo', 'geo', 'text', 'note', 'draw', 'highlight', 'line', 'arrow', 'arrow', 'frame', 'frame', 'image', 'embed', 'spec']

function randomPartial(c: Ctx, forceType?: string): Record<string, any> & { type: string } {
  const type = forceType ?? c.r.pick(SHAPE_TYPES)
  const p: Record<string, any> & { type: string } = { type, x: anyNum(c, -300, 1200, 0.04), y: anyNum(c, -300, 1000, 0.04), props: randomProps(c, type) }
  if (c.r.chance(0.2)) p.rotation = anyNum(c, -7, 7, 0.1)
  if (c.r.chance(0.1)) p.opacity = anyNum(c, 0, 1, 0.3)
  if (c.r.chance(0.08)) p.locked = true
  if (c.r.chance(0.05)) p.hidden = true
  if (c.r.chance(0.3)) p.parentId = pickParent(c)
  if (c.r.chance(0.04)) p.pageId = pickPageId(c)
  if (c.r.chance(0.03)) {
    p.index = c.r.pick(BAD_INDEXES)
    c.remoteEver = true // explicit keys may collide or be malformed: sibling keys are no longer unique
  }
  return p
}

// ---------------------------------------------------------------------------------------------------------------------
// Operations

interface Op {
  name: string
  weight: number
  /** Read-only editors must not change any shape through this op. */
  user?: boolean
  run(c: Ctx): void
}

const TOOL_IDS = [
  'select', 'select', 'select', 'select', 'hand', 'draw', 'highlight', 'eraser', 'laser', 'arrow', 'line', 'text', 'note', 'frame', 'rectangle', 'ellipse', 'diamond', 'triangle', 'star', 'cloud', 'heart', 'arrow-right', 'check-box', 'nonexistent',
]
const KEYS = ['Escape', 'Enter', 'Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab', ' ', 'a', 'c', 'v', 'x', 'd', 'g', 'z', 'y', 'l', 'h', 'f', 'r', 'e', 'n', 't', 'p', 'k', 'b', 'o', '[', ']', '1', '2', '0', '+', '-', '=', '\\']

const ops: Op[] = []
const op = (name: string, weight: number, run: (c: Ctx) => void, user = true) => ops.push({ name, weight, run, user })

// --- creation / update / delete --------------------------------------------------------------------------------------

op('createShape', 14, (c) => {
  const n = c.r.chance(0.7) ? 1 : 1 + c.r.int(4)
  const partials = []
  for (let i = 0; i < n; i++) partials.push(randomPartial(c))
  c.log.push(JSON.stringify(partials))
  c.e.createShapes(partials as never, { select: c.r.chance(0.4), useStyles: c.r.chance(0.8) })
})
op('createPlus', 5, (c) => {
  // A frame with children in one call, children referring to the frame by a chosen id.
  const fid = `frame_${c.r.int(1e6)}`
  const kids = 1 + c.r.int(3)
  const partials: any[] = [{ ...randomPartial(c, 'frame'), id: fid, parentId: undefined, pageId: undefined }]
  for (let i = 0; i < kids; i++) partials.push({ ...randomPartial(c), parentId: fid, pageId: undefined })
  c.log.push(JSON.stringify(partials))
  c.e.createShapes(partials)
})
op('createArrowBound', 7, (c) => {
  const targets = pageShapes(c).filter((s) => s.type !== 'arrow')
  const [id] = c.e.createShapes([randomPartial(c, 'arrow')] as never)
  if (!id) return
  c.log.push(`arrow ${id}`)
  for (const t of ['start', 'end'] as const) {
    if (!targets.length || c.r.chance(0.2)) continue
    const target = c.r.pick(targets)
    const anchor = c.r.chance(0.1) ? { x: hostileNum(c) as number, y: hostileNum(c) as number } : { x: c.r.next(), y: c.r.next() }
    c.log.push(`bindArrow ${t} -> ${target.id} ${JSON.stringify(anchor)}`)
    c.e.bindArrow(id, t, target.id, anchor, c.r.chance(0.5))
  }
})
op('bindArrow', 4, (c) => {
  const arrows = pageShapes(c).filter((s) => s.type === 'arrow')
  const arrowId = arrows.length && c.r.chance(0.85) ? c.r.pick(arrows).id : pickId(c)
  const t = pickId(c)
  const anchor = c.r.chance(0.1) ? { x: hostileNum(c) as number, y: hostileNum(c) as number } : { x: c.r.next(), y: c.r.next() }
  c.log.push(`bindArrow ${arrowId} ${t} ${JSON.stringify(anchor)}`)
  c.e.bindArrow(arrowId, c.r.pick(['start', 'end']), t, anchor, c.r.chance(0.5))
})
op('unbindArrow', 2, (c) => c.e.unbindArrow(pickId(c), c.r.pick(['start', 'end'])))

op('updateShapes', 14, (c) => {
  const n = 1 + c.r.int(3)
  const patches: any[] = []
  for (let i = 0; i < n; i++) {
    const id = pickId(c)
    const s = c.e.getShape(id)
    const p: any = { id }
    if (c.r.chance(0.5)) p.x = anyNum(c, -300, 1200, 0.25)
    if (c.r.chance(0.5)) p.y = anyNum(c, -300, 1000, 0.25)
    if (c.r.chance(0.3)) p.rotation = anyNum(c, -7, 7, 0.25)
    if (c.r.chance(0.2)) p.opacity = anyNum(c, 0, 1, 0.3)
    if (c.r.chance(0.1)) p.locked = c.r.chance(0.5)
    if (c.r.chance(0.1)) p.hidden = c.r.chance(0.5)
    if (s && c.r.chance(0.6)) {
      p.props = {}
      const keys = Object.keys(s.props)
      for (let k = 0; k < 1 + c.r.int(3) && keys.length; k++) {
        const key = c.r.pick(keys)
        const cur = s.props[key]
        if (typeof cur === 'number') p.props[key] = c.r.chance(0.3) ? hostileNum(c) : key === 'sketch' ? c.r.pick([0, 1, 2]) : c.r.range(-20, 500)
        else if (typeof cur === 'string' && key === 'text') p.props[key] = c.r.pick(TEXTS)
        else if (key === 'points' && Array.isArray(cur)) p.props[key] = Array.from({ length: c.r.int(8) }, () => ({ x: num(c, -50, 300), y: num(c, -50, 300), z: 0.5 }))
        else if ((key === 'start' || key === 'end') && cur) p.props[key] = { x: anyNum(c, -100, 600, 0.1), y: anyNum(c, -100, 600, 0.1) }
      }
    }
    patches.push(p)
  }
  c.log.push(JSON.stringify(patches, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? `#${v}` : v === undefined ? '#undef' : v)))
  c.e.updateShapes(patches, c.r.chance(0.2) ? { mergeKey: 'fuzz' } : {})
})
op('deleteShapes', 6, (c) => c.e.deleteShapes(pickSelectionish(c)))
op('deleteSelected', 3, (c) => c.e.deleteSelected())
op('clearPage', 1, (c) => c.e.clearPage())
op('duplicate', 6, (c) => {
  c.e.duplicateShapes(pickSelectionish(c))
})

// --- structure -------------------------------------------------------------------------------------------------------

op('group', 6, (c) => {
  c.e.groupShapes(c.r.chance(0.5) ? c.e.getSelectedIds() : pickIds(c, 4))
})
op('ungroup', 4, (c) => c.e.ungroupShapes(pickSelectionish(c)))
op('focusGroup', 2, (c) => {
  const gids = allShapes(c).flatMap((s) => s.groupIds)
  c.e.focusGroup(gids.length && c.r.chance(0.8) ? c.r.pick(gids) : c.r.chance(0.5) ? null : 'group_bogus')
})
op('reparent', 8, (c) => {
  const ids = pickIds(c, 3)
  const parent = pickParent(c)
  c.log.push(`reparent ${JSON.stringify(ids)} -> ${parent}`)
  c.e.reparentShapes(ids, parent)
})
op('reparentCycle', 3, (c) => {
  const fr = frames(c)
  if (fr.length < 2) return
  const a = c.r.pick(fr)
  const kids = c.e.getDescendants(a.id).filter((s) => s.type === 'frame')
  const b = kids.length && c.r.chance(0.7) ? c.r.pick(kids) : c.r.pick(fr)
  c.log.push(`reparent ${a.id} -> ${b.id}`)
  c.e.reparentShapes([a.id], b.id)
})
op('updateFrameMembership', 2, (c) => c.e.updateFrameMembership(pickIds(c)))
op('moveShapeToIndex', 3, (c) => c.e.moveShapeToIndex(pickId(c), pickParent(c), c.r.chance(0.1) ? (hostileNum(c) as number) : c.r.int(8) - 1))
op('reorder', 6, (c) => {
  const ids = pickSelectionish(c)
  c.r.pick([() => c.e.bringToFront(ids), () => c.e.sendToBack(ids), () => c.e.bringForward(ids), () => c.e.sendBackward(ids)])()
})
op('align', 5, (c) => c.e.alignShapes(pickSelectionish(c), c.r.pick(['left', 'center-horizontal', 'right', 'top', 'center-vertical', 'bottom'] as const)))
op('distribute', 3, (c) => c.e.distributeShapes(pickSelectionish(c), c.r.pick(['horizontal', 'vertical'] as const)))
op('stack', 3, (c) => c.e.stackShapes(pickSelectionish(c), c.r.pick(['horizontal', 'vertical'] as const), c.r.chance(0.1) ? (hostileNum(c) as number) : c.r.range(-30, 60)))
op('flip', 4, (c) => c.e.flipShapes(pickSelectionish(c), c.r.pick(['horizontal', 'vertical'] as const)))
op('rotate', 4, (c) => c.e.rotateShapesBy(pickSelectionish(c), anyNum(c, -7, 7, 0.1)))
op('nudge', 4, (c) => c.e.nudgeShapes(pickSelectionish(c), anyNum(c, -50, 50, 0.1), anyNum(c, -50, 50, 0.1)))
op('toggleLock', 3, (c) => c.e.toggleLock(pickSelectionish(c)))
op('toggleHidden', 3, (c) => c.e.toggleHidden(pickSelectionish(c)))
op('renameShape', 1, (c) => c.e.renameShape(pickId(c), c.r.pick(TEXTS)))

// --- clipboard -------------------------------------------------------------------------------------------------------

op('copyPaste', 6, (c) => {
  const content = c.e.copy(pickSelectionish(c))
  if (content) c.e.paste(content, c.r.chance(0.5) ? { x: num(c), y: num(c) } : undefined)
})
op('cutPaste', 4, (c) => {
  c.e.cut(pickSelectionish(c))
  c.e.paste()
})
op('getPutContent', 4, (c) => {
  const content = c.e.getContent(pickIds(c))
  if (!content) return
  const copy = JSON.parse(JSON.stringify(content))
  c.e.putContent(copy, { offset: c.r.chance(0.5) ? { x: 20, y: 20 } : undefined, parentId: c.r.chance(0.3) ? pickParent(c) : undefined, pageId: c.r.chance(0.2) ? pickPageId(c) : undefined })
})
op('pasteStyles', 2, (c) => {
  c.e.copyStyles()
  c.e.pasteStyles()
})

// --- styles ----------------------------------------------------------------------------------------------------------

op('setStyle', 6, (c) => {
  const keys = Object.keys(STYLE_DEFINITIONS) as StyleKey[]
  const key = c.r.pick(keys)
  const def = STYLE_DEFINITIONS[key]
  const value = key === 'fontSize' ? c.r.pick([12, 18, 24, 36, 1000, 0]) : c.r.pick(def.values as readonly unknown[])
  c.log.push(`${key}=${String(value)}`)
  c.e.setStyle(key, value as never)
})
op('setOpacity', 2, (c) => c.e.setOpacity(anyNum(c, 0, 1, 0.2), { ephemeral: c.r.chance(0.3) }))

// --- selection -------------------------------------------------------------------------------------------------------

op('select', 8, (c) => c.r.pick([() => c.e.setSelectedIds(pickIds(c, 4)), () => c.e.select(...pickIds(c, 3)), () => c.e.addToSelection(pickIds(c)), () => c.e.removeFromSelection(pickIds(c)), () => c.e.selectAll(), () => c.e.selectNone(), () => c.e.selectAdjacent(c.r.pick([1, -1] as const))])())

op('selectSome', 8, (c) => {
  const on = pageShapes(c)
  if (!on.length) return
  const n = 1 + c.r.int(4)
  const ids = Array.from({ length: n }, () => c.r.pick(on).id)
  c.log.push(`select ${JSON.stringify(ids)}`)
  c.e.setSelectedIds(ids)
})
op('selectAndGroup', 6, (c) => {
  const on = pageShapes(c)
  if (on.length < 2) return
  const ids = Array.from({ length: 2 + c.r.int(3) }, () => c.r.pick(on).id)
  c.e.setSelectedIds(ids)
  c.log.push(`group ${JSON.stringify(ids)}`)
  c.e.groupShapes()
  if (c.r.chance(0.3)) c.e.duplicateShapes()
  if (c.r.chance(0.2)) c.e.ungroupShapes()
})
op('handleGesture', 14, (c) => {
  // Select some shapes, grab one of the selection's handles (resize corner, edge, rotate zone) or a shape's own handle, drag, end somehow.
  const on = pageShapes(c)
  if (!on.length) return
  c.e.setTool('select')
  c.e.setSelectedIds(Array.from({ length: 1 + c.r.int(3) }, () => c.r.pick(on).id))
  const b = c.e.getSelectionPageBounds()
  if (!b) return
  let from = { x: b.x + b.w, y: b.y + b.h }
  const own = c.e.getSelectedShapeHandles()
  const k = c.r.int(5)
  if (own && own.handles.length && c.r.chance(0.5)) from = c.r.pick(own.handles).page
  else if (k === 0) from = { x: b.x, y: b.y }
  else if (k === 1) from = { x: b.x + b.w / 2, y: b.y }
  else if (k === 2) from = { x: b.x + b.w + 14, y: b.y + b.h + 14 }
  else if (k === 3) from = { x: b.x + b.w, y: b.y + b.h / 2 }
  const s0 = c.e.pageToScreen(from)
  if (!Number.isFinite(s0.x + s0.y)) return
  const mods = modifiers(c)
  const pointerType = c.r.pick(['mouse', 'mouse', 'touch'] as const)
  c.log.push(`handleGesture from ${Math.round(s0.x)},${Math.round(s0.y)} ${JSON.stringify(mods)}`)
  c.T.pointerDown(s0.x, s0.y, { ...mods, pointerType })
  const moves = 1 + c.r.int(8)
  for (let i = 0; i < moves; i++) {
    const [x, y] = c.r.chance(0.5) ? [s0.x + c.r.range(-300, 300), s0.y + c.r.range(-300, 300)] : screenPoint(c)
    c.T.pointerMove(x, y, { ...(c.r.chance(0.3) ? modifiers(c) : mods), pointerType })
  }
  const [x1, y1] = screenPoint(c)
  const end = c.r.next()
  if (end < 0.7) c.T.pointerUp(x1, y1, { ...mods, pointerType })
  else if (end < 0.8) c.T.key('Escape')
  else if (end < 0.85) c.e.cancel()
  else if (end < 0.9) c.e.interrupt()
  else if (end < 0.95) c.e.setReadonly(true)
  else c.e.undo()
  c.T.scheduler.advance(600)
})

const SPEC: ShapeSpec = { id: 'fuzz.badge', version: 1, name: 'Badge', viewBox: [0, 0, 100, 100], paths: [{ d: 'M50 5 L95 50 L50 95 L5 50 Z', fill: 'style', stroke: 'style', sketch: true }], label: { x: 25, y: 35, w: 50, h: 30 }, tags: ['shape'] }

op('specShape', 4, (c) => {
  const assetId = ensureSpecAsset(c.e, SPEC)
  const n = 1 + c.r.int(2)
  const partials = Array.from({ length: n }, () => ({ ...randomPartial(c, 'spec'), props: { specId: assetId, w: size(c), h: size(c), text: c.r.pick(TEXTS) } }))
  c.log.push(JSON.stringify(partials))
  c.e.createShapes(partials as never)
})
op(
  'export',
  3,
  (c) => {
    const res = exportToSvgString(c.e, { ids: c.r.chance(0.5) ? pickIds(c, 3) : undefined, padding: c.r.chance(0.2) ? c.r.pick([NaN, Infinity, -Infinity, -5, 0, undefined]) : undefined, scale: c.r.chance(0.2) ? c.r.pick([NaN, Infinity, -1, 0, 0.01, 4, undefined]) : undefined, theme: c.r.pick(['light', 'dark'] as const) })
    if (!res) return
    if (!finite(res.width) || !finite(res.height) || res.width < 0 || res.height < 0) fail(`export size ${res.width}x${res.height}`)
    const bad = /NaN|Infinity|undefined/.exec(res.svg.replace(/>[^<]*</g, '><'))
    if (bad) fail(`export svg contains "${bad[0]}" near: ${res.svg.slice(Math.max(0, bad.index - 120), bad.index + 60)}`)
  },
  false,
)
op(
  'createSpec',
  2,
  (c) => {
    const ids = pickIds(c, 3).filter((id) => c.e.getShape(id))
    if (!ids.length) return
    try {
      createSpecFromShapes(c.e, ids, { id: `fuzz.s${c.r.int(1e6)}`, name: 'X' })
    } catch (err) {
      // Documented refusals: no shape to convert, or none that has a path (text is skipped).
      if (!/nothing to convert|paths must have|viewBox|defaultSize|invalid number in path|path too long/.test(String((err as Error).message))) throw err
    }
  },
  false,
)

// --- pages -----------------------------------------------------------------------------------------------------------

op('createPage', 2, (c) => c.e.createPage(c.r.chance(0.5) ? c.r.pick(TEXTS) : undefined, { switchTo: c.r.chance(0.7) }))
op('deletePage', 2, (c) => c.e.deletePage(pickPageId(c)))
op('movePage', 2, (c) => c.e.movePage(pickPageId(c), c.r.chance(0.15) ? (hostileNum(c) as number) : c.r.int(6) - 1))
op('setCurrentPage', 4, (c) => c.e.setCurrentPage(pickPageId(c)))
op('renamePage', 1, (c) => c.e.renamePage(pickPageId(c), c.r.pick(TEXTS)))
op('duplicatePage', 2, (c) => c.e.duplicatePage(pickPageId(c)))

// --- history ---------------------------------------------------------------------------------------------------------

op('undo', 8, (c) => c.e.undo())
op('redo', 5, (c) => c.e.redo())
op('clearHistory', 1, (c) => {
  // Only between gestures: clearing under an open step is not a user action.
  if (c.e.history.isOpen) return
  c.e.history.clear()
  c.baseline = c.e.getSnapshot().records
  c.remoted = false
})
op(
  'setReadonly',
  3,
  (c) => {
    c.e.setReadonly(c.e.isReadonly ? c.r.chance(0.3) : c.r.chance(0.6))
  },
  false,
)

// --- text editing ----------------------------------------------------------------------------------------------------

op('startEditing', 5, (c) => c.e.startEditing(pickId(c)))
op('updateShapeText', 4, (c) => c.e.updateShapeText(c.e.state.editingId && c.r.chance(0.8) ? c.e.state.editingId : pickId(c), c.r.pick(TEXTS)))
op('stopEditing', 3, (c) => c.e.stopEditing())

// --- camera / misc state ---------------------------------------------------------------------------------------------

op('camera', 3, (c) => {
  c.r.pick([
    () => c.e.setCamera({ x: anyNum(c, -2000, 2000, 0.05), y: anyNum(c, -2000, 2000, 0.05), z: anyNum(c, 0.01, 30, 0.05) }),
    () => c.e.zoomIn(),
    () => c.e.zoomOut(),
    () => c.e.zoomToFit(),
    () => c.e.zoomToSelection(),
    () => c.e.pan(num(c, -300, 300), num(c, -300, 300)),
    () => c.e.zoomAt({ x: num(c, 0, 1000), y: num(c, 0, 800) }, c.r.range(0.02, 40)),
    () => c.e.resetZoom(),
  ])()
  c.T.scheduler.flushFrames(c.r.int(3))
})
op('toggles', 2, (c) => {
  c.e.updateState(c.r.pick([{ gridSnap: c.r.chance(0.5) }, { objectSnap: c.r.chance(0.5) }, { grid: c.r.pick(['none', 'dots', 'lines'] as const) }, { toolLocked: c.r.chance(0.5) }, { brushMode: c.r.pick(['touch', 'contain'] as const) }, { isPenMode: c.r.chance(0.5) }, { isFocusMode: c.r.chance(0.5) }]))
})
op('direction', 1, (c) => c.e.setDirection(c.r.pick(['ltr', 'rtl'] as const)))
op('time', 4, (c) => {
  c.T.scheduler.advance(c.r.pick([1, 50, 300, 600, 1600, 5000]))
  c.T.scheduler.flushFrames(c.r.int(3))
})

// --- input -----------------------------------------------------------------------------------------------------------

op('setTool', 6, (c) => {
  const t = c.r.pick(TOOL_IDS)
  c.log.push(t)
  c.e.setTool(t)
})
op('pointerDown', 9, (c) => {
  const [x, y] = screenPoint(c)
  c.T.pointerDown(x, y, { ...modifiers(c), pointerId: c.r.pick([1, 1, 1, 1, 2, 3]), pointerType: c.r.pick(['mouse', 'mouse', 'pen', 'touch'] as const), button: c.r.pick([0, 0, 0, 0, 1, 2]) })
})
op('pointerMove', 12, (c) => {
  const [x, y] = screenPoint(c)
  c.T.pointerMove(x, y, { ...modifiers(c), pointerId: c.r.pick([1, 1, 1, 1, 2, 3]), pointerType: c.r.pick(['mouse', 'mouse', 'pen', 'touch'] as const) })
})
op('pointerUp', 9, (c) => {
  const [x, y] = screenPoint(c)
  c.T.pointerUp(x, y, { ...modifiers(c), pointerId: c.r.pick([1, 1, 1, 1, 2, 3]), pointerType: c.r.pick(['mouse', 'mouse', 'pen', 'touch'] as const), button: c.r.pick([0, 0, 0, 0, 1, 2]) })
})
op('pointerCancel', 2, (c) => {
  const [x, y] = screenPoint(c)
  c.e.dispatch({ type: 'pointer', name: 'pointer_cancel', point: { x, y, z: 0.5 }, pointerId: c.r.pick([1, 1, 2]), button: 0, pointerType: 'mouse', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
})
op('gesture', 22, (c) => {
  // A whole drag with a tool, ended in a random way.
  const tool = c.r.chance(0.35) ? 'select' : c.r.pick(TOOL_IDS)
  if (c.r.chance(0.85)) c.e.setTool(tool)
  const mods = modifiers(c)
  const pointerType = c.r.pick(['mouse', 'mouse', 'mouse', 'pen', 'touch'] as const)
  const [x0, y0] = screenPoint(c)
  c.log.push(`gesture ${c.e.state.toolId} @${Math.round(x0)},${Math.round(y0)} ${JSON.stringify(mods)} ${pointerType}`)
  c.T.pointerDown(x0, y0, { ...mods, pointerType })
  const moves = c.r.int(10)
  for (let i = 0; i < moves; i++) {
    const [x, y] = screenPoint(c)
    c.T.pointerMove(x, y, { ...(c.r.chance(0.2) ? modifiers(c) : mods), pointerType })
    if (c.r.chance(0.08)) c.T.pointerDown(x, y, { pointerId: 2, pointerType })
    if (c.r.chance(0.05)) c.T.scheduler.advance(c.r.pick([100, 600, 2000]))
    if (c.r.chance(0.05)) c.T.key(c.r.pick(['Shift', 'Alt', 'Control', 'Meta', ' ']), {})
  }
  const [x1, y1] = screenPoint(c)
  const end = c.r.next()
  if (end < 0.62) c.T.pointerUp(x1, y1, { ...mods, pointerType })
  else if (end < 0.7) c.e.dispatch({ type: 'pointer', name: 'pointer_cancel', point: { x: x1, y: y1, z: 0.5 }, pointerId: 1, button: 0, pointerType, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  else if (end < 0.78) c.T.key('Escape')
  else if (end < 0.83) c.e.interrupt()
  else if (end < 0.88) c.e.cancel()
  else if (end < 0.93) c.e.setTool(c.r.pick(TOOL_IDS))
  else if (end < 0.96) c.e.undo()
  else {
    /* left hanging on purpose: the next ops continue the gesture */
  }
  c.T.scheduler.advance(c.r.pick([1, 600]))
})
op('click', 6, (c) => {
  const [x, y] = screenPoint(c)
  const m = modifiers(c)
  c.r.pick([() => c.T.click(x, y, m), () => c.T.doubleClick(x, y, m), () => c.T.pointerDown(x, y, m)])()
})
op('clickEvent', 3, (c) => {
  const [x, y] = screenPoint(c)
  c.e.dispatch({ type: 'click', name: c.r.pick(['double_click', 'long_press', 'right_click'] as const), point: { x, y }, pointerType: 'mouse', pointerId: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
})
op('key', 10, (c) => {
  const k = c.r.pick(KEYS)
  c.log.push(`${JSON.stringify(modifiers(c))} ${k}`)
  c.T.key(k, modifiers(c))
})
op('interrupt', 2, (c) => c.r.pick([() => c.e.interrupt(), () => c.e.cancel(), () => c.e.dispatch({ type: 'misc', name: 'complete' }), () => c.e.dispatch({ type: 'misc', name: 'tick', elapsed: 16 })])())
op('wheelPinch', 2, (c) => {
  c.r.pick([
    () => c.e.dispatch({ type: 'wheel', name: 'wheel', point: { x: num(c, 0, 1000), y: num(c, 0, 800) }, delta: { x: num(c, -200, 200), y: num(c, -200, 200) }, shiftKey: false, altKey: false, ctrlKey: c.r.chance(0.5), metaKey: false }),
    () => {
      const base = { type: 'pinch' as const, point: { x: 500, y: 400 }, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
      c.e.dispatch({ ...base, name: 'pinch_start', scale: 1 })
      c.e.dispatch({ ...base, name: 'pinch', scale: c.r.range(0.2, 4) })
      if (c.r.chance(0.8)) c.e.dispatch({ ...base, name: 'pinch_end', scale: 1 })
    },
  ])()
})

// --- snapshots / remote ----------------------------------------------------------------------------------------------

op(
  'takeSnapshot',
  2,
  (c) => {
    c.snapshots.push(JSON.parse(JSON.stringify(c.e.getSnapshot())))
  },
  false,
)
op(
  'loadSnapshot',
  2,
  (c) => {
    if (!c.snapshots.length) return
    const i = c.r.int(c.snapshots.length)
    c.log.push(`snapshot #${i}`)
    c.e.loadSnapshot(JSON.parse(JSON.stringify(c.snapshots[i])))
    c.baseline = c.e.getSnapshot().records
    c.remoted = false
  },
  false,
)

function remoteShape(c: Ctx, existingParents: boolean): ShapeRecord {
  const partial = randomPartial(c)
  const e = c.e
  const page = e.currentPageId
  const fr = frames(c).filter((f) => f.pageId === page)
  const parentId = existingParents && fr.length && c.r.chance(0.4) ? c.r.pick(fr).id : page
  const last = e.getSortedChildren(parentId).at(-1)?.index ?? null
  let next: string
  try {
    next = indexBetween(last, null)
  } catch {
    next = 'a1' // the page already holds a key nobody can build on
  }
  const util = e.getShapeUtil(partial.type)
  return {
    id: `remote_${c.r.int(1e9)}`,
    typeName: 'shape',
    type: partial.type,
    pageId: page,
    parentId,
    index: c.r.chance(0.12) ? ((c.remoteEver = true), c.r.pick(BAD_INDEXES)) : next,
    x: c.r.chance(0.1) ? (hostileNum(c) as number) : num(c),
    y: c.r.chance(0.1) ? (hostileNum(c) as number) : num(c),
    rotation: c.r.chance(0.1) ? (hostileNum(c) as number) : 0,
    opacity: c.r.chance(0.1) ? (hostileNum(c) as number) : 1,
    locked: false,
    hidden: false,
    groupIds: [],
    props: { ...(util.getDefaultProps() as object), ...partial.props },
    meta: {},
  } as ShapeRecord
}

op(
  'remoteAdd',
  3,
  (c) => {
    const recs = Array.from({ length: 1 + c.r.int(3) }, () => remoteShape(c, false))
    c.log.push(`remoteAdd ${recs.map((r) => `${r.id}:${r.type}`).join(',')}`)
    // Over the wire: JSON turns NaN and Infinity into null and drops undefined.
    const clean = c.e.cleanRemoteRecords(JSON.parse(JSON.stringify(recs)))
    c.e.mergeRemoteChanges(() => c.e.store.put(clean))
    c.remoted = true
    c.remoteEver = true
  },
  false,
)
op(
  'remoteUpdate',
  3,
  (c) => {
    const s = c.e.getShape(pickId(c))
    if (!s) return
    const patch: any = { ...s }
    if (c.r.chance(0.5)) patch.x = anyNum(c, -300, 1200, 0.3)
    if (c.r.chance(0.5)) patch.y = anyNum(c, -300, 1200, 0.3)
    if (c.r.chance(0.3)) patch.rotation = anyNum(c, -7, 7, 0.3)
    if (c.r.chance(0.3)) patch.opacity = anyNum(c, 0, 1, 0.3)
    if (c.r.chance(0.3)) patch.props = { ...s.props, ...randomProps(c, s.type) }
    c.log.push(`remoteUpdate ${s.id}`)
    const [clean] = c.e.cleanRemoteRecords(JSON.parse(JSON.stringify([patch])))
    c.e.mergeRemoteChanges(() => c.e.store.put([clean!]))
    c.remoted = true
    c.remoteEver = true
  },
  false,
)
op(
  'remoteRemove',
  3,
  (c) => {
    const id = pickId(c)
    const s = c.e.getShape(id)
    if (!s) return
    // A peer's delete arrives as the whole subtree plus the bindings its side effects removed.
    const ids = new Set<string>([id, ...c.e.getDescendants(id).map((d) => d.id)])
    const bindings = Array.from(c.e.store.ofType<BindingRecord>('binding').values()).filter((b) => ids.has(b.fromId) || ids.has(b.toId))
    c.log.push(`remoteRemove ${id}`)
    c.e.mergeRemoteChanges(() => {
      c.e.store.remove([...ids, ...bindings.map((b) => b.id)])
      // The peer's own delete also dissolved the groups it left with one member.
      const left = allShapes(c)
      const counts = new Map<string, number>()
      for (const x of left) for (const g of x.groupIds) counts.set(g, (counts.get(g) ?? 0) + 1)
      const fixed = left.filter((x) => x.groupIds.some((g) => counts.get(g)! < 2)).map((x) => ({ ...x, groupIds: x.groupIds.filter((g) => counts.get(g)! >= 2) }))
      if (fixed.length) c.e.store.put(fixed)
    })
    c.remoted = true
    c.remoteEver = true
  },
  false,
)

// ---------------------------------------------------------------------------------------------------------------------
// Invariants

function fail(msg: string): never {
  throw new Violation(msg)
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function bruteChildren(c: Ctx): Map<string, ShapeRecord[]> {
  const map = new Map<string, ShapeRecord[]>()
  for (const s of allShapes(c)) {
    const l = map.get(s.parentId)
    if (l) l.push(s)
    else map.set(s.parentId, [s])
  }
  for (const l of map.values()) l.sort((a, b) => compareIndex(a.index, b.index) || (a.id < b.id ? -1 : 1))
  return map
}

function brutePaintOrder(map: Map<string, ShapeRecord[]>, root: string): ShapeRecord[] {
  const out: ShapeRecord[] = []
  const walk = (id: string, depth: number) => {
    for (const s of map.get(id) ?? []) {
      out.push(s)
      if (depth < 500) walk(s.id, depth + 1)
    }
  }
  walk(root, 0)
  return out
}

function propsAreFinite(v: unknown, depth = 0): boolean {
  if (typeof v === 'number') return Number.isFinite(v)
  if (!v || typeof v !== 'object' || depth > 8) return true
  for (const k of Object.keys(v)) if (!propsAreFinite((v as Record<string, unknown>)[k], depth + 1)) return false
  return true
}

function checkCheap(c: Ctx) {
  const e = c.e
  const store = e.store
  const shapes = allShapes(c)
  const pageIds = new Set(e.getPages().map((p) => p.id))
  if (!pageIds.size) fail('no page left')
  if (!pageIds.has(e.currentPageId)) fail(`current page ${e.currentPageId} does not exist`)

  const gcount = new Map<string, number>()
  const gpage = new Map<string, string>()
  for (const s of shapes) {
    // (b) finite numbers and bounds
    for (const k of ['x', 'y', 'rotation', 'opacity'] as const) if (!finite(s[k])) fail(`shape ${s.id} (${s.type}) has non-finite ${k}=${String(s[k])}`)
    const b = e.getShapePageBounds(s)
    if (!b || !finite(b.x) || !finite(b.y) || !finite(b.w) || !finite(b.h)) fail(`shape ${s.id} (${s.type}) has non-finite page bounds ${JSON.stringify(b)} props=${JSON.stringify(s.props).slice(0, 300)}`)
    const vb = e.getShapeVisualPageBounds(s)
    if (!vb || !finite(vb.x) || !finite(vb.y) || !finite(vb.w) || !finite(vb.h)) fail(`shape ${s.id} (${s.type}) has non-finite visual bounds ${JSON.stringify(vb)}`)
    // (c) parent exists, same page, no cycles
    if (!pageIds.has(s.pageId)) fail(`shape ${s.id} is on missing page ${s.pageId}`)
    if (s.parentId !== s.pageId) {
      const p = store.get(s.parentId)
      if (!p || p.typeName !== 'shape') fail(`shape ${s.id} has missing parent ${s.parentId}`)
      if ((p as ShapeRecord).pageId !== s.pageId) fail(`shape ${s.id} (page ${s.pageId}) has parent ${s.parentId} on page ${(p as ShapeRecord).pageId}`)
      const seen = new Set<string>([s.id])
      for (let cur: ShapeRecord | undefined = p as ShapeRecord; cur; cur = cur.parentId === cur.pageId ? undefined : e.getShape(cur.parentId)) {
        if (seen.has(cur.id)) fail(`parent cycle through ${cur.id} from ${s.id}`)
        seen.add(cur.id)
      }
    }
    if (!propsAreFinite(s.props)) fail(`shape ${s.id} (${s.type}) has a non-finite number in its props: ${JSON.stringify(s.props, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? `#${v}` : v)).slice(0, 300)}`)
    if (s.opacity < 0 || s.opacity > 1) fail(`shape ${s.id} has opacity ${s.opacity} outside 0..1`)
    if (new Set(s.groupIds).size !== s.groupIds.length) fail(`shape ${s.id} lists a group twice: ${s.groupIds}`)
    for (const g of s.groupIds) {
      gcount.set(g, (gcount.get(g) ?? 0) + 1)
      const where = gpage.get(g)
      if (where === undefined) gpage.set(g, s.pageId)
      else if (where !== s.pageId) fail(`group ${g} has members on two pages (${where} and ${s.pageId})`)
    }
  }
  for (const [g, n] of gcount) if (n < 2) fail(`group ${g} has ${n} member`)

  // (d) bindings
  for (const b of store.ofType<BindingRecord>('binding').values()) {
    const from = e.getShape(b.fromId)
    const to = e.getShape(b.toId)
    if (!from) fail(`binding ${b.id} fromId ${b.fromId} missing`)
    if (!to) fail(`binding ${b.id} toId ${b.toId} missing`)
    if (from.pageId !== to.pageId) fail(`binding ${b.id} joins shapes on different pages`)
    if (b.fromId === b.toId) fail(`binding ${b.id} binds a shape to itself`)
    if (b.type === 'arrow') {
      const a = (b.props as { anchor?: { x: number; y: number } }).anchor
      if (!a || !finite(a.x) || !finite(a.y)) fail(`binding ${b.id} has bad anchor ${JSON.stringify(a)}`)
    }
  }

  // (e) editor state references
  const st = e.state
  const page = e.currentPageId
  const seenSel = new Set<string>()
  for (const id of st.selectedIds) {
    const s = e.getShape(id)
    if (!s) fail(`selected id ${id} does not exist`)
    if (s.pageId !== page) fail(`selected id ${id} is on page ${s.pageId}, current is ${page}`)
    if (seenSel.has(id)) fail(`selected id ${id} listed twice`)
    seenSel.add(id)
  }
  for (const [name, id] of [['hoveredId', st.hoveredId], ['editingId', st.editingId]] as const) {
    if (!id) continue
    const s = e.getShape(id)
    if (!s) fail(`${name} ${id} does not exist`)
    if (s.pageId !== page) fail(`${name} ${id} is on page ${s.pageId}, current is ${page}`)
  }
  for (const id of st.erasingIds) if (!e.getShape(id)) fail(`erasingId ${id} does not exist`)
  if (st.focusedGroupId && !shapes.some((s) => s.pageId === page && s.groupIds.includes(st.focusedGroupId!))) fail(`focusedGroupId ${st.focusedGroupId} has no member on this page`)
  if (!finite(e.camera.x) || !finite(e.camera.y) || !finite(e.camera.z) || e.camera.z <= 0) fail(`camera is not valid ${JSON.stringify(e.camera)}`)
  if (st.isEmpty !== (e.getCurrentPageShapes().length === 0)) fail(`isEmpty=${st.isEmpty} but page has ${e.getCurrentPageShapes().length} shapes`)

  // (f) sibling order: unique keys within a parent (ties would only be broken by id)
  if (!c.remoteEver) {
    const by = new Map<string, Set<string>>()
    for (const s of shapes) {
      let set = by.get(s.parentId)
      if (!set) by.set(s.parentId, (set = new Set()))
      if (set.has(s.index)) fail(`siblings under ${s.parentId} share index ${s.index} (${s.id})`)
      set.add(s.index)
    }
  }

  for (const [name, id] of [['dropTargetId', st.dropTargetId], ['bindingTargetId', st.bindingTargetId]] as const) if (id && !e.getShape(id)) fail(`${name} ${id} does not exist`)
  // Transient gesture decorations must be gone once the gesture is over.
  if (/(^|\.)idle$/.test(st.toolPath) && !e.inputs.isPointing && !st.editingId) {
    if (st.brush || st.lasso) fail(`brush/lasso left behind in ${st.toolPath}`)
    if (st.snapLines.length) fail(`snap lines left behind in ${st.toolPath}`)
    if (st.dropTargetId || st.bindingTargetId) fail(`drop/binding target left behind in ${st.toolPath}`)
    if (st.erasingIds.length) fail(`erasingIds left behind in ${st.toolPath}`)
  }
  // (g) no history step left open once the gesture is over
  const idle = /(^|\.)idle$/.test(st.toolPath)
  if (idle && !e.inputs.isPointing && !st.editingId && e.history.isOpen) fail(`history step left open in ${st.toolPath} with no pointer down`)
}

function checkCaches(c: Ctx) {
  const e = c.e
  const map = bruteChildren(c)
  // getSortedChildren
  for (const [parentId, list] of map) {
    const got = e.getSortedChildren(parentId)
    if (got.length !== list.length || got.some((s, i) => s !== list[i])) fail(`getSortedChildren(${parentId}) differs from brute force: got ${got.map((s) => s.id)} want ${list.map((s) => s.id)}`)
  }
  for (const p of e.getPages()) if (!map.has(p.id) && e.getSortedChildren(p.id).length) fail(`getSortedChildren(${p.id}) has shapes but the store has none`)
  // rendering order
  const want = brutePaintOrder(map, e.currentPageId)
  const got = e.getCurrentPageRenderingShapes()
  if (got.length !== want.length || got.some((s, i) => s !== want[i])) {
    const i = got.findIndex((s, k) => s !== want[k])
    fail(`getCurrentPageRenderingShapes differs from brute force at ${i}: got ${got[i]?.id}${got[i] && got[i] !== e.getShape(got[i]!.id) ? ' (stale record)' : ''} want ${want[i]?.id} (got ${got.length}, want ${want.length})`)
  }
  // hit tests against a brute-force pass over every shape
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < 3; i++) {
    if (want.length && c.r.chance(0.8)) {
      const s = c.r.pick(want)
      const b = e.getShapePageBounds(s)!
      pts.push({ x: b.x + c.r.range(-3, b.w + 3), y: b.y + c.r.range(-3, b.h + 3) })
    } else pts.push({ x: num(c), y: num(c) })
  }
  // Hidden itself or inside a hidden frame (walked here, not asked of the editor).
  const hiddenUp = (s: ShapeRecord) => {
    for (let x: ShapeRecord | undefined = s; x; x = x.parentId !== x.pageId ? e.getShape(x.parentId) : undefined) if (x.hidden) return true
    return false
  }
  for (const pt of pts) {
    const margin = e.pointerTolerance()
    const box = Box.expand({ x: pt.x, y: pt.y, w: 0, h: 0 }, margin)
    // getShapesAtPoint
    const bruteHits: ShapeRecord[] = []
    for (let i = want.length - 1; i >= 0; i--) {
      const s = want[i]!
      if (hiddenUp(s)) continue
      if (!Box.containsPoint(e.getShapeVisualPageBounds(s)!, pt, margin)) continue
      let clipped = false
      for (let f = s.parentId !== s.pageId ? e.getShape(s.parentId) : undefined; f && !clipped; f = f.parentId !== f.pageId ? e.getShape(f.parentId) : undefined) {
        const fb = e.getShapePageBounds(f)
        if (fb && !Box.collides(fb, box)) clipped = true
      }
      if (clipped) continue
      if (e.getShapeGeometry(s).hitTestPoint(e.pageToLocal(s, pt), margin, true)) bruteHits.push(s)
    }
    const hits = e.getShapesAtPoint(pt)
    if (hits.length !== bruteHits.length || hits.some((s, i) => s.id !== bruteHits[i]!.id)) fail(`getShapesAtPoint(${JSON.stringify(pt)}) got [${hits.map((s) => s.id)}] want [${bruteHits.map((s) => s.id)}]`)
    // getShapeAtPoint: the topmost interactive hit, else the smallest hollow shape containing the point
    const top = e.getShapeAtPoint(pt)
    let want1: ShapeRecord | undefined
    let hollow: { s: ShapeRecord; area: number } | null = null
    for (let i = want.length - 1; i >= 0 && !want1; i--) {
      const s = want[i]!
      if (s.locked || hiddenUp(s)) continue
      if (!Box.containsPoint(e.getShapeVisualPageBounds(s)!, pt, margin)) continue
      let clipped = false
      for (let f = s.parentId !== s.pageId ? e.getShape(s.parentId) : undefined; f && !clipped; f = f.parentId !== f.pageId ? e.getShape(f.parentId) : undefined) {
        const fb = e.getShapePageBounds(f)
        if (fb && !Box.containsPoint(fb, pt)) clipped = true
      }
      if (clipped) continue
      const geo = e.getShapeGeometry(s)
      const lp = e.pageToLocal(s, pt)
      if (geo.distanceToPoint(lp, true) <= margin) {
        want1 = s
        break
      }
      if (geo.containsPoint(lp) && e.getShapeUtil(s).hitInsideHollow(s)) {
        const area = Box.area(geo.bounds)
        if (!hollow || area < hollow.area) hollow = { s, area }
      }
    }
    want1 = want1 ?? hollow?.s
    if (top?.id !== want1?.id) fail(`getShapeAtPoint(${JSON.stringify(pt)}) got ${top?.id} want ${want1?.id}`)
  }
}

function checkRoundTrip(c: Ctx) {
  const snap = c.e.getSnapshot()
  const T2 = new TestEditor()
  try {
    T2.editor.loadSnapshot(JSON.parse(JSON.stringify(snap)))
    const again = T2.editor.getSnapshot()
    const d = firstDifference(snap.records, again.records)
    if (d) fail(`snapshot -> load -> snapshot is not stable: ${d}`)
    if (again.schemaVersion !== snap.schemaVersion) fail('schemaVersion changed across a round trip')
  } finally {
    T2.editor.dispose()
  }
}

function shapeIdentity(c: Ctx): Map<string, unknown> {
  const m = new Map<string, unknown>()
  for (const r of c.e.store.all()) if (r.typeName === 'shape' || r.typeName === 'binding') m.set(r.id, r)
  return m
}

// ---------------------------------------------------------------------------------------------------------------------
// Runner

function settle(c: Ctx) {
  // End everything the sequence left open: pointers, text editing, tool states.
  const e = c.e
  for (const pointerId of [1, 2, 3]) {
    e.dispatch({ type: 'pointer', name: 'pointer_up', point: { x: 10, y: 10 }, pointerId, button: 0, pointerType: 'mouse', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }
  e.stopEditing()
  e.interrupt()
  e.cancel()
  c.T.key('Escape')
  c.T.key('Escape')
  e.setTool('select')
  c.T.scheduler.advance(2000)
  c.T.scheduler.flushFrames(2)
}

const STATS: Record<string, { runs: number; changed: number }> | null = process.env.FUZZ_STATS ? {} : null
const weighted = ops.flatMap((o) => Array.from({ length: o.weight }, () => o))

export function runSeed(seed: number, nOps = 60): void {
  const r = new Rng(seed * 2654435761)
  const T = new TestEditor()
  const e = T.editor
  const c: Ctx = { seed, T, e, r, log: [], baseline: e.getSnapshot().records, remoted: false, remoteEver: false, snapshots: [], big: seed % 6 === 0 }
  let step = 'setup'
  if (process.env.FUZZ_TRACE) {
    e.on('change', (ch) => {
      const d = ch.diff
      c.log.push(`   change[${ch.source}] +${Object.keys(d.added).join(',')} -${Object.keys(d.removed).join(',')} ~${Object.keys(d.updated).join(',')}${process.env.FUZZ_TRACE === 'stack' ? '\n' + new Error().stack!.split('\n').slice(2, 9).join('\n') : ''}`)
    })
  }
  const report = (err: unknown): never => {
    const msg = err instanceof Error ? err.message : String(err)
    const stack = err instanceof Violation || !(err instanceof Error) ? '' : `\n${(err.stack ?? '').split('\n').slice(0, Number(process.env.FUZZ_FRAMES ?? 8) + 1).join('\n')}`
    throw new Error(`FUZZ seed=${seed} step=${step}: ${msg}${stack}\ncamera=${JSON.stringify(e.camera)} tool=${e.state.toolPath}\n--- op log (last 40) ---\n${c.log.slice(-40).join('\n')}`)
  }
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warns = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    if (c.big) {
      // 300+ shapes so the spatial grid and the patched caches are used.
      step = 'bulk'
      c.log.push('bulk create 320')
      const partials = Array.from({ length: 320 }, (_, i) => ({ type: 'geo', x: (i % 20) * 90, y: Math.floor(i / 20) * 90, props: { w: 60 + (i % 7) * 5, h: 60 } }))
      e.createShapes(partials as never)
      c.baseline = c.e.getSnapshot().records
      e.history.clear()
      c.baseline = e.getSnapshot().records
    }
    const total = c.big ? Math.min(nOps, 40) : nOps
    for (let i = 0; i < total; i++) {
      const o = r.pick(weighted)
      step = `#${i} ${o.name}`
      c.log.push(`#${i} ${o.name} (tool=${e.state.toolPath} pointing=${e.inputs.isPointing} ro=${e.isReadonly})`)
      const wasReadonly = e.isReadonly
      const before = wasReadonly && o.user ? shapeIdentity(c) : null
      const v0 = e.store.version
      try {
        o.run(c)
      } catch (err) {
        report(err)
      }
      if (STATS) {
        const st = (STATS[o.name] ??= { runs: 0, changed: 0 })
        st.runs++
        if (e.store.version !== v0) st.changed++
        STATS['~shapes'] = STATS['~shapes'] ?? { runs: 0, changed: 0 }
        STATS['~shapes'].runs += allShapes(c).length
        STATS['~shapes'].changed++
        STATS['~groups'] = STATS['~groups'] ?? { runs: 0, changed: 0 }
        STATS['~groups'].runs += allShapes(c).filter((x) => x.groupIds.length).length
        STATS['~frames'] = STATS['~frames'] ?? { runs: 0, changed: 0 }
        STATS['~frames'].runs += frames(c).length
        STATS['~nested'] = STATS['~nested'] ?? { runs: 0, changed: 0 }
        STATS['~nested'].runs += allShapes(c).filter((x) => x.parentId !== x.pageId).length
        STATS['~bindings'] = STATS['~bindings'] ?? { runs: 0, changed: 0 }
        STATS['~bindings'].runs += e.store.ofType('binding').size
        STATS['~pages'] = STATS['~pages'] ?? { runs: 0, changed: 0 }
        STATS['~pages'].runs += e.getPages().length
      }
      if (errors.mock.calls.length || warns.mock.calls.length) report(new Violation(`console output during op: ${JSON.stringify([...errors.mock.calls, ...warns.mock.calls]).slice(0, 600)}`))
      try {
        if (before) {
          const after = shapeIdentity(c)
          // Only when the editor stayed read-only: an op may legitimately end the read-only mode (keyboard shortcuts cannot).
          if (e.isReadonly) {
            for (const [id, rec] of before) if (after.get(id) !== rec) fail(`read-only editor changed record ${id} (${o.name})`)
            for (const id of after.keys()) if (!before.has(id)) fail(`read-only editor created record ${id} (${o.name})`)
          }
        }
        checkCheap(c)
        const everyCaches = c.big ? 6 : 1
        if (i % everyCaches === 0) checkCaches(c)
        if (i % 15 === 14) checkRoundTrip(c)
        // Render every shape now and then: a render that throws only shows up on screen otherwise.
        if (i % 7 === 3) for (const s of e.getCurrentPageShapes().slice(0, 80)) e.getRenderNode(s)
      } catch (err) {
        report(err)
      }
    }

    // ---- end of sequence: undo everything, redo everything --------------------------------------------------------------
    step = 'settle'
    try {
      e.setReadonly(false)
      settle(c)
      checkCheap(c)
      if (e.history.isOpen) fail(`history step still open after settling (tool ${e.state.toolPath})`)
      checkCaches(c)
      checkRoundTrip(c)
      step = 'undo/redo'
      const norm = (recs: readonly { id: string }[]) => recs.filter((x) => x.id !== 'document')
      let guard = 0
      while (e.canRedo && guard++ < 2000) e.redo()
      const top = e.getSnapshot().records
      guard = 0
      while (e.canUndo && guard++ < 2000) {
        e.undo()
        // Undoing past a peer's change can leave its records without the page or frame they were made in.
        if (!c.remoted) checkCheap(c)
      }
      if (guard >= 2000) fail('undo never ends')
      step = 'undo all'
      if (!c.remoted) {
        const d = firstDifference(norm(e.getSnapshot().records), norm(c.baseline))
        if (d) fail(`undoing everything did not return to the baseline: ${d}`)
      }
      guard = 0
      while (e.canRedo && guard++ < 2000) {
        e.redo()
        if (!c.remoted) checkCheap(c)
      }
      step = 'redo all'
      if (!c.remoted) {
        const d = firstDifference(e.getSnapshot().records, top)
        if (d) fail(`redoing everything did not return to the final state: ${d}`)
      }
      checkCaches(c)
      if (errors.mock.calls.length || warns.mock.calls.length) fail(`console output: ${JSON.stringify([...errors.mock.calls, ...warns.mock.calls]).slice(0, 600)}`)
    } catch (err) {
      report(err)
    }
  } finally {
    errors.mockRestore()
    warns.mockRestore()
    e.dispose()
  }
}

describe('fuzz: core editor invariants', () => {
  beforeAll(() => {
    // Deterministic ids are not needed; the runs depend only on the seeded PRNG.
  })
  afterAll(() => {})
  afterAll(() => {
    if (STATS) writeFileSync(process.env.FUZZ_STATS!, Object.entries(STATS).map(([k, v]) => `${k.padEnd(24)} runs=${v.runs} changed=${v.changed}`).join('\n'))
  })
  const only = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : null
  const count = Number(process.env.FUZZ_SEEDS ?? 500)
  const base = Number(process.env.FUZZ_BASE ?? 1)
  const nOps = Number(process.env.FUZZ_OPS ?? 60)
  const seeds = only !== null ? [only] : Array.from({ length: count }, (_, i) => base + i)
  // One test per block of seeds keeps failures readable and the reporter quiet.
  const BLOCK = 20
  for (let i = 0; i < seeds.length; i += BLOCK) {
    const block = seeds.slice(i, i + BLOCK)
    it(`seeds ${block[0]}..${block[block.length - 1]}`, () => {
      for (const s of block) runSeed(s, nOps)
      expect(true).toBe(true)
    }, 120_000)
  }
})
