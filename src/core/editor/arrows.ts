import { Box } from '../math/box'
import { Mat } from '../math/mat'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { ShapeRecord } from '../store/records'
import type { ArrowBinding, ArrowShape } from '../shapes/ArrowShape'
import type { Editor } from './Editor'

export const ARROW_GAP = 6
/** Length of the stub drawn when both ends are attached to the same shape and nothing says where to go. */
export const ARROW_STUB = 24

export interface BindingCandidate {
  target: ShapeRecord
  anchor: VecLike
  isPrecise: boolean
}

function anchorPage(editor: Editor, target: ShapeRecord, anchor: VecLike): VecLike {
  const b = editor.getShapeGeometry(target).bodyBounds
  return Mat.applyToPoint(editor.getShapePageTransform(target), { x: b.x + anchor.x * b.w, y: b.y + anchor.y * b.h })
}

function centerPage(editor: Editor, target: ShapeRecord): VecLike {
  return Mat.applyToPoint(editor.getShapePageTransform(target), Box.center(editor.getShapeGeometry(target).bodyBounds))
}

/** Where a non-precise terminal lands: on the outline, on the line from `from` to the target center. */
function outlinePoint(editor: Editor, target: ShapeRecord, from: VecLike, aim: VecLike, gap: number): VecLike {
  const M = editor.getShapePageTransform(target)
  const inv = Mat.invert(M)
  const geo = editor.getShapeGeometry(target)
  const lf = Mat.applyToPoint(inv, from)
  const la = Mat.applyToPoint(inv, aim)
  if (geo.containsPoint(lf)) return aim
  // Extend the segment past the aim so we always cross the far side too.
  const far = Vec.add(la, Vec.mul(Vec.uni(Vec.sub(la, lf)), Math.max(geo.bounds.w, geo.bounds.h) + 10))
  const hits = geo.intersectSegment(lf, far)
  if (!hits.length) return aim
  let best = hits[0]!
  for (const h of hits) if (Vec.dist2(h, lf) < Vec.dist2(best, lf)) best = h
  const page = Mat.applyToPoint(M, best)
  return Vec.dist(page, from) > gap ? Vec.nudge(page, from, gap) : page
}

/**
 * The shape a binding really attaches an arrow to, or undefined when it must be ignored: the target is gone, is the
 * arrow itself, is not bindable (arrows never are: two arrows bound to each other, or to themselves, would make each
 * one's outline depend on the other's), or lives on another page (positions on different pages mean nothing together).
 */
export function boundTarget(editor: Editor, arrow: ShapeRecord, binding: ArrowBinding | undefined): ShapeRecord | undefined {
  if (!binding || binding.toId === arrow.id) return undefined
  const target = editor.getShape(binding.toId)
  if (!target || target.pageId !== arrow.pageId || !editor.getShapeUtil(target).canBind(target)) return undefined
  return target
}

/**
 * The side of `target` that faces `pagePoint`, measured in the target's own frame so a rotated target keeps its sides.
 * `point` is the middle of that side and `normal` the unit direction leaving it, both in page space.
 */
export function facingSide(editor: Editor, target: ShapeRecord, pagePoint: VecLike): { point: VecLike; normal: VecLike } {
  const M = editor.getShapePageTransform(target)
  const b = editor.getShapeGeometry(target).bodyBounds
  const c = Box.center(b)
  const l = Mat.applyToPoint(Mat.invert(M), pagePoint)
  const nx = (l.x - c.x) / Math.max(1, b.w / 2)
  const ny = (l.y - c.y) / Math.max(1, b.h / 2)
  const horizontal = Math.abs(nx) >= Math.abs(ny)
  const dir = horizontal ? { x: nx > 0 ? 1 : -1, y: 0 } : { x: 0, y: ny > 0 ? 1 : -1 }
  const edge = horizontal ? { x: dir.x > 0 ? b.x + b.w : b.x, y: c.y } : { x: c.x, y: dir.y > 0 ? b.y + b.h : b.y }
  const origin = Mat.applyToPoint(M, { x: 0, y: 0 })
  return { point: Mat.applyToPoint(M, edge), normal: Vec.uni(Vec.sub(Mat.applyToPoint(M, dir), origin)) }
}

/** Page positions of both arrow terminals given current bindings. */
export function resolveArrowTerminals(editor: Editor, arrow: ArrowShape): { start: VecLike; end: VecLike } {
  const M = editor.getShapePageTransform(arrow)
  const bindings = editor.getArrowBindings(arrow.id)
  const raw = {
    start: Mat.applyToPoint(M, arrow.props.start),
    end: Mat.applyToPoint(M, arrow.props.end),
  }
  const res = { ...raw }
  const targets: Partial<Record<'start' | 'end', ShapeRecord>> = {}
  for (const t of ['start', 'end'] as const) {
    const b = bindings[t]
    const target = boundTarget(editor, arrow, b)
    if (!b || !target) continue
    targets[t] = target
    if (b.props.isPrecise) res[t] = anchorPage(editor, target, b.props.anchor)
  }
  const gap = ARROW_GAP
  const elbow = arrow.props.arrowKind === 'elbow'
  const mid = elbow ? [] : (arrow.props.mid ?? []).map((m) => Mat.applyToPoint(M, m))
  for (const t of ['start', 'end'] as const) {
    const b = bindings[t]
    const target = targets[t]
    if (!b || !target || b.props.isPrecise) continue
    const other = t === 'start' ? 'end' : 'start'
    const otherBinding = bindings[other]
    const otherTarget = targets[other]
    // Aim along the first/last segment: toward the neighboring point, or the far end when there are none.
    const neighbor = t === 'start' ? mid[0] : mid[mid.length - 1]
    if (!neighbor && otherTarget && otherBinding && !otherBinding.props.isPrecise && otherTarget.id === target.id) {
      // Both ends float on the same shape: aiming each at the other's center would collapse the arrow to one point. A short
      // stub leaves the right side of the shape (its own right, so a turned shape keeps it) and points back at it.
      const body = editor.getShapeGeometry(target).bodyBounds
      const right = Mat.applyToPoint(editor.getShapePageTransform(target), { x: body.x + body.w + 1000, y: body.y + body.h / 2 })
      const side = facingSide(editor, target, right)
      res[t] = Vec.add(side.point, Vec.mul(side.normal, t === 'start' ? gap + ARROW_STUB : gap))
      continue
    }
    const from = neighbor ?? (otherTarget && otherBinding && !otherBinding.props.isPrecise ? centerPage(editor, otherTarget) : res[other])
    const aim = centerPage(editor, target)
    if (elbow) {
      // Leave from the side facing the other end (in the target's own frame, so a rotated target is left from its edge).
      const side = facingSide(editor, target, from)
      res[t] = Vec.add(side.point, Vec.mul(side.normal, gap))
      continue
    }
    res[t] = outlinePoint(editor, target, from, aim, gap)
  }
  return res
}

/** Arrow record with terminals moved to follow its bindings (or null when nothing changed). */
export function computeArrowUpdate(editor: Editor, arrow: ArrowShape): ArrowShape | null {
  const bindings = editor.getArrowBindings(arrow.id)
  if (!bindings.start && !bindings.end) return null
  const { start, end } = resolveArrowTerminals(editor, arrow)
  const inv = Mat.invert(editor.getShapePageTransform(arrow))
  const ls = Mat.applyToPoint(inv, start)
  const le = Mat.applyToPoint(inv, end)
  if (![ls.x, ls.y, le.x, le.y].every(Number.isFinite)) return null
  if (Vec.equals(ls, arrow.props.start, 0.01) && Vec.equals(le, arrow.props.end, 0.01)) return null
  // Rounding scales by 1000 first, so a huge but finite coordinate can overflow there: test what is stored.
  const fs = Vec.toFixed(ls, 3)
  const fe = Vec.toFixed(le, 3)
  if (![fs.x, fs.y, fe.x, fe.y].every(Number.isFinite)) return null
  return { ...arrow, props: { ...arrow.props, start: fs, end: fe } }
}

/** The shape (and anchor) an arrow end would bind to at `pagePoint`. */
export function getBindingCandidate(editor: Editor, pagePoint: VecLike, arrowId: string): BindingCandidate | null {
  const margin = 10 / editor.zoom
  // The spatial index narrows a big page to the shapes near the pointer: this runs on every move of an arrow end.
  const shapes = editor.getShapesNear(Box.expand({ x: pagePoint.x, y: pagePoint.y, w: 0, h: 0 }, margin))
  const arrowGroups = editor.getShape(arrowId)?.groupIds ?? []
  // Topmost first, without copying the list on every pointer move.
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!
    if (s.id === arrowId || editor.isShapeHidden(s)) continue
    const util = editor.getShapeUtil(s)
    if (!util.canBind(s)) continue
    if (s.groupIds.length && arrowGroups.some((g) => s.groupIds.includes(g))) continue
    const geo = editor.getShapeGeometry(s)
    const inv = Mat.invert(editor.getShapePageTransform(s))
    const lp = Mat.applyToPoint(inv, pagePoint)
    if (!Box.containsPoint(geo.bounds, lp, margin)) continue
    const outlines = geo.outlines
    let edgeDist = Infinity
    let nearest: VecLike = lp
    for (const o of outlines) {
      const q = o.nearestPoint(lp)
      const d = Vec.dist(q, lp)
      if (d < edgeDist) {
        edgeDist = d
        nearest = q
      }
    }
    // A frame's inside is canvas (`hitInsideHollow`): an arrow drawn there binds to what it points at, not to the frame around it.
    const inside = geo.containsPoint(lp) && util.hitInsideHollow(s)
    if (!inside && edgeDist > margin) continue
    const b = geo.bodyBounds
    if (edgeDist <= margin * 0.9) {
      return { target: s, anchor: { x: b.w ? (nearest.x - b.x) / b.w : 0.5, y: b.h ? (nearest.y - b.y) / b.h : 0.5 }, isPrecise: true }
    }
    return { target: s, anchor: { x: 0.5, y: 0.5 }, isPrecise: false }
  }
  return null
}

export function bindingsFor(editor: Editor, arrowId: string): { start?: ArrowBinding; end?: ArrowBinding } {
  return editor.getArrowBindings(arrowId)
}
