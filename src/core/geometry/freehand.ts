import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'

export interface StrokeOptions {
  size: number
  /** How much pressure thins the line (0..1). */
  thinning?: number
  /** Smoothing of the outline (0..1). */
  smoothing?: number
  /** Input stabilization (0..1). */
  streamline?: number
  /** Derive pressure from speed when the device has none. */
  simulatePressure?: boolean
  /** The stroke is finished (apply end taper / cap). */
  last?: boolean
}

interface StrokePoint {
  point: VecLike
  pressure: number
  vector: VecLike
  distance: number
  runningLength: number
}

/** Pressure of an input point: 0.5 when missing or not a number, otherwise clamped to 0..1. */
function pressureOf(p: VecLike): number {
  const z = p.z
  return z === undefined || !Number.isFinite(z) ? 0.5 : z < 0 ? 0 : z > 1 ? 1 : z
}

/** Streamlined points with pressure, direction and running length. */
export function getStrokePoints(input: VecLike[], o: StrokeOptions): StrokePoint[] {
  const streamline = o.streamline ?? 0.5
  const t = 0.15 + (1 - streamline) * 0.85
  const pts = input.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  if (pts.length === 0) return []
  if (pts.length === 1) pts.push({ x: pts[0]!.x + 1, y: pts[0]!.y + 1, z: pts[0]!.z })
  const out: StrokePoint[] = [
    { point: Vec.clone(pts[0]!), pressure: pressureOf(pts[0]!), vector: { x: 1, y: 1 }, distance: 0, runningLength: 0 },
  ]
  let prev = out[0]!
  let running = 0
  for (let i = 1; i < pts.length; i++) {
    const raw = pts[i]!
    const point = i === pts.length - 1 && o.last ? Vec.clone(raw) : Vec.lrp(prev.point, raw, t)
    const dx = prev.point.x - point.x
    const dy = prev.point.y - point.y
    if (Math.abs(dx) <= 0.01 && Math.abs(dy) <= 0.01) continue
    const distance = Math.hypot(dx, dy)
    running += distance
    const sp: StrokePoint = {
      point,
      pressure: pressureOf(raw),
      vector: { x: dx / distance, y: dy / distance },
      distance,
      runningLength: running,
    }
    out.push(sp)
    prev = sp
  }
  if (out.length > 1) out[0]!.vector = out[1]!.vector
  return out
}

/**
 * Variable-width outline polygon of a freehand stroke (pressure aware). Returns points of a closed
 * polygon suitable for `smoothOutlinePath`.
 */
export function getStrokeOutline(input: VecLike[], o: StrokeOptions): VecLike[] {
  // A zero, negative or NaN width would put NaN in every radius and so in the path.
  const size = Number.isFinite(o.size) ? Math.max(0.01, o.size) : 1
  const thinning = o.thinning ?? 0.5
  const smoothing = o.smoothing ?? 0.5
  const simulate = o.simulatePressure ?? true
  const pts = getStrokePoints(input, o)
  if (pts.length === 0) return []
  const minDist = Math.pow(size * smoothing, 2) * 0.25

  const radiusFor = (pressure: number) => (thinning ? size * (0.5 - thinning * (0.5 - pressure)) : size / 2)

  const left: VecLike[] = []
  const right: VecLike[] = []
  let prevPressure = pts[0]!.pressure
  let radius = radiusFor(prevPressure)
  const firstRadius = radius

  for (let i = 0; i < pts.length; i++) {
    const { point, vector, distance } = pts[i]!
    let pressure = pts[i]!.pressure
    if (simulate) {
      const sp = Math.min(1, distance / size)
      const rp = Math.min(1, 1 - sp)
      pressure = Math.min(1, prevPressure + (rp - prevPressure) * (sp * 0.275))
    }
    radius = Math.max(0.01, radiusFor(pressure))
    prevPressure = pressure
    const next = pts[i + 1]?.vector ?? vector
    // Across the direction of travel (the mean of the way in and the way out), by the radius.
    let dx = vector.x + next.x
    let dy = vector.y + next.y
    const len = Math.hypot(dx, dy)
    if (len !== 0) {
      dx /= len
      dy /= len
    }
    // A stroke that doubles back on itself has no mean direction.
    if (Math.abs(dx) <= 1e-6 && Math.abs(dy) <= 1e-6) {
      dx = vector.x
      dy = vector.y
    }
    dx *= radius
    dy *= radius
    const l = { x: point.x + dy, y: point.y - dx }
    const r = { x: point.x - dy, y: point.y + dx }
    if (i === 0 || i === pts.length - 1 || Vec.dist2(left[left.length - 1]!, l) > minDist) left.push(l)
    if (i === 0 || i === pts.length - 1 || Vec.dist2(right[right.length - 1]!, r) > minDist) right.push(r)
  }

  const first = pts[0]!.point
  const last = pts[pts.length - 1]!.point

  // A dot.
  if (pts.length === 1 || (pts.length === 2 && Vec.dist(first, last) < 1)) {
    const out: VecLike[] = []
    const rr = Math.max(firstRadius, size / 4)
    for (let i = 0; i < 16; i++) {
      const t = (i / 16) * Math.PI * 2
      out.push({ x: first.x + Math.cos(t) * rr, y: first.y + Math.sin(t) * rr })
    }
    return out
  }

  const cap = (center: VecLike, from: VecLike, steps = 8) => {
    const out: VecLike[] = []
    for (let i = 1; i < steps; i++) out.push(Vec.rotWith(from, center, (-Math.PI * i) / steps))
    return out
  }

  const startCap = cap(first, right[0]!)
  const endCap = cap(last, left[left.length - 1]!)
  return [...left, ...endCap, ...right.reverse(), ...startCap]
}
