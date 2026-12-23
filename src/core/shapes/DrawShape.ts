import type { ShapeRecord } from '../store/records'
import { Geometry } from '../geometry/Geometry'
import type { VecLike } from '../math/vec'
import { getStrokeOutline } from '../geometry/freehand'
import { polylineToPath, smoothOutlinePath, smoothPath } from '../geometry/path'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { DashStyle, FillStyle, SizeStyle } from '../styles'
import { dashArray, drawWidthFor, highlightWidthFor } from '../styles'
import type { RenderContext, ResizeInfo } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'
import { fillPaint } from './shared'
import { validPoints } from './linear'

export interface DrawProps {
  /** Local points; z = pressure (0..1). */
  points: VecLike[]
  color: string
  fillColor: string
  fill: FillStyle
  size: SizeStyle
  dash: DashStyle
  isComplete: boolean
  isClosed: boolean
  /** Real pressure from a pen (don't simulate). */
  isPen: boolean
  /** Uniform scale applied by resizing (keeps stroke width proportional). */
  scale: number
}

export type DrawShape = ShapeRecord<DrawProps, 'draw'>

export interface HighlightProps {
  points: VecLike[]
  color: string
  size: SizeStyle
  isComplete: boolean
  isPen: boolean
  scale: number
}

export type HighlightShape = ShapeRecord<HighlightProps, 'highlight'>

/** A usable stroke scale: stored values that are zero, negative or not finite mean "unscaled". */
function strokeScale(scale: number | undefined): number {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
}

function scalePoints(points: VecLike[], sx: number, sy: number): VecLike[] {
  return points.map((p) => (p.z === undefined ? { x: p.x * sx, y: p.y * sy } : { x: p.x * sx, y: p.y * sy, z: p.z }))
}

/**
 * New stroke scale after a resize. A corner drag grows or shrinks the whole drawing, so the pen thickness follows
 * (geometric mean of the two axes: exact for a uniform resize). A side handle only stretches, which leaves the stroke
 * alone, like text. `width()` feeds both `getGeometry` and `render`, so the two stay identical. Flips are |scale| 1.
 */
function nextStrokeScale(current: number | undefined, info: ResizeInfo): number {
  const base = strokeScale(current)
  if (!info.handle.includes('_')) return base
  const k = Math.sqrt(Math.abs(info.scaleX * info.scaleY))
  return Math.min(50, Math.max(0.1, base * (k || 1)))
}

export class DrawShapeUtil extends ShapeUtil<DrawShape> {
  static override type = 'draw'
  /** @internal */
  static pureOutline = true

  override sanitizeProps(props: DrawProps): DrawProps {
    const points = validPoints(props.points)
    return points === props.points ? props : { ...props, points: points ?? [] }
  }

  getDefaultProps(): DrawProps {
    return {
      points: [],
      color: 'black',
      fillColor: 'auto',
      fill: 'none',
      size: 'm',
      dash: 'solid',
      isComplete: false,
      isClosed: false,
      isPen: false,
      scale: 1,
    }
  }

  width(shape: DrawShape) {
    return drawWidthFor(shape.props.size) * strokeScale(shape.props.scale)
  }

  getGeometry(shape: DrawShape) {
    const pts = shape.props.points.length ? shape.props.points : [{ x: 0, y: 0 }]
    return new Geometry(pts.length === 1 ? [pts[0]!, pts[0]!] : pts, {
      isClosed: shape.props.isClosed,
      isFilled: shape.props.isClosed && shape.props.fill !== 'none',
      strokeRadius: this.width(shape) / 2,
    })
  }

  render(shape: DrawShape, _ctx: RenderContext): RenderNode {
    const p = shape.props
    const w = this.width(shape)
    const children: RenderNode[] = []
    const fill = p.isClosed ? fillPaint(p) : undefined
    if (fill && p.points.length > 2) children.push({ type: 'path', d: smoothPath(p.points, true), fill, stroke: 'none' })
    if (p.dash !== 'solid') {
      children.push({
        type: 'path',
        d: p.points.length > 2 ? smoothPath(p.points, p.isClosed) : polylineToPath(p.points, false),
        stroke: p.color,
        strokeWidth: w * 0.7,
        dash: dashArray(p.dash, w * 0.7),
        fill: 'none',
        lineCap: 'round',
        lineJoin: 'round',
      })
    } else {
      const outline = getStrokeOutline(p.isClosed && p.points.length ? [...p.points, p.points[0]!] : p.points, {
        size: w,
        thinning: p.isPen ? 0.6 : 0.5,
        simulatePressure: !p.isPen,
        smoothing: 0.5,
        streamline: 0.4,
        last: p.isComplete,
      })
      children.push({ type: 'path', d: smoothOutlinePath(outline), fill: p.color, stroke: 'none' })
    }
    return g(children)
  }

  override onResize(shape: DrawShape, info: ResizeInfo): Partial<DrawShape> {
    return {
      props: {
        ...shape.props,
        // After a negative scale the points stay relative to the same origin; the editor repositions.
        points: scalePoints(shape.props.points, info.scaleX, info.scaleY),
        scale: nextStrokeScale(shape.props.scale, info),
      },
    }
  }

  override getName() {
    return 'Drawing'
  }
}

export class HighlightShapeUtil extends ShapeUtil<HighlightShape> {
  static override type = 'highlight'
  /** @internal */
  static pureOutline = true

  override sanitizeProps(props: HighlightProps): HighlightProps {
    const points = validPoints(props.points)
    return points === props.points ? props : { ...props, points: points ?? [] }
  }

  getDefaultProps(): HighlightProps {
    return { points: [], color: 'yellow', size: 'm', isComplete: false, isPen: false, scale: 1 }
  }

  width(shape: HighlightShape) {
    return highlightWidthFor(shape.props.size) * strokeScale(shape.props.scale)
  }

  getGeometry(shape: HighlightShape) {
    const pts = shape.props.points.length ? shape.props.points : [{ x: 0, y: 0 }]
    return new Geometry(pts.length === 1 ? [pts[0]!, pts[0]!] : pts, {
      isClosed: false,
      isFilled: false,
      strokeRadius: this.width(shape) / 2,
    })
  }

  render(shape: HighlightShape): RenderNode {
    const p = shape.props
    const outline = getStrokeOutline(p.points, {
      size: this.width(shape),
      thinning: 0,
      simulatePressure: false,
      smoothing: 0.5,
      streamline: 0.5,
      last: p.isComplete,
    })
    return g([{ type: 'path', d: smoothOutlinePath(outline), fill: `${p.color}/highlight`, stroke: 'none', blend: 'multiply', opacity: 0.85 }])
  }

  override onResize(shape: HighlightShape, info: ResizeInfo): Partial<HighlightShape> {
    return {
      props: { ...shape.props, points: scalePoints(shape.props.points, info.scaleX, info.scaleY), scale: nextStrokeScale(shape.props.scale, info) },
    }
  }

  override getName() {
    return 'Highlight'
  }
}
