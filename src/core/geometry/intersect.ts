import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { BoxLike } from '../math/box'
import { Box } from '../math/box'

/** Even-odd point in polygon. */
export function pointInPolygon(p: VecLike, poly: VecLike[]): boolean {
  const n = poly.length
  if (!n) return false
  const { x, y } = p
  let inside = false
  let b = poly[n - 1]!
  let above = b.y > y
  for (let i = 0; i < n; i++) {
    const a = poly[i]!
    const over = a.y > y
    if (over !== above && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
    b = a
    above = over
  }
  return inside
}

function orientation(a: VecLike, b: VecLike, c: VecLike): number {
  const v = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y)
  return Math.abs(v) < 1e-12 ? 0 : v > 0 ? 1 : 2
}

function onSegment(a: VecLike, b: VecLike, c: VecLike): boolean {
  return (
    b.x <= Math.max(a.x, c.x) + 1e-9 &&
    b.x >= Math.min(a.x, c.x) - 1e-9 &&
    b.y <= Math.max(a.y, c.y) + 1e-9 &&
    b.y >= Math.min(a.y, c.y) - 1e-9
  )
}

export function segmentsIntersect(p1: VecLike, q1: VecLike, p2: VecLike, q2: VecLike): boolean {
  const o1 = orientation(p1, q1, p2)
  const o2 = orientation(p1, q1, q2)
  const o3 = orientation(p2, q2, p1)
  const o4 = orientation(p2, q2, q1)
  if (o1 !== o2 && o3 !== o4) return true
  if (o1 === 0 && onSegment(p1, p2, q1)) return true
  if (o2 === 0 && onSegment(p1, q2, q1)) return true
  if (o3 === 0 && onSegment(p2, p1, q2)) return true
  if (o4 === 0 && onSegment(p2, q1, q2)) return true
  return false
}

/** Intersection point of two segments, or null. */
export function segmentIntersection(a1: VecLike, a2: VecLike, b1: VecLike, b2: VecLike): VecLike | null {
  const d = (b2.y - b1.y) * (a2.x - a1.x) - (b2.x - b1.x) * (a2.y - a1.y)
  // `!(>=)` rather than `<`: a NaN coordinate must mean "no crossing", not a NaN point handed to the caller.
  if (!(Math.abs(d) >= 1e-12)) return null
  const ua = ((b2.x - b1.x) * (a1.y - b1.y) - (b2.y - b1.y) * (a1.x - b1.x)) / d
  const ub = ((a2.x - a1.x) * (a1.y - b1.y) - (a2.y - a1.y) * (a1.x - b1.x)) / d
  if (!(ua >= -1e-9 && ua <= 1 + 1e-9 && ub >= -1e-9 && ub <= 1 + 1e-9)) return null
  return { x: a1.x + ua * (a2.x - a1.x), y: a1.y + ua * (a2.y - a1.y) }
}

/** All intersections between segment ab and a polyline (optionally closed). */
export function segmentPolylineIntersections(a: VecLike, b: VecLike, pts: VecLike[], closed: boolean): VecLike[] {
  const out: VecLike[] = []
  const n = pts.length
  const last = closed ? n : n - 1
  for (let i = 0; i < last; i++) {
    const p = pts[i]!
    const q = pts[(i + 1) % n]!
    const hit = segmentIntersection(a, b, p, q)
    if (hit) out.push(hit)
  }
  return out
}

/** Shortest distance between two segments (0 when they cross or touch). */
export function segmentDistance(p1: VecLike, q1: VecLike, p2: VecLike, q2: VecLike): number {
  if (segmentsIntersect(p1, q1, p2, q2)) return 0
  return Math.min(Vec.distToSegment(p2, q2, p1), Vec.distToSegment(p2, q2, q1), Vec.distToSegment(p1, q1, p2), Vec.distToSegment(p1, q1, q2))
}

/**
 * Do two polylines touch? With `within`, also when they come that close: a stroke of that radius around `a`
 * reaches `b` (round caps and joins, like the pen).
 */
export function polylinesIntersect(a: VecLike[], aClosed: boolean, b: VecLike[], bClosed: boolean, within = 0): boolean {
  const al = aClosed ? a.length : a.length - 1
  const bl = bClosed ? b.length : b.length - 1
  for (let i = 0; i < al; i++) {
    const p1 = a[i]!
    const q1 = a[(i + 1) % a.length]!
    // A segment's box (grown by `within`) must meet the other segment's box before the exact test is worth running.
    const minX = Math.min(p1.x, q1.x) - within
    const maxX = Math.max(p1.x, q1.x) + within
    const minY = Math.min(p1.y, q1.y) - within
    const maxY = Math.max(p1.y, q1.y) + within
    for (let j = 0; j < bl; j++) {
      const p2 = b[j]!
      const q2 = b[(j + 1) % b.length]!
      if (p2.x < minX && q2.x < minX) continue
      if (p2.x > maxX && q2.x > maxX) continue
      if (p2.y < minY && q2.y < minY) continue
      if (p2.y > maxY && q2.y > maxY) continue
      if (within > 0 ? segmentDistance(p1, q1, p2, q2) <= within : segmentsIntersect(p1, q1, p2, q2)) return true
    }
  }
  // A single point is a degenerate polyline (a dot drawn with the pen).
  if (within > 0 && a.length === 1) return distanceToPolyline(a[0]!, b, bClosed) <= within
  // Likewise a one-point `b` (a click, or a scribble that has not moved yet) touches the stroke it lies on.
  if (within > 0 && b.length === 1) return distanceToPolyline(b[0]!, a, aClosed) <= within
  return false
}

export function distanceToPolyline(p: VecLike, pts: VecLike[], closed: boolean): number {
  const n = pts.length
  if (n < 2) return n ? Vec.dist(p, pts[0]!) : Infinity
  let min = Infinity
  // `Math.hypot` is exact but slow, so it only runs for a segment that could be the nearest. The slack is thousands of times wider than
  // what rounding does to the squares (and the constant covers squares too small to be precise), so no nearer segment is ever passed over.
  let limit = Infinity
  let a = pts[closed ? n - 1 : 0]!
  for (let i = closed ? 0 : 1; i < n; i++) {
    const b = pts[i]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const ex = p.x - (a.x + dx * t)
    const ey = p.y - (a.y + dy * t)
    if (!(ex * ex + ey * ey > limit)) {
      const d = Math.hypot(ex, ey)
      if (d < min) {
        min = d
        limit = d * d * (1 + 1e-12) + 1e-300
      }
    }
    a = b
  }
  return min
}

export function nearestPointOnPolyline(p: VecLike, pts: VecLike[], closed: boolean): VecLike {
  if (pts.length === 0) return Vec.clone(p)
  if (pts.length === 1) return Vec.clone(pts[0]!)
  let min = Infinity
  let best: VecLike = pts[0]!
  const last = closed ? pts.length : pts.length - 1
  for (let i = 0; i < last; i++) {
    const q = Vec.nearestOnSegment(pts[i]!, pts[(i + 1) % pts.length]!, p)
    const d = Vec.dist2(p, q)
    if (d < min) {
      min = d
      best = q
    }
  }
  return best
}

export function polylineLength(pts: VecLike[], closed = false): number {
  let l = 0
  for (let i = 1; i < pts.length; i++) l += Vec.dist(pts[i - 1]!, pts[i]!)
  if (closed && pts.length > 2) l += Vec.dist(pts[pts.length - 1]!, pts[0]!)
  return l
}

/** Point at fraction t (0..1) along a polyline. */
export function pointAlongPolyline(pts: VecLike[], t: number): VecLike {
  if (pts.length === 0) return { x: 0, y: 0 }
  if (pts.length === 1) return Vec.clone(pts[0]!)
  const total = polylineLength(pts)
  let target = total * (Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0)
  for (let i = 1; i < pts.length; i++) {
    const seg = Vec.dist(pts[i - 1]!, pts[i]!)
    if (target <= seg || i === pts.length - 1) return Vec.lrp(pts[i - 1]!, pts[i]!, seg === 0 ? 0 : Math.min(1, target / seg))
    target -= seg
  }
  return Vec.clone(pts[pts.length - 1]!)
}

/** Does polyline `pts` touch or sit inside box? */
export function polylineIntersectsBox(pts: VecLike[], closed: boolean, filled: boolean, box: BoxLike, strokeRadius = 0): boolean {
  for (const p of pts) if (Box.containsPoint(box, p)) return true
  const corners = Box.corners(box)
  // The stroke has width: brushing its outer edge, past the centerline, counts.
  if (polylinesIntersect(pts, closed, corners, true, strokeRadius)) return true
  // Box entirely inside a filled closed shape.
  if (closed && filled && pointInPolygon(Box.center(box), pts)) return true
  return false
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify(pts: VecLike[], tolerance: number): VecLike[] {
  if (pts.length < 3) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = 1
  keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()!
    let maxD = 0
    let idx = -1
    for (let i = s + 1; i < e; i++) {
      const d = Vec.distToSegment(pts[s]!, pts[e]!, pts[i]!)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (idx !== -1 && maxD > tolerance) {
      keep[idx] = 1
      stack.push([s, idx], [idx, e])
    }
  }
  return pts.filter((_, i) => keep[i])
}

/** Convex hull (monotone chain). */
export function convexHull(points: VecLike[]): VecLike[] {
  const sorted = points.slice().sort((a, b) => a.x - b.x || a.y - b.y)
  const pts = sorted.filter((p, i) => i === 0 || p.x !== sorted[i - 1]!.x || p.y !== sorted[i - 1]!.y)
  if (pts.length <= 2) return pts
  const cross = (o: VecLike, a: VecLike, b: VecLike) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: VecLike[] = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper: VecLike[] = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop()
    upper.push(p)
  }
  upper.pop()
  lower.pop()
  return lower.concat(upper)
}
