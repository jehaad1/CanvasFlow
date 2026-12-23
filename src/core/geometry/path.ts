import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { createRandom } from '../utils/random'
import { catmullRomSegments } from './Geometry'
import { roundedCorner } from './corners'

/** '', '.01', '.02' … '.99' */
const HUNDREDTHS = /* @__PURE__ */ Array.from({ length: 100 }, (_, i) => (i ? String(i / 100).slice(1) : ''))

/** `n` with at most two decimals. Whole hundredths are put together from small integers: printing a fraction costs several times more. */
function f(n: number): string {
  const r = Math.round(n * 100)
  const a = r < 0 ? -r : r
  // Too large to count in hundredths (or not a number): let the engine print it.
  if (!(a < 1e9)) return String(r / 100)
  const q = (a / 100) | 0
  const s = q + HUNDREDTHS[a - q * 100]!
  return r < 0 ? '-' + s : s
}

const xy = (p: VecLike) => `${f(p.x)},${f(p.y)}`

/**
 * Path data is put together from a list: a string grown with `+=` stays a tree of its pieces in the engine, several times the size
 * of the text, for as long as the render cache keeps it.
 */
const join = (d: string[], closed: boolean) => d.join('') + (closed ? 'Z' : '')

/** SVG path data for a polyline / polygon. */
export function polylineToPath(pts: VecLike[], closed: boolean): string {
  return pts.length ? `M${pts.map(xy).join('L')}${closed ? 'Z' : ''}` : ''
}

/** Polygon with rounded corners (radius clamped per corner). */
export function roundedPolygonPath(pts: VecLike[], radius: number, closed = true): string {
  if (!(radius > 0) || pts.length < 3) return polylineToPath(pts, closed)
  const n = pts.length
  const d: string[] = []
  for (let i = 0; i < n; i++) {
    const curr = pts[i]!
    if (!closed && (i === 0 || i === n - 1)) d.push((i ? 'L' : 'M') + xy(curr))
    else {
      const [a, b] = roundedCorner(pts[(i - 1 + n) % n]!, curr, pts[(i + 1) % n]!, radius)
      d.push(`${i ? 'L' : 'M'}${xy(a)}Q${xy(curr)} ${xy(b)}`)
    }
  }
  return join(d, closed)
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
  const d = [`M${xy(pts[0]!)}`]
  for (const [, c1, c2, b] of catmullRomSegments(pts, 0.5, closed)) d.push(`C${xy(c1)} ${xy(c2)} ${xy(b)}`)
  return join(d, closed)
}

/** Quadratic-smoothed closed outline (used by freehand strokes). */
export function smoothOutlinePath(pts: VecLike[], closed = true): string {
  const n = pts.length
  if (n < 4) return polylineToPath(pts, closed)
  const d = [`M${xy(pts[0]!)}Q`]
  for (let i = 0; i < n - (closed ? 0 : 1); i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % n]!
    d.push(`${xy(a)} ${f((a.x + b.x) / 2)},${f((a.y + b.y) / 2)} `)
  }
  return join(d, closed)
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

/** One hand-drawn stroke from `a` to `b`: both ends miss a little and the line bows. */
function jitterSegment(a: VecLike, b: VecLike, rand: () => number, roughness: number, sw: number): string {
  const len = Vec.dist(a, b)
  const offset = Math.min(len * 0.05, 1.2 + sw * 0.2) * roughness
  const j = () => (rand() - 0.5) * 2 * offset
  const dx = b.x - a.x
  const dy = b.y - a.y
  // The random numbers are drawn in this order; another order is another drawing.
  const start = `M${f(a.x + j())},${f(a.y + j())}`
  const end = `${f(b.x + j())},${f(b.y + j())}`
  const t = 0.4 + rand() * 0.2
  const bow = (rand() - 0.5) * Math.min(len * 0.03, 2.5) * roughness
  return `${start}Q${f(a.x + dx * t + (len && dy / len) * bow)},${f(a.y + dy * t - (len && dx / len) * bow)} ${end}`
}

/** Hand-drawn outline of a polyline/polygon as stroke-only path data. */
export function sketchPolyline(pts: VecLike[], closed: boolean, o: SketchOptions): string {
  if (pts.length < 2) return polylineToPath(pts, closed)
  const rand = createRandom(o.seed)
  const passes = o.doubleStroke === false ? 1 : 2
  const d: string[] = []
  for (let p = 0; p < passes; p++) {
    const n = closed ? pts.length : pts.length - 1
    for (let i = 0; i < n; i++) d.push(jitterSegment(pts[i]!, pts[(i + 1) % pts.length]!, rand, o.roughness * (p === 0 ? 1 : 1.3), o.strokeWidth))
  }
  return join(d, false)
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
