import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { BoxLike } from '../math/box'
import { Box } from '../math/box'
import type { MatLike } from '../math/mat'
import { Mat } from '../math/mat'
import {
  distanceToPolyline,
  nearestPointOnPolyline,
  pointInPolygon,
  polylineIntersectsBox,
  polylineLength,
  polylinesIntersect,
  segmentPolylineIntersections,
} from './intersect'

export interface GeometryOptions {
  /** Outline is a closed loop. */
  isClosed: boolean
  /** Clicking inside the outline counts as a hit. */
  isFilled: boolean
  /** Label geometry: hit inside always, but ignored for bindings & snapping outlines. */
  isLabel?: boolean
  /** Extra tolerance in local units (e.g. thick strokes). */
  strokeRadius?: number
  /** Logical box of the shape (e.g. w×h of a rounded star) used for selection & resizing. */
  bounds?: BoxLike
}

/**
 * Exact local-space geometry of a shape. Everything that needs to know "is the pointer on this
 * shape" goes through here, never through painted pixels.
 */
export class Geometry {
  readonly vertices: VecLike[]
  readonly isClosed: boolean
  readonly isFilled: boolean
  readonly isLabel: boolean
  readonly strokeRadius: number
  private _bounds: BoxLike | undefined
  private logicalBounds: BoxLike | undefined
  private _length: number | undefined

  constructor(vertices: VecLike[], opts: GeometryOptions) {
    this.vertices = vertices
    this.isClosed = opts.isClosed
    this.isFilled = opts.isFilled
    this.isLabel = opts.isLabel ?? false
    this.strokeRadius = opts.strokeRadius ?? 0
    this.logicalBounds = opts.bounds
  }

  get bounds(): BoxLike {
    return (this._bounds ??= this.computeBounds())
  }

  protected computeBounds(): BoxLike {
    const b = Box.fromPoints(this.vertices)
    return this.logicalBounds ? (Box.union([b, this.logicalBounds]) ?? b) : b
  }

  get center(): VecLike {
    return Box.center(this.bounds)
  }

  /** Bounds without labels that sit outside the body (frame names, arrow labels). Used for transforms. */
  get bodyBounds(): BoxLike {
    return this.bounds
  }

  get length(): number {
    return (this._length ??= polylineLength(this.vertices, this.isClosed))
  }

  /** Signed-ish distance: 0 inside filled closed shapes, otherwise distance to the outline. */
  distanceToPoint(p: VecLike, hitInside = true): number {
    const d = distanceToPolyline(p, this.vertices, this.isClosed) - this.strokeRadius
    if (hitInside && this.isClosed && (this.isFilled || this.isLabel) && pointInPolygon(p, this.vertices)) return 0
    return Math.max(0, d)
  }

  hitTestPoint(p: VecLike, margin = 0, hitInside = true): boolean {
    if (!Box.containsPoint(this.bounds, p, margin + this.strokeRadius)) return false
    return this.distanceToPoint(p, hitInside) <= margin
  }

  /** Is the point strictly inside the outline (ignores fill). */
  containsPoint(p: VecLike): boolean {
    if (!this.isClosed) return false
    return pointInPolygon(p, this.vertices)
  }

  nearestPoint(p: VecLike): VecLike {
    return nearestPointOnPolyline(p, this.vertices, this.isClosed)
  }

  intersectsBox(box: BoxLike): boolean {
    if (!Box.collides(Box.expand(this.bounds, this.strokeRadius), box)) return false
    return polylineIntersectsBox(this.vertices, this.isClosed, this.isFilled, box, this.strokeRadius)
  }

  intersectsPolyline(pts: VecLike[], closed: boolean): boolean {
    // Same stroke handling as hitTestPoint: the outline is `strokeRadius` thick either side of the centerline.
    return polylinesIntersect(this.vertices, this.isClosed, pts, closed, this.strokeRadius)
  }

  intersectSegment(a: VecLike, b: VecLike): VecLike[] {
    return segmentPolylineIntersections(a, b, this.vertices, this.isClosed)
  }

  transform(m: MatLike): Geometry {
    return new Geometry(Mat.applyToPoints(m, this.vertices), {
      isClosed: this.isClosed,
      isFilled: this.isFilled,
      isLabel: this.isLabel,
      strokeRadius: this.strokeRadius,
    })
  }

  /** Outline(s) used for bindings and snapping (labels excluded). */
  get outlines(): Geometry[] {
    return this.isLabel ? [] : [this]
  }
}

/** Several geometries treated as one (e.g. a shape body plus its label). */
export class GroupGeometry extends Geometry {
  readonly children: Geometry[]

  constructor(children: Geometry[]) {
    const all: VecLike[] = []
    // A loop, not push(...v): a spread of a very large outline overflows the call stack.
    for (const c of children) for (const v of c.vertices) all.push(v)
    super(all, { isClosed: false, isFilled: false })
    this.children = children
  }

  protected override computeBounds(): BoxLike {
    return Box.union(this.children.map((c) => Box.expand(c.bounds, c.strokeRadius))) ?? { x: 0, y: 0, w: 0, h: 0 }
  }

  override get bodyBounds(): BoxLike {
    const body = this.children.filter((c) => !c.isLabel)
    if (!body.length) return this.bounds
    return Box.union(body.map((c) => c.bodyBounds)) ?? this.bounds
  }

  override distanceToPoint(p: VecLike, hitInside = true): number {
    let min = Infinity
    for (const c of this.children) min = Math.min(min, c.distanceToPoint(p, hitInside))
    return min
  }

  override hitTestPoint(p: VecLike, margin = 0, hitInside = true): boolean {
    return this.children.some((c) => c.hitTestPoint(p, margin, hitInside))
  }

  override containsPoint(p: VecLike): boolean {
    return this.children.some((c) => !c.isLabel && c.containsPoint(p))
  }

  override nearestPoint(p: VecLike): VecLike {
    let best: VecLike = p
    let min = Infinity
    for (const c of this.outlines) {
      const q = c.nearestPoint(p)
      const d = Vec.dist2(p, q)
      if (d < min) {
        min = d
        best = q
      }
    }
    return best
  }

  override intersectsBox(box: BoxLike): boolean {
    return this.children.some((c) => c.intersectsBox(box))
  }

  override intersectsPolyline(pts: VecLike[], closed: boolean): boolean {
    return this.children.some((c) => c.intersectsPolyline(pts, closed))
  }

  override intersectSegment(a: VecLike, b: VecLike): VecLike[] {
    return this.outlines.flatMap((c) => c.intersectSegment(a, b))
  }

  override transform(m: MatLike): GroupGeometry {
    return new GroupGeometry(this.children.map((c) => c.transform(m)))
  }

  override get outlines(): Geometry[] {
    return this.children.flatMap((c) => c.outlines)
  }
}

// ---------------------------------------------------------------------------------------------
// Constructors for common outlines (all in local space).

export function rectVertices(w: number, h: number, x = 0, y = 0): VecLike[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ]
}

/**
 * Rectangle with rounded corners, matching an SVG `rect` with `rx`: the corner is as wide as `radius` (at most half the
 * width) and, as `ry` defaults to `rx`, as tall as `radius` (at most half the height) - so a radius beyond half the
 * shorter side makes elliptical corners, not circular ones. A zero radius is the plain rectangle.
 */
export function roundedRectVertices(w: number, h: number, radius: number, x = 0, y = 0, steps = 5): VecLike[] {
  const rx = Math.max(0, Math.min(radius, w / 2))
  const ry = Math.max(0, Math.min(radius, h / 2))
  if (!(rx > 0 && ry > 0)) return rectVertices(w, h, x, y)
  const out: VecLike[] = []
  const corners: [number, number, number][] = [
    [x + w - rx, y + ry, -Math.PI / 2],
    [x + w - rx, y + h - ry, 0],
    [x + rx, y + h - ry, Math.PI / 2],
    [x + rx, y + ry, Math.PI],
  ]
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (Math.PI / 2) * (i / steps)
      out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry })
    }
  }
  return out
}

export function ellipseVertices(w: number, h: number, x = 0, y = 0): VecLike[] {
  const rx = Math.max(w / 2, 0.0001)
  const ry = Math.max(h / 2, 0.0001)
  const cx = x + w / 2
  const cy = y + h / 2
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)))
  const n = Math.max(24, Math.min(240, Math.ceil(perimeter / 6)))
  const out: VecLike[] = []
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    out.push({ x: cx + Math.cos(t) * rx, y: cy + Math.sin(t) * ry })
  }
  return out
}

/** Regular polygon inscribed in w×h. */
export function regularPolygonVertices(sides: number, w: number, h: number, rotation = -Math.PI / 2): VecLike[] {
  const out: VecLike[] = []
  for (let i = 0; i < sides; i++) {
    const t = rotation + (i / sides) * Math.PI * 2
    out.push({ x: w / 2 + (Math.cos(t) * w) / 2, y: h / 2 + (Math.sin(t) * h) / 2 })
  }
  // Fit the polygon to the box exactly.
  return fitToBox(out, w, h)
}

export function starVertices(points: number, w: number, h: number, innerRatio = 0.42): VecLike[] {
  const out: VecLike[] = []
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? 1 : innerRatio
    const t = -Math.PI / 2 + (i / (points * 2)) * Math.PI * 2
    out.push({ x: Math.cos(t) * r, y: Math.sin(t) * r })
  }
  return fitToBox(out, w, h)
}

export function fitToBox(pts: VecLike[], w: number, h: number): VecLike[] {
  const b = Box.fromPoints(pts)
  const sx = b.w === 0 ? 1 : w / b.w
  const sy = b.h === 0 ? 1 : h / b.h
  return pts.map((p) => ({ x: (p.x - b.x) * sx, y: (p.y - b.y) * sy }))
}

/** Sample a quadratic Bézier. */
export function sampleQuadratic(a: VecLike, c: VecLike, b: VecLike, steps = 16): VecLike[] {
  const out: VecLike[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    out.push({ x: mt * mt * a.x + 2 * mt * t * c.x + t * t * b.x, y: mt * mt * a.y + 2 * mt * t * c.y + t * t * b.y })
  }
  return out
}

export function sampleCubic(a: VecLike, c1: VecLike, c2: VecLike, b: VecLike, steps = 20): VecLike[] {
  const out: VecLike[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const mt = 1 - t
    out.push({
      x: mt * mt * mt * a.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * b.x,
      y: mt * mt * mt * a.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * b.y,
    })
  }
  return out
}

/**
 * Cubic segments of a Catmull-Rom spline through points (smooth lines). With `closed`, `pts` is the ring without its first
 * point repeated: a last segment runs back to the start and the neighbors wrap, so the curve has no kink where it closes.
 */
export function catmullRomSegments(pts: VecLike[], tension = 0.5, closed = false): [VecLike, VecLike, VecLike, VecLike][] {
  const segs: [VecLike, VecLike, VecLike, VecLike][] = []
  const n = pts.length
  const count = closed ? n : n - 1
  for (let i = 0; i < count; i++) {
    const p0 = closed ? pts[(i - 1 + n) % n]! : (pts[i - 1] ?? pts[i]!)
    const p1 = pts[i]!
    const p2 = pts[(i + 1) % n]!
    const p3 = closed ? pts[(i + 2) % n]! : (pts[i + 2] ?? p2)
    const t = tension / 3
    segs.push([
      p1,
      { x: p1.x + (p2.x - p0.x) * t, y: p1.y + (p2.y - p0.y) * t },
      { x: p2.x - (p3.x - p1.x) * t, y: p2.y - (p3.y - p1.y) * t },
      p2,
    ])
  }
  return segs
}

export function sampleCatmullRom(pts: VecLike[], stepsPerSegment = 12, closed = false): VecLike[] {
  if (pts.length < 3) return pts.slice()
  const out: VecLike[] = []
  for (const [a, c1, c2, b] of catmullRomSegments(pts, 0.5, closed)) {
    const s = sampleCubic(a, c1, c2, b, stepsPerSegment)
    if (out.length) s.shift()
    out.push(...s)
  }
  return out
}

/** Circle through three points (null when collinear). */
export function circleThroughPoints(a: VecLike, b: VecLike, c: VecLike): { x: number; y: number; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-9) return null
  const a2 = a.x * a.x + a.y * a.y
  const b2 = b.x * b.x + b.y * b.y
  const c2 = c.x * c.x + c.y * c.y
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d
  return { x, y, r: Math.hypot(a.x - x, a.y - y) }
}

/** Sample the arc from a to b passing through m. */
export function sampleArcThrough(a: VecLike, m: VecLike, b: VecLike, maxStep = 8): VecLike[] {
  const c = circleThroughPoints(a, m, b)
  if (!c || !(c.r <= 1e6)) return [a, b]
  const sa = Math.atan2(a.y - c.y, a.x - c.x)
  const sm = Math.atan2(m.y - c.y, m.x - c.x)
  const sb = Math.atan2(b.y - c.y, b.x - c.x)
  // Choose direction so that the arc passes through m.
  const norm = (v: number) => ((v % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
  const ccwAB = norm(sb - sa)
  const ccwAM = norm(sm - sa)
  const sweep = ccwAM < ccwAB ? ccwAB : ccwAB - Math.PI * 2
  const steps = Math.max(8, Math.min(128, Math.ceil((Math.abs(sweep) * c.r) / maxStep)))
  const out: VecLike[] = []
  for (let i = 0; i <= steps; i++) {
    const t = sa + (sweep * i) / steps
    out.push({ x: c.x + Math.cos(t) * c.r, y: c.y + Math.sin(t) * c.r })
  }
  return out
}
