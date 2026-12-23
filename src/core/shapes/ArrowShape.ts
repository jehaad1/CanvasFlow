import type { BindingRecord, ShapeRecord } from '../store/records'
import { Geometry, GroupGeometry, rectVertices, sampleCatmullRom } from '../geometry/Geometry'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { pointAlongPolyline, polylineLength } from '../geometry/intersect'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { ArrowheadStyle, ArrowKindStyle, DashStyle, DirStyle, SizeStyle, SketchStyle } from '../styles'
import { LINE_HEIGHT, strokeWidthFor } from '../styles'
import type { HandleDragInfo, RenderContext, ResizeInfo, ShapeHandle, TextEditInfo } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'
import { arrowheadGeometries, arrowheadInset, arrowheadNode, labelNode, linearPathD, strokeAttrs } from './shared'
import { constrain, isPoint, shiftAnchorIndex, tipAngle, validPoints, vertexHandles } from './linear'
import { randomSeed } from '../utils/random'
import { boundTarget, facingSide } from '../editor/arrows'
import { Mat } from '../math/mat'

export interface ArrowProps {
  start: VecLike
  end: VecLike
  /** Points between `start` and `end` (local space). Any number: charts, zig-zags, routed curves. */
  mid: VecLike[]
  /** straight: sharp corners, curved: smooth curve through every point, elbow: right angles (ignores `mid`). */
  arrowKind: ArrowKindStyle
  arrowheadStart: ArrowheadStyle
  arrowheadEnd: ArrowheadStyle
  color: string
  size: SizeStyle
  dash: DashStyle
  sketch: SketchStyle
  text: string
  dir: DirStyle
  font: string
  fontSize: number
  /** 0..1 along the body. */
  labelPosition: number
  seed: number
}

export type ArrowShape = ShapeRecord<ArrowProps, 'arrow'>

export interface ArrowBindingProps {
  terminal: 'start' | 'end'
  /** Anchor in the target's local bounds, normalized 0..1. */
  anchor: VecLike
  /** Precise: end exactly at the anchor. Otherwise aim at the center and stop at the outline. */
  isPrecise: boolean
}

export type ArrowBinding = BindingRecord<ArrowBindingProps>

type Dir = { x: number; y: number }

export function elbowRoute(s: VecLike, e: VecLike, dS: Dir, dE: Dir, stub = 24): VecLike[] {
  const S1 = Vec.add(s, Vec.mul(dS, stub))
  const E1 = Vec.add(e, Vec.mul(dE, stub))
  const hS = dS.x !== 0
  const hE = dE.x !== 0
  let pts: VecLike[]
  if (hS && hE) {
    const m = (S1.x + E1.x) / 2
    const goesForward = Math.sign(e.x - s.x) === Math.sign(dS.x) || Math.abs(e.x - s.x) < 1
    if (dS.x === dE.x) {
      // Both ends leave the same side: go past both stubs, so the last leg reaches the end from outside, not through its shape.
      const x = dS.x > 0 ? Math.max(S1.x, E1.x) : Math.min(S1.x, E1.x)
      pts = [s, { x, y: s.y }, { x, y: e.y }, e]
    } else
      pts = goesForward
        ? [s, { x: m, y: s.y }, { x: m, y: e.y }, e]
        : [s, S1, { x: S1.x, y: (S1.y + E1.y) / 2 }, { x: E1.x, y: (S1.y + E1.y) / 2 }, E1, e]
  } else if (!hS && !hE) {
    const m = (S1.y + E1.y) / 2
    const goesForward = Math.sign(e.y - s.y) === Math.sign(dS.y) || Math.abs(e.y - s.y) < 1
    if (dS.y === dE.y) {
      const y = dS.y > 0 ? Math.max(S1.y, E1.y) : Math.min(S1.y, E1.y)
      pts = [s, { x: s.x, y }, { x: e.x, y }, e]
    } else
      pts = goesForward
        ? [s, { x: s.x, y: m }, { x: e.x, y: m }, e]
        : [s, S1, { x: (S1.x + E1.x) / 2, y: S1.y }, { x: (S1.x + E1.x) / 2, y: E1.y }, E1, e]
  } else if (hS) {
    pts = [s, { x: e.x, y: s.y }, e]
    if (Math.sign(e.x - s.x) !== Math.sign(dS.x) || Math.sign(s.y - e.y) !== Math.sign(dE.y)) pts = [s, S1, { x: S1.x, y: E1.y }, E1, e]
  } else {
    pts = [s, { x: s.x, y: e.y }, e]
    if (Math.sign(e.y - s.y) !== Math.sign(dS.y) || Math.sign(s.x - e.x) !== Math.sign(dE.x)) pts = [s, S1, { x: E1.x, y: S1.y }, E1, e]
  }
  // Drop duplicate and collinear points.
  const out: VecLike[] = []
  for (const p of pts) {
    const last = out[out.length - 1]
    if (last && Vec.dist(last, p) < 0.5) continue
    if (out.length >= 2) {
      const a = out[out.length - 2]!
      const b = out[out.length - 1]!
      if ((Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5)) out.pop()
    }
    out.push(p)
  }
  return out
}

function axisDir(v: VecLike): Dir {
  return Math.abs(v.x) >= Math.abs(v.y) ? { x: Math.sign(v.x) || 1, y: 0 } : { x: 0, y: Math.sign(v.y) || 1 }
}

export class ArrowShapeUtil extends ShapeUtil<ArrowShape> {
  static override type = 'arrow'
  /** @internal */
  static pureOutline = true

  override sanitizeProps(props: ArrowProps): ArrowProps {
    const d = this.getDefaultProps()
    const mid = validPoints(props.mid) ?? []
    if (isPoint(props.start) && isPoint(props.end) && mid === props.mid) return props
    return { ...props, start: isPoint(props.start) ? props.start : d.start, end: isPoint(props.end) ? props.end : d.end, mid }
  }

  getDefaultProps(): ArrowProps {
    return {
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      mid: [],
      arrowKind: 'straight',
      arrowheadStart: 'none',
      arrowheadEnd: 'arrow',
      color: 'black',
      size: 'm',
      dash: 'solid',
      sketch: 1,
      text: '',
      dir: 'auto',
      font: 'hand',
      fontSize: 20,
      labelPosition: 0.5,
      seed: randomSeed(),
    }
  }

  override onBeforeCreate(shape: ArrowShape): ArrowShape {
    return shape.props.seed ? shape : { ...shape, props: { ...shape.props, seed: randomSeed() } }
  }

  /** Exit directions for elbow routing, in local space. */
  elbowDirs(shape: ArrowShape): { dS: Dir; dE: Dir } {
    const { start, end } = shape.props
    const delta = Vec.sub(end, start)
    let dS = axisDir(delta)
    let dE = axisDir(Vec.neg(delta))
    const bindings = this.editor.getArrowBindings(shape.id)
    const inv = Mat.invert(this.editor.getShapePageTransform(shape))
    const sideDir = (b: ArrowBinding | undefined, local: VecLike): Dir | null => {
      const target = boundTarget(this.editor, shape, b)
      if (!target) return null
      const page = Mat.applyToPoint(this.editor.getShapePageTransform(shape), local)
      // The side is read in the target's own frame, the same way the terminal was placed on it.
      const { normal } = facingSide(this.editor, target, page)
      const l = Vec.sub(Mat.applyToPoint(inv, Vec.add(page, normal)), Mat.applyToPoint(inv, page))
      return axisDir(l)
    }
    dS = sideDir(bindings.start, start) ?? dS
    dE = sideDir(bindings.end, end) ?? dE
    return { dS, dE }
  }

  /** Every point the path passes through, in order. Elbow arrows route between the two ends instead. */
  vertices(shape: ArrowShape): VecLike[] {
    const { start, end, mid } = shape.props
    return [start, ...(mid ?? []), end]
  }

  /** Body polyline in local space (curves are sampled). */
  body(shape: ArrowShape): VecLike[] {
    const { start, end, arrowKind } = shape.props
    if (arrowKind === 'elbow') {
      const { dS, dE } = this.elbowDirs(shape)
      return elbowRoute(start, end, dS, dE)
    }
    const v = this.vertices(shape)
    return arrowKind === 'curved' && v.length > 2 ? sampleCatmullRom(v) : v
  }

  labelLayout(shape: ArrowShape) {
    return this.editor.measureText(shape.props.text, { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT }, 240)
  }

  labelBox(shape: ArrowShape) {
    const pts = this.body(shape)
    const c = pointAlongPolyline(pts, shape.props.labelPosition)
    const layout = this.labelLayout(shape)
    const w = Math.max(layout.w, shape.props.fontSize * 0.6) + 8
    const h = layout.h + 4
    return { x: c.x - w / 2, y: c.y - h / 2, w, h, layout }
  }

  getGeometry(shape: ArrowShape) {
    const sw = strokeWidthFor(shape.props.size)
    const pts = this.body(shape)
    const body = new Geometry(pts, { isClosed: false, isFilled: false, strokeRadius: sw / 2 })
    // The heads, where render draws them (a path shorter than half a unit has none).
    const heads = pts.length >= 2 && polylineLength(pts) > 0.5 ? arrowheadGeometries(pts, shape.props.arrowheadStart, shape.props.arrowheadEnd, sw) : []
    if (!shape.props.text) return heads.length ? new GroupGeometry([body, ...heads]) : body
    const b = this.labelBox(shape)
    return new GroupGeometry([body, new Geometry(rectVertices(b.w, b.h, b.x, b.y), { isClosed: true, isFilled: true, isLabel: true }), ...heads])
  }

  render(shape: ArrowShape, ctx: RenderContext): RenderNode {
    const p = shape.props
    const sw = strokeWidthFor(p.size)
    const body = this.body(shape)
    const children: RenderNode[] = []
    if (body.length >= 2 && polylineLength(body) > 0.5) {
      const a0 = tipAngle(body, true)
      const a1 = tipAngle(body, false)
      // Draw the line itself shorter under filled heads so caps don't poke through.
      const path = p.arrowKind === 'elbow' ? body : this.vertices(shape)
      const verts = path.slice()
      const insetS = arrowheadInset(p.arrowheadStart, sw)
      const insetE = arrowheadInset(p.arrowheadEnd, sw)
      if (insetS && Vec.dist(verts[0]!, verts[1]!) > insetS) verts[0] = Vec.nudge(verts[0]!, verts[1]!, insetS)
      const n = verts.length
      if (insetE && Vec.dist(verts[n - 1]!, verts[n - 2]!) > insetE) verts[n - 1] = Vec.nudge(verts[n - 1]!, verts[n - 2]!, insetE)
      children.push({ type: 'path', d: linearPathD(verts, p.arrowKind === 'curved', p, sw), ...strokeAttrs(p, sw) })
      children.push(arrowheadNode(p.arrowheadStart, body[0]!, a0, sw, p.color, 'background') as RenderNode)
      children.push(arrowheadNode(p.arrowheadEnd, body[body.length - 1]!, a1, sw, p.color, 'background') as RenderNode)
    }
    if (p.text && !ctx.isEditing) {
      const b = this.labelBox(shape)
      // The line stops under the label (a background-colored plate), so dashes never run through the words.
      children.push({ type: 'rect', x: b.x, y: b.y, w: b.w, h: b.h, r: 4, fill: 'background', stroke: 'none' })
      children.push(
        labelNode(b.layout, { x: b.x, y: b.y + 2, w: b.w, h: b.h - 4 }, { ...p, align: 'middle', verticalAlign: 'middle' }, { halo: 'background', dir: this.editor.resolveDirection(p.dir, b.layout.lines.join(' ')) }),
      )
    }
    return g(children)
  }

  override hideSelectionBounds() {
    return true
  }
  override hideRotateHandle() {
    return true
  }
  override canBind() {
    return false
  }
  override canSnap() {
    return false
  }

  override getHandles(shape: ArrowShape): ShapeHandle[] {
    if (shape.props.arrowKind === 'elbow') {
      const { start, end } = shape.props
      return [
        { id: 'start', type: 'vertex', x: start.x, y: start.y, canBind: true, canSnap: true },
        { id: 'end', type: 'vertex', x: end.x, y: end.y, canBind: true, canSnap: true },
      ]
    }
    return vertexHandles(this.vertices(shape), (i, n) => (i === 0 ? 'start' : i === n - 1 ? 'end' : `v${i}`), { bind: true, curved: shape.props.arrowKind === 'curved' })
  }

  override onHandleDrag(shape: ArrowShape, info: HandleDragInfo): Partial<ArrowShape> {
    const initial = info.initial as ArrowShape
    const verts = this.vertices(initial)
    const id = info.handle.id
    const mid = (initial.props.mid ?? []).slice()
    // A virtual midpoint becomes a new vertex between its neighbors.
    if (id.startsWith('m')) {
      const i = parseInt(id.slice(1), 10)
      mid.splice(i, 0, { x: info.point.x, y: info.point.y })
      return { props: { ...shape.props, mid } }
    }
    const index = id === 'start' ? 0 : id === 'end' ? verts.length - 1 : parseInt(id.slice(1), 10)
    const point = constrain(verts[shiftAnchorIndex(index)], info.point, info.isShift)
    if (index === 0) return { props: { ...shape.props, start: { x: point.x, y: point.y } } }
    if (index === verts.length - 1) return { props: { ...shape.props, end: { x: point.x, y: point.y } } }
    mid[index - 1] = { x: point.x, y: point.y }
    return { props: { ...shape.props, mid } }
  }

  /** Double-clicking a middle point removes it. */
  override onHandleDoubleClick(shape: ArrowShape, handle: ShapeHandle): Partial<ArrowShape> | void {
    if (!handle.id.startsWith('v')) return
    const mid = (shape.props.mid ?? []).slice()
    mid.splice(parseInt(handle.id.slice(1), 10) - 1, 1)
    return { props: { ...shape.props, mid } }
  }

  override onResize(shape: ArrowShape, info: ResizeInfo): Partial<ArrowShape> {
    const { start, end, mid } = shape.props
    const scale = (p: VecLike) => ({ x: p.x * info.scaleX, y: p.y * info.scaleY })
    return { props: { ...shape.props, start: scale(start), end: scale(end), mid: (mid ?? []).map(scale) } }
  }

  override canEditText() {
    return true
  }
  override getText(shape: ArrowShape) {
    return shape.props.text
  }
  override setText(shape: ArrowShape, text: string): Partial<ArrowShape> {
    return { props: { ...shape.props, text } }
  }
  override getTextEditInfo(shape: ArrowShape): TextEditInfo {
    const b = this.labelBox({ ...shape, props: { ...shape.props, text: shape.props.text || ' ' } })
    return {
      box: { x: b.x, y: b.y, w: Math.max(b.w, 40), h: b.h },
      style: { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT },
      align: 'middle',
      dir: shape.props.dir,
      verticalAlign: 'middle',
      color: shape.props.color,
      autoWidth: true,
      background: 'background',
    }
  }

  override getName(shape: ArrowShape) {
    return shape.props.text ? `Arrow: ${shape.props.text.slice(0, 40)}` : 'Arrow'
  }
}
