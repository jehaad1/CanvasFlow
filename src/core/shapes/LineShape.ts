import type { ShapeRecord } from '../store/records'
import { Geometry, GroupGeometry, sampleCatmullRom } from '../geometry/Geometry'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { roughnessForLevel, sketchPolyline, smoothPath } from '../geometry/path'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { ArrowheadStyle, ArrowKindStyle, DashStyle, FillStyle, SizeStyle, SketchStyle } from '../styles'
import { strokeWidthFor } from '../styles'
import type { HandleDragInfo, ResizeInfo, ShapeHandle } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'
import { arrowheadGeometries, arrowheadInset, arrowheadNode, fillPaint, linearPathD, polygonNodes, strokeAttrs } from './shared'
import { constrain, shiftAnchorIndex, tipAngle, validPoints, vertexHandles } from './linear'
import { randomSeed } from '../utils/random'

export interface LineProps {
  points: VecLike[]
  color: string
  fillColor: string
  fill: FillStyle
  size: SizeStyle
  dash: DashStyle
  sketch: SketchStyle
  /** straight: sharp corners, curved: smooth curve through every point. */
  arrowKind: Exclude<ArrowKindStyle, 'elbow'>
  arrowheadStart: ArrowheadStyle
  arrowheadEnd: ArrowheadStyle
  closed: boolean
  seed: number
}

export type LineShape = ShapeRecord<LineProps, 'line'>

export class LineShapeUtil extends ShapeUtil<LineShape> {
  static override type = 'line'
  /** @internal */
  static pureOutline = true

  override sanitizeProps(props: LineProps): LineProps {
    const points = validPoints(props.points)
    if (points === props.points) return props
    // A line with no usable point at all falls back to the default one.
    return { ...props, points: points && points.length ? points : this.getDefaultProps().points }
  }

  getDefaultProps(): LineProps {
    return {
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      color: 'black',
      fillColor: 'auto',
      fill: 'none',
      size: 'm',
      dash: 'solid',
      sketch: 1,
      arrowKind: 'straight',
      arrowheadStart: 'none',
      arrowheadEnd: 'none',
      closed: false,
      seed: randomSeed(),
    }
  }

  override onBeforeCreate(shape: LineShape): LineShape {
    return shape.props.seed ? shape : { ...shape, props: { ...shape.props, seed: randomSeed() } }
  }

  outline(shape: LineShape): VecLike[] {
    const pts = shape.props.points
    if (shape.props.arrowKind === 'curved' && pts.length > 2) return sampleCatmullRom(pts, 12, !!shape.props.closed)
    return pts
  }

  getGeometry(shape: LineShape) {
    const sw = strokeWidthFor(shape.props.size)
    const pts = this.outline(shape)
    const body = new Geometry(pts, {
      isClosed: shape.props.closed,
      isFilled: shape.props.closed && shape.props.fill !== 'none',
      strokeRadius: sw / 2,
    })
    // Heads belong to open paths only (a closed line draws none).
    if (shape.props.closed || pts.length < 2) return body
    const heads = arrowheadGeometries(pts, shape.props.arrowheadStart, shape.props.arrowheadEnd, sw)
    return heads.length ? new GroupGeometry([body, ...heads]) : body
  }

  render(shape: LineShape): RenderNode {
    const p = shape.props
    const sw = strokeWidthFor(p.size)
    const curved = p.arrowKind === 'curved' && p.points.length > 2
    if (p.closed) {
      if (!curved) return g(polygonNodes(p.points, true, { ...p, edges: 'sharp' }))
      const d = smoothPath(p.points, true)
      const rough = roughnessForLevel(p.sketch) > 0 && p.dash === 'solid'
      const stroke = rough
        ? sketchPolyline(this.outline(shape), true, { seed: p.seed, roughness: roughnessForLevel(p.sketch) * 0.6, strokeWidth: sw })
        : d
      const fill = fillPaint(p)
      return g([fill ? { type: 'path', d, fill, stroke: 'none' } : null, { type: 'path', d: stroke, ...strokeAttrs(p) }])
    }
    const hasHeads = p.arrowheadStart !== 'none' || p.arrowheadEnd !== 'none'
    if (!curved && !hasHeads) return g(polygonNodes(p.points, false, { ...p, fill: 'none', edges: 'sharp' }))
    if (p.points.length < 2) return g([])
    const body = this.outline(shape)
    const verts = p.points.slice()
    const n = verts.length
    const insetS = arrowheadInset(p.arrowheadStart, sw)
    const insetE = arrowheadInset(p.arrowheadEnd, sw)
    if (insetS && Vec.dist(verts[0]!, verts[1]!) > insetS) verts[0] = Vec.nudge(verts[0]!, verts[1]!, insetS)
    if (insetE && Vec.dist(verts[n - 1]!, verts[n - 2]!) > insetE) verts[n - 1] = Vec.nudge(verts[n - 1]!, verts[n - 2]!, insetE)
    return g([
      { type: 'path', d: linearPathD(verts, curved, p, sw), ...strokeAttrs(p) },
      arrowheadNode(p.arrowheadStart, body[0]!, tipAngle(body, true), sw, p.color, 'background'),
      arrowheadNode(p.arrowheadEnd, body[body.length - 1]!, tipAngle(body, false), sw, p.color, 'background'),
    ])
  }

  override hideSelectionBounds(shape: LineShape) {
    return shape.props.points.length === 2
  }

  override hideRotateHandle(shape: LineShape) {
    return shape.props.points.length === 2
  }

  override getHandles(shape: LineShape): ShapeHandle[] {
    return vertexHandles(shape.props.points, (i) => `v${i}`, { closed: shape.props.closed, curved: shape.props.arrowKind === 'curved' })
  }

  override onHandleDrag(shape: LineShape, info: HandleDragInfo): Partial<LineShape> {
    const pts = (info.initial as LineShape).props.points.slice()
    const id = info.handle.id
    const idx = parseInt(id.slice(1), 10)
    if (id.startsWith('v')) {
      const point = constrain(pts[shiftAnchorIndex(idx)], info.point, info.isShift)
      pts[idx] = { x: point.x, y: point.y }
      // Dragging an end onto the other end closes the shape.
      let closed = shape.props.closed
      if (!closed && pts.length > 2 && (idx === pts.length - 1 || idx === 0)) {
        const other = idx === 0 ? pts[pts.length - 1]! : pts[0]!
        if (Vec.dist(other, point) < 8 / this.editor.zoom) {
          pts.splice(idx, 1)
          closed = true
        }
      }
      return { props: { ...shape.props, points: pts, closed } }
    }
    // Virtual midpoint: insert a new vertex.
    pts.splice(idx + 1, 0, { x: info.point.x, y: info.point.y })
    return { props: { ...shape.props, points: pts } }
  }

  override onHandleDoubleClick(shape: LineShape, handle: ShapeHandle): Partial<LineShape> | void {
    if (!handle.id.startsWith('v') || shape.props.points.length <= 2) return
    const idx = parseInt(handle.id.slice(1), 10)
    const pts = shape.props.points.slice()
    pts.splice(idx, 1)
    return { props: { ...shape.props, points: pts } }
  }

  override onResize(shape: LineShape, info: ResizeInfo): Partial<LineShape> {
    return { props: { ...shape.props, points: shape.props.points.map((p) => ({ x: p.x * info.scaleX, y: p.y * info.scaleY })) } }
  }

  override getName() {
    return 'Line'
  }
}
