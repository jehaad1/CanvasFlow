export const PI = Math.PI
export const TAU = Math.PI * 2
export const EPSILON = 1e-9

export function clamp(n: number, min: number, max: number): number {
  return n < min ? min : n > max ? max : n
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function invLerp(a: number, b: number, n: number): number {
  return a === b ? 0 : (n - a) / (b - a)
}

export function approximately(a: number, b: number, tolerance = 1e-6): boolean {
  return Math.abs(a - b) <= tolerance
}

/** Round to a sane precision so serialized documents stay small and stable. */
export function precise(n: number, digits = 4): number {
  const f = 10 ** digits
  const r = Math.round(n * f) / f
  // `+ 0` turns -0 into 0; a huge finite number overflows when scaled, so it is already as precise as it gets.
  return Number.isFinite(r) ? r + 0 : Number.isFinite(n) ? n : r
}

export function degreesToRadians(d: number): number {
  return (d * PI) / 180
}

export function radiansToDegrees(r: number): number {
  return (r * 180) / PI
}

/** Normalize an angle into [0, TAU). */
export function normalizeAngle(r: number): number {
  let a = r % TAU
  if (a < 0) a += TAU
  // `-1e-20 + TAU` rounds up to TAU itself.
  return a >= TAU || approximately(a, TAU) ? 0 : a
}

/** Snap an angle to the nearest multiple of `step` radians. */
export function snapAngle(r: number, step: number): number {
  if (!(step > 0)) return r
  return Math.round(r / step) * step
}

/** Shortest signed difference between two angles in (-PI, PI]. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % TAU
  if (d > PI) d -= TAU
  if (d <= -PI) d += TAU
  return d
}

export function snapToStep(n: number, step: number): number {
  if (!(step > 0)) return n
  return Math.round(n / step) * step
}

export function sign(n: number): 1 | -1 {
  return n < 0 ? -1 : 1
}
