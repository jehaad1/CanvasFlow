import { approximately } from './utils'

export interface VecLike {
  x: number
  y: number
  /** Optional pressure / z component (freehand). */
  z?: number
}

/** Small, allocation-friendly 2D vector helpers. All functions are pure. */
export const Vec = {
  from(x = 0, y = 0, z?: number): VecLike {
    return z === undefined ? { x, y } : { x, y, z }
  },
  clone(a: VecLike): VecLike {
    return a.z === undefined ? { x: a.x, y: a.y } : { x: a.x, y: a.y, z: a.z }
  },
  add(a: VecLike, b: VecLike): VecLike {
    return { x: a.x + b.x, y: a.y + b.y }
  },
  sub(a: VecLike, b: VecLike): VecLike {
    return { x: a.x - b.x, y: a.y - b.y }
  },
  mul(a: VecLike, n: number): VecLike {
    return { x: a.x * n, y: a.y * n }
  },
  div(a: VecLike, n: number): VecLike {
    return { x: a.x / n, y: a.y / n }
  },
  neg(a: VecLike): VecLike {
    return { x: -a.x, y: -a.y }
  },
  dot(a: VecLike, b: VecLike): number {
    return a.x * b.x + a.y * b.y
  },
  cross(a: VecLike, b: VecLike): number {
    return a.x * b.y - a.y * b.x
  },
  len(a: VecLike): number {
    return Math.hypot(a.x, a.y)
  },
  len2(a: VecLike): number {
    return a.x * a.x + a.y * a.y
  },
  dist(a: VecLike, b: VecLike): number {
    return Math.hypot(a.x - b.x, a.y - b.y)
  },
  dist2(a: VecLike, b: VecLike): number {
    const dx = a.x - b.x
    const dy = a.y - b.y
    return dx * dx + dy * dy
  },
  uni(a: VecLike): VecLike {
    const l = Math.hypot(a.x, a.y)
    return l === 0 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l }
  },
  per(a: VecLike): VecLike {
    return { x: a.y, y: -a.x }
  },
  lrp(a: VecLike, b: VecLike, t: number): VecLike {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  },
  med(a: VecLike, b: VecLike): VecLike {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  },
  angle(a: VecLike, b: VecLike): number {
    return Math.atan2(b.y - a.y, b.x - a.x)
  },
  rot(a: VecLike, r: number): VecLike {
    if (r === 0) return { x: a.x, y: a.y }
    const s = Math.sin(r)
    const c = Math.cos(r)
    return { x: a.x * c - a.y * s, y: a.x * s + a.y * c }
  },
  rotWith(a: VecLike, center: VecLike, r: number): VecLike {
    if (r === 0) return { x: a.x, y: a.y }
    const s = Math.sin(r)
    const c = Math.cos(r)
    const px = a.x - center.x
    const py = a.y - center.y
    return { x: px * c - py * s + center.x, y: px * s + py * c + center.y }
  },
  equals(a: VecLike, b: VecLike, tolerance = 1e-6): boolean {
    return approximately(a.x, b.x, tolerance) && approximately(a.y, b.y, tolerance)
  },
  /** Move `a` toward `b` by distance `d`. */
  nudge(a: VecLike, b: VecLike, d: number): VecLike {
    if (Vec.equals(a, b)) return Vec.clone(a)
    return Vec.add(a, Vec.mul(Vec.uni(Vec.sub(b, a)), d))
  },
  /** Closest point to `p` on segment ab. */
  nearestOnSegment(a: VecLike, b: VecLike, p: VecLike): VecLike {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    if (l2 === 0) return { x: a.x, y: a.y }
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2
    t = t < 0 ? 0 : t > 1 ? 1 : t
    return { x: a.x + dx * t, y: a.y + dy * t }
  },
  distToSegment(a: VecLike, b: VecLike, p: VecLike): number {
    return Vec.dist(p, Vec.nearestOnSegment(a, b, p))
  },
  snapToGrid(a: VecLike, step: number): VecLike {
    if (!(step > 0)) return Vec.clone(a)
    // `+ 0` turns -0 into 0 so snapped coordinates compare and serialize cleanly.
    return { x: Math.round(a.x / step) * step + 0, y: Math.round(a.y / step) * step + 0 }
  },
  toFixed(a: VecLike, digits = 2): VecLike {
    const f = 10 ** digits
    return { x: Math.round(a.x * f) / f + 0, y: Math.round(a.y * f) / f + 0 }
  },
  average(points: VecLike[]): VecLike {
    if (points.length === 0) return { x: 0, y: 0 }
    let x = 0
    let y = 0
    for (const p of points) {
      x += p.x
      y += p.y
    }
    return { x: x / points.length, y: y / points.length }
  },
  /** Snap the direction of b relative to a onto 45° steps (Shift-constrained lines). */
  snapDirection(a: VecLike, b: VecLike, step = Math.PI / 4): VecLike {
    if (!(step > 0)) return Vec.clone(b)
    const d = Vec.dist(a, b)
    const ang = Math.round(Vec.angle(a, b) / step) * step
    return { x: a.x + Math.cos(ang) * d, y: a.y + Math.sin(ang) * d }
  },
}
