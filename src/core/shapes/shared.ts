import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { Paint, RenderNode, StrokeAttrs, TextNode } from '../render/nodes'
import { dashArray, LINE_HEIGHT, strokeWidthFor } from '../styles'
import type { ArrowheadStyle, DashStyle, FillStyle, SizeStyle } from '../styles'
import { ellipsePath, polylineToPath, roundedPolygonPath, roughnessForLevel, sketchEllipse, sketchPolyline, smoothPath } from '../geometry/path'
import { Geometry, sampleCatmullRom } from '../geometry/Geometry'
import { convexHull } from '../geometry/intersect'
import { g } from '../render/nodes'
import type { BoxLike } from '../math/box'
import type { TextLayout } from '../text'
import { tipAngle } from './linear'

export interface StrokeProps {
  color: string
  size: SizeStyle
  dash: DashStyle
  sketch?: number
  seed?: number
}

export interface FillProps {
  fill: FillStyle
  fillColor?: string
  color: string
}

export function fillPaint(p: FillProps): Paint | undefined {
  const base = !p.fillColor || p.fillColor === 'auto' ? p.color : p.fillColor
  switch (p.fill) {
    case 'none':
      return undefined
    case 'semi':
      return `${base}/semi`
    case 'solid':
      return !p.fillColor || p.fillColor === 'auto' ? `${p.color}/note` : p.fillColor
    case 'hachure':
    case 'cross-hatch':
    case 'dots':
      return { pattern: p.fill, color: base }
  }
  return undefined
}

export function strokeAttrs(p: StrokeProps, width = strokeWidthFor(p.size)): StrokeAttrs {
  return {
    stroke: p.color,
    strokeWidth: width,
    dash: dashArray(p.dash, width),
    lineCap: 'round',
    lineJoin: 'round',
    fill: 'none',
  }
}

/** Fill + stroke nodes for a polygon, optionally sketchy and with rounded corners. */
export function polygonNodes(
  pts: VecLike[],
  closed: boolean,
  props: StrokeProps & Partial<FillProps> & { edges?: string },
): RenderNode[] {
  const out: RenderNode[] = []
  const sw = strokeWidthFor(props.size)
  // Fewer than three points have no corners (roundedPolygonPath draws them plain, so the sketch must too).
  const radius = props.edges === 'round' && pts.length >= 3 ? cornerRadius(pts, sw) : 0
  const clean = roundedPolygonPath(pts, radius, closed)
  const fill = props.fill ? fillPaint(props as FillProps) : undefined
  if (fill && closed) out.push({ type: 'path', d: clean, fill, stroke: 'none' })
  const roughness = roughnessForLevel(props.sketch ?? 0)
  if (roughness > 0 && props.dash === 'solid') {
    const sketchPts = radius > 0 ? roundCornersPoints(pts, radius, closed) : pts
    out.push({ type: 'path', d: sketchPolyline(sketchPts, closed, { seed: props.seed ?? 1, roughness, strokeWidth: sw }), ...strokeAttrs(props, sw) })
  } else {
    out.push({ type: 'path', d: clean, ...strokeAttrs(props, sw) })
  }
  return out
}

export function ellipseNodes(w: number, h: number, props: StrokeProps & Partial<FillProps>): RenderNode[] {
  const out: RenderNode[] = []
  const sw = strokeWidthFor(props.size)
  const fill = props.fill ? fillPaint(props as FillProps) : undefined
  const clean = ellipsePath(w, h)
  if (fill) out.push({ type: 'path', d: clean, fill, stroke: 'none' })
  const roughness = roughnessForLevel(props.sketch ?? 0)
  if (roughness > 0 && props.dash === 'solid') {
    out.push({ type: 'path', d: sketchEllipse(w, h, { seed: props.seed ?? 1, roughness, strokeWidth: sw }), ...strokeAttrs(props, sw) })
  } else out.push({ type: 'path', d: clean, ...strokeAttrs(props, sw) })
  return out
}

const CORNER_STEPS = 6

/**
 * Corner radius for "round" edges. One formula for rendering, geometry, hit-testing and the
 * selection outline, so what you see is exactly what you click. Scales with the shape (not the
 * stroke) and never exceeds a quarter of the shortest edge.
 */
export function cornerRadius(pts: VecLike[], strokeWidth: number): number {
  let shortest = Infinity
  for (let i = 0; i < pts.length; i++) shortest = Math.min(shortest, Vec.dist(pts[i]!, pts[(i + 1) % pts.length]!))
  return Math.max(0, Math.min(16 + strokeWidth, shortest * 0.25))
}

/** The exact outline a polygon is drawn with (rounded corners sampled along the same curves). */
export function polygonOutline(pts: VecLike[], closed: boolean, edges: string | undefined, strokeWidth: number): VecLike[] {
  if (edges !== 'round' || pts.length < 3) return pts
  return roundCornersPoints(pts, cornerRadius(pts, strokeWidth), closed)
}

/** Points along rounded corners (same quadratic curves as roundedPolygonPath). */
export function roundCornersPoints(pts: VecLike[], radius: number, closed: boolean): VecLike[] {
  const out: VecLike[] = []
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const curr = pts[i]!
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(curr)
      continue
    }
    const prev = pts[(i - 1 + n) % n]!
    const next = pts[(i + 1) % n]!
    const r = Math.min(radius, Vec.dist(prev, curr) / 2, Vec.dist(curr, next) / 2)
    const a = Vec.nudge(curr, prev, r)
    const b = Vec.nudge(curr, next, r)
    for (let i = 0; i < CORNER_STEPS; i++) {
      const t = i / CORNER_STEPS
      const mt = 1 - t
      out.push({ x: mt * mt * a.x + 2 * mt * t * curr.x + t * t * b.x, y: mt * mt * a.y + 2 * mt * t * curr.y + t * t * b.y })
    }
    out.push(b)
  }
  return out
}

export function labelNode(
  layout: TextLayout,
  box: BoxLike,
  p: { font: string; fontSize: number; align: 'start' | 'middle' | 'end'; verticalAlign?: 'start' | 'middle' | 'end'; color: string },
  extra: Partial<TextNode> = {},
): TextNode {
  return {
    type: 'text',
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    lines: layout.lines,
    font: p.font,
    fontSize: p.fontSize,
    lineHeight: LINE_HEIGHT,
    align: p.align,
    verticalAlign: p.verticalAlign ?? 'middle',
    fill: p.color,
    ...extra,
    dir: extra.dir ?? 'auto',
  }
}

/** Arrowhead geometry at `tip` pointing along `angle` (radians). `filledColor` paints "outline" variants. */
export function arrowheadNode(type: ArrowheadStyle, tip: VecLike, angle: number, sw: number, color: string, filledColor: string): RenderNode | null {
  if (type === 'none') return null
  const len = Math.max(10, sw * 4.2)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  /** Point `d` back from the tip along the line, `side` to the left of travel. */
  const at = (d: number, side = 0): VecLike => ({ x: tip.x - cos * d - sin * side, y: tip.y - sin * d + cos * side })
  const common = { stroke: color, strokeWidth: sw, lineCap: 'round' as const, lineJoin: 'round' as const }
  const stroke = (pts: VecLike[], closed = false, fill = 'none'): RenderNode => ({ type: 'path', d: polylineToPath(pts, closed), fill, ...common })
  const circle = (d: number, r: number, fill: string): RenderNode => {
    const c = at(d)
    return { type: 'ellipse', cx: c.x, cy: c.y, rx: r, ry: r, fill, ...common }
  }
  const bar = (d: number, half: number): RenderNode => stroke([at(d, -half), at(d, half)])
  const spread = len * 0.5
  /** Crow's foot: three prongs fanning out from a point `reach` back on the line. */
  const crow = (reach: number): RenderNode => ({ type: 'path', d: `${polylineToPath([at(0, -spread), at(reach), at(0, spread)], false)}${polylineToPath([tip, at(reach)], false)}`, fill: 'none', ...common })
  const ring = Math.max(4, sw * 1.8)
  switch (type) {
    case 'arrow':
      return stroke([at(len * 0.9, -len * 0.43), tip, at(len * 0.9, len * 0.43)])
    case 'triangle':
      return stroke([at(len * 0.92, -len * 0.4), tip, at(len * 0.92, len * 0.4)], true, color)
    case 'triangle-outline':
      return stroke([at(len * 0.92, -len * 0.4), tip, at(len * 0.92, len * 0.4)], true, filledColor)
    case 'dot': {
      const r = Math.max(3, sw * 1.6)
      return circle(r, r, color)
    }
    case 'circle-outline':
      return circle(ring, ring, filledColor)
    case 'diamond':
    case 'diamond-outline': {
      const half = len * 0.55
      const w = half * 0.6
      return stroke([tip, at(half, w), at(half * 2), at(half, -w)], true, type === 'diamond' ? color : filledColor)
    }
    case 'square':
    case 'square-outline': {
      const s = len * 0.42
      return stroke([at(0, -s), at(0, s), at(s * 2, s), at(s * 2, -s)], true, type === 'square' ? color : filledColor)
    }
    case 'bar':
      return bar(0, Math.max(7, sw * 2.6))
    case 'one':
      return g([bar(len * 0.3, spread), bar(len * 0.6, spread)])
    case 'many':
      return crow(len)
    case 'one-or-many':
      return g([crow(len), bar(len * 1.25, spread)])
    case 'zero-or-one':
      return g([bar(len * 0.3, spread), circle(len * 0.3 + ring + sw, ring, filledColor)])
    case 'zero-or-many':
      return g([crow(len), circle(len + ring + sw, ring, filledColor)])
  }
  return null
}

/**
 * The ground an arrowhead covers (convex hull of everything `arrowheadNode` draws, stroke excluded). The head reaches
 * well past the line it ends, so geometry, hit-testing, visual bounds and export must cover it too.
 */
export function arrowheadHull(type: ArrowheadStyle, tip: VecLike, angle: number, sw: number): VecLike[] {
  const pts: VecLike[] = []
  const walk = (n: RenderNode | null) => {
    if (!n) return
    if (n.type === 'g') n.children.forEach(walk)
    else if (n.type === 'ellipse') {
      for (let i = 0; i < 8; i++) pts.push({ x: n.cx + Math.cos((i / 8) * Math.PI * 2) * n.rx, y: n.cy + Math.sin((i / 8) * Math.PI * 2) * n.ry })
    } else if (n.type === 'path') {
      // Heads are built from polylines: the path data is only coordinate pairs between M, L and Z.
      const nums = n.d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: Number(nums[i]), y: Number(nums[i + 1]) })
    }
  }
  walk(arrowheadNode(type, tip, angle, sw, 'black', 'white'))
  return convexHull(pts)
}

/**
 * Geometry of the heads at both ends of a path (empty for `none`). They count as decoration, like labels: hit and part of
 * the visual bounds, but not of the outline that bindings follow or of the box that transforms scale.
 */
export function arrowheadGeometries(body: VecLike[], start: ArrowheadStyle, end: ArrowheadStyle, sw: number): Geometry[] {
  const out: Geometry[] = []
  const add = (type: ArrowheadStyle, tip: VecLike, angle: number) => {
    if (type === 'none') return
    const hull = arrowheadHull(type, tip, angle, sw)
    // A bar is a single stroke: its hull is a segment, hit through the stroke radius alone.
    if (hull.length) out.push(new Geometry(hull, { isClosed: hull.length > 2, isFilled: hull.length > 2, isLabel: true, strokeRadius: sw / 2 }))
  }
  add(start, body[0]!, tipAngle(body, true))
  add(end, body[body.length - 1]!, tipAngle(body, false))
  return out
}

/** How far the line should stop short of the tip so caps don't poke through filled heads. */
export function arrowheadInset(type: ArrowheadStyle, sw: number): number {
  if (type === 'triangle' || type === 'diamond' || type === 'square') return sw * 0.5
  if (type === 'dot') return Math.max(3, sw * 1.6)
  return 0
}

/**
 * Stroke path for a polyline / smooth curve through `verts`: sketchy when the style asks for it
 * (deterministic per seed), clean for dashed lines.
 */
export function linearPathD(verts: VecLike[], curved: boolean, p: { sketch: number; dash: string; seed: number }, sw: number): string {
  const roughness = roughnessForLevel(p.sketch as never)
  const sketchy = roughness > 0 && p.dash === 'solid'
  if (curved && verts.length > 2) {
    return sketchy ? sketchPolyline(sampleCatmullRom(verts), false, { seed: p.seed, roughness: roughness * 0.6, strokeWidth: sw, doubleStroke: false }) : smoothPath(verts)
  }
  return sketchy && verts.length <= 12 ? sketchPolyline(verts, false, { seed: p.seed, roughness: roughness * 0.5, strokeWidth: sw, doubleStroke: false }) : polylineToPath(verts, false)
}

export const LABEL_PADDING = 12
