// The code of 3.0.1, kept as it was: the tests check that what replaced it gives the same results, bit for bit.
import type { VecLike } from '../../../src/core/math/vec'
import { Vec } from '../../../src/core/math/vec'

/** Even-odd point in polygon. */
export function pointInPolygon(p: VecLike, poly: VecLike[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!
    const b = poly[j]!
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export function distanceToPolyline(p: VecLike, pts: VecLike[], closed: boolean): number {
  if (pts.length === 0) return Infinity
  if (pts.length === 1) return Vec.dist(p, pts[0]!)
  let min = Infinity
  const last = closed ? pts.length : pts.length - 1
  for (let i = 0; i < last; i++) {
    const d = Vec.distToSegment(pts[i]!, pts[(i + 1) % pts.length]!, p)
    if (d < min) min = d
  }
  return min
}
