// The code of 3.0.1, kept as it was: the tests check that what replaced it gives the same results, bit for bit.
import type { VecLike } from '../../../src/core/math/vec'
import { Vec } from '../../../src/core/math/vec'
import { createRandom } from '../../../src/core/utils/random'
import { catmullRomSegments } from '../../../src/core/geometry/Geometry'

const f = (n: number) => (Math.round(n * 100) / 100).toString()

/** SVG path data for a polyline / polygon. */
export function polylineToPath(pts: VecLike[], closed: boolean): string {
  if (pts.length === 0) return ''
  let d = `M${f(pts[0]!.x)},${f(pts[0]!.y)}`
  for (let i = 1; i < pts.length; i++) d += `L${f(pts[i]!.x)},${f(pts[i]!.y)}`
  if (closed) d += 'Z'
  return d
}

/** Polygon with rounded corners (radius clamped per corner). */
export function roundedPolygonPath(pts: VecLike[], radius: number, closed = true): string {
  if (!(radius > 0) || pts.length < 3) return polylineToPath(pts, closed)
  const n = pts.length
  let d = ''
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!
    const curr = pts[i]!
    const next = pts[(i + 1) % n]!
    if (!closed && (i === 0 || i === n - 1)) {
      d += i === 0 ? `M${f(curr.x)},${f(curr.y)}` : `L${f(curr.x)},${f(curr.y)}`
      continue
    }
    const r = Math.min(radius, Vec.dist(prev, curr) / 2, Vec.dist(curr, next) / 2)
    const a = Vec.nudge(curr, prev, r)
    const b = Vec.nudge(curr, next, r)
    d += `${d ? 'L' : 'M'}${f(a.x)},${f(a.y)}Q${f(curr.x)},${f(curr.y)} ${f(b.x)},${f(b.y)}`
  }
  if (closed) d += 'Z'
  return d
}

export function ellipsePath(w: number, h: number, x = 0, y = 0): string {
  const rx = w / 2
  const ry = h / 2
  const cx = x + rx
  const cy = y + ry
  return `M${f(cx - rx)},${f(cy)}a${f(rx)},${f(ry)} 0 1,0 ${f(rx * 2)},0a${f(rx)},${f(ry)} 0 1,0 ${f(-rx * 2)},0Z`
}

/** Smooth path through points (Catmull-Rom as cubic Béziers). */
export function smoothPath(pts: VecLike[], closed = false): string {
  if (pts.length < 3) return polylineToPath(pts, closed)
  let d = `M${f(pts[0]!.x)},${f(pts[0]!.y)}`
  for (const [, c1, c2, b] of catmullRomSegments(pts, 0.5, closed)) {
    d += `C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(b.x)},${f(b.y)}`
  }
  if (closed) d += 'Z'
  return d
}

/** Quadratic-smoothed closed outline (used by freehand strokes). */
export function smoothOutlinePath(pts: VecLike[], closed = true): string {
  const n = pts.length
  if (n < 4) return polylineToPath(pts, closed)
  let d = `M${f(pts[0]!.x)},${f(pts[0]!.y)}Q`
  for (let i = 0; i < n - (closed ? 0 : 1); i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % n]!
    d += `${f(a.x)},${f(a.y)} ${f((a.x + b.x) / 2)},${f((a.y + b.y) / 2)} `
  }
  if (closed) d += 'Z'
  return d
}

// ---------------------------------------------------------------------------------------------
// Sketchy (hand-drawn) rendering. Deterministic per seed so it never "boils" while you edit.

export interface SketchOptions {
  seed: number
  /** 0 = clean, 1 = artist, 2 = cartoonist */
  roughness: number
  strokeWidth: number
  /** Draw two passes (classic marker look). */
  doubleStroke?: boolean
}

function jitterSegment(a: VecLike, b: VecLike, rand: () => number, roughness: number, sw: number, overshoot: boolean): string {
  const len = Vec.dist(a, b)
  const offset = Math.min(len * 0.05, 1.2 + sw * 0.2) * roughness
  const j = () => (rand() - 0.5) * 2 * offset
  const start = overshoot ? Vec.add(a, { x: j(), y: j() }) : a
  const end = Vec.add(b, { x: j(), y: j() })
  const mid = Vec.lrp(a, b, 0.4 + rand() * 0.2)
  const n = Vec.per(Vec.uni(Vec.sub(b, a)))
  const bow = (rand() - 0.5) * Math.min(len * 0.03, 2.5) * roughness
  const ctrl = Vec.add(mid, Vec.mul(n, bow))
  return `M${f(start.x)},${f(start.y)}Q${f(ctrl.x)},${f(ctrl.y)} ${f(end.x)},${f(end.y)}`
}

/** Hand-drawn outline of a polyline/polygon as stroke-only path data. */
export function sketchPolyline(pts: VecLike[], closed: boolean, o: SketchOptions): string {
  if (pts.length < 2) return polylineToPath(pts, closed)
  const rand = createRandom(o.seed)
  const passes = o.doubleStroke === false ? 1 : 2
  let d = ''
  for (let p = 0; p < passes; p++) {
    const n = closed ? pts.length : pts.length - 1
    for (let i = 0; i < n; i++) {
      d += jitterSegment(pts[i]!, pts[(i + 1) % pts.length]!, rand, o.roughness * (p === 0 ? 1 : 1.3), o.strokeWidth, true)
    }
  }
  return d
}

/** Hand-drawn ellipse: two slightly different loops that overshoot like a pen. */
export function sketchEllipse(w: number, h: number, o: SketchOptions): string {
  const rand = createRandom(o.seed)
  const rx = w / 2
  const ry = h / 2
  const passes = o.doubleStroke === false ? 1 : 2
  let d = ''
  const steps = Math.max(9, Math.min(24, Math.round((rx + ry) / 10)))
  for (let p = 0; p < passes; p++) {
    const start = rand() * Math.PI * 2
    const overshoot = 0.12 + rand() * 0.25 * o.roughness
    const pts: VecLike[] = []
    const total = Math.PI * 2 + overshoot
    for (let i = 0; i <= steps; i++) {
      const t = start + (i / steps) * total
      const wob = 1 + (rand() - 0.5) * 0.05 * o.roughness
      pts.push({ x: rx + Math.cos(t) * rx * wob, y: ry + Math.sin(t) * ry * wob })
    }
    d += smoothPath(pts, false)
  }
  return d
}

/** Map a 0 to 2 sketchiness level to path roughness. */
export function roughnessForLevel(level: number): number {
  return level <= 0 ? 0 : level === 1 ? 1 : 1.8
}
