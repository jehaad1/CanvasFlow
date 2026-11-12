import type { VecLike } from '../math/vec'
import { sampleCubic, sampleQuadratic } from './Geometry'

/** Absolute path commands after normalization (H/V/S/T/relative forms resolved). */
export type PathCommand =
  | { c: 'M'; x: number; y: number }
  | { c: 'L'; x: number; y: number }
  | { c: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: 'Q'; x1: number; y1: number; x: number; y: number }
  | { c: 'A'; rx: number; ry: number; rot: number; large: number; sweep: number; x: number; y: number }
  | { c: 'Z' }

/** Largest coordinate or radius a path may hold (icons live in a few hundred units). */
const MAX_COORD = 1e7
const NUM = /[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/iy
const SEP = /[\s,]*/y
const COMMAND = /[MLHVCSQTAZ][^MLHVCSQTAZ]*/gi

/**
 * Numbers of one command's argument list. Anything that is not a number or a separator throws, so
 * stray characters are never silently skipped. Arc flags are single characters (`a1 1 0 01.5.5`
 * is legal: minifiers drop the separators after them).
 */
function readArgs(body: string, arc: boolean): number[] {
  const out: number[] = []
  let i = 0
  for (;;) {
    SEP.lastIndex = i
    SEP.exec(body)
    i = SEP.lastIndex
    if (i >= body.length) return out
    if (arc && (out.length % 7 === 3 || out.length % 7 === 4)) {
      const ch = body[i]
      if (ch !== '0' && ch !== '1') throw new Error('invalid arc flag in path')
      out.push(Number(ch))
      i++
      continue
    }
    NUM.lastIndex = i
    const m = NUM.exec(body)
    if (!m) throw new Error(`unexpected "${body[i]}" in path`)
    const n = Number(m[0])
    // Finite is not enough: 1e308 scales, sums and squares (hit-testing, arc math, bounds) into Infinity and NaN.
    if (!Number.isFinite(n) || Math.abs(n) > MAX_COORD) throw new Error('invalid number in path')
    out.push(n)
    i = NUM.lastIndex
  }
}

/** Parse SVG path data into absolute commands. Throws on malformed input (safe for untrusted data). */
export function parsePath(d: string): PathCommand[] {
  if (d.length > 200_000) throw new Error('path too long')
  const out: PathCommand[] = []
  const tokens = d.match(COMMAND) ?? []
  if (tokens.length ? d.slice(0, d.indexOf(tokens[0]!)).trim() : d.trim()) throw new Error('path must start with a command')
  let x = 0
  let y = 0
  let sx = 0
  let sy = 0
  let lastC: { x: number; y: number } | null = null
  let lastQ: { x: number; y: number } | null = null
  for (const tok of tokens) {
    const cmd = tok[0]!
    const rel = cmd === cmd.toLowerCase()
    const C = cmd.toUpperCase()
    const nums = readArgs(tok.slice(1), C === 'A')
    let k = 0
    const take = (n: number) => {
      if (k + n > nums.length) throw new Error(`missing arguments for ${cmd}`)
      const r = nums.slice(k, k + n)
      k += n
      return r
    }
    if (C === 'Z') {
      if (nums.length) throw new Error('Z takes no arguments')
      out.push({ c: 'Z' })
      x = sx
      y = sy
      lastC = lastQ = null
      continue
    }
    let first = true
    do {
      switch (C) {
        case 'M': {
          const [a, b] = take(2)
          x = rel ? x + a! : a!
          y = rel ? y + b! : b!
          if (first) {
            out.push({ c: 'M', x, y })
            sx = x
            sy = y
          } else out.push({ c: 'L', x, y })
          lastC = lastQ = null
          break
        }
        case 'L': {
          const [a, b] = take(2)
          x = rel ? x + a! : a!
          y = rel ? y + b! : b!
          out.push({ c: 'L', x, y })
          lastC = lastQ = null
          break
        }
        case 'H': {
          const [a] = take(1)
          x = rel ? x + a! : a!
          out.push({ c: 'L', x, y })
          lastC = lastQ = null
          break
        }
        case 'V': {
          const [a] = take(1)
          y = rel ? y + a! : a!
          out.push({ c: 'L', x, y })
          lastC = lastQ = null
          break
        }
        case 'C': {
          const v = take(6)
          const o = rel ? [x, y, x, y, x, y] : [0, 0, 0, 0, 0, 0]
          const [x1, y1, x2, y2, ex, ey] = v.map((n, i) => n + o[i]!)
          out.push({ c: 'C', x1: x1!, y1: y1!, x2: x2!, y2: y2!, x: ex!, y: ey! })
          lastC = { x: x2!, y: y2! }
          lastQ = null
          x = ex!
          y = ey!
          break
        }
        case 'S': {
          const v = take(4)
          const o = rel ? [x, y, x, y] : [0, 0, 0, 0]
          const [x2, y2, ex, ey] = v.map((n, i) => n + o[i]!)
          const x1: number = lastC ? 2 * x - lastC.x : x
          const y1: number = lastC ? 2 * y - lastC.y : y
          out.push({ c: 'C', x1, y1, x2: x2!, y2: y2!, x: ex!, y: ey! })
          lastC = { x: x2!, y: y2! }
          lastQ = null
          x = ex!
          y = ey!
          break
        }
        case 'Q': {
          const v = take(4)
          const o = rel ? [x, y, x, y] : [0, 0, 0, 0]
          const [x1, y1, ex, ey] = v.map((n, i) => n + o[i]!)
          out.push({ c: 'Q', x1: x1!, y1: y1!, x: ex!, y: ey! })
          lastQ = { x: x1!, y: y1! }
          lastC = null
          x = ex!
          y = ey!
          break
        }
        case 'T': {
          const v = take(2)
          const ex = rel ? x + v[0]! : v[0]!
          const ey = rel ? y + v[1]! : v[1]!
          const x1: number = lastQ ? 2 * x - lastQ.x : x
          const y1: number = lastQ ? 2 * y - lastQ.y : y
          out.push({ c: 'Q', x1, y1, x: ex, y: ey })
          lastQ = { x: x1, y: y1 }
          lastC = null
          x = ex
          y = ey
          break
        }
        case 'A': {
          const [rx, ry, rot, large, sweep, a, b] = take(7)
          x = rel ? x + a! : a!
          y = rel ? y + b! : b!
          out.push({ c: 'A', rx: Math.abs(rx!), ry: Math.abs(ry!), rot: rot!, large: large ? 1 : 0, sweep: sweep ? 1 : 0, x, y })
          lastC = lastQ = null
          break
        }
        default:
          throw new Error(`unsupported command ${cmd}`)
      }
      first = false
    } while (k < nums.length)
  }
  return out
}

const r = (n: number) => Math.round(n * 1000) / 1000

/** Serialize absolute commands. */
export function serializePath(cmds: PathCommand[]): string {
  let d = ''
  for (const c of cmds) {
    switch (c.c) {
      case 'M':
      case 'L':
        d += `${c.c}${r(c.x)},${r(c.y)}`
        break
      case 'C':
        d += `C${r(c.x1)},${r(c.y1)} ${r(c.x2)},${r(c.y2)} ${r(c.x)},${r(c.y)}`
        break
      case 'Q':
        d += `Q${r(c.x1)},${r(c.y1)} ${r(c.x)},${r(c.y)}`
        break
      case 'A':
        d += `A${r(c.rx)},${r(c.ry)} ${r(c.rot)} ${c.large},${c.sweep} ${r(c.x)},${r(c.y)}`
        break
      case 'Z':
        d += 'Z'
    }
  }
  return d
}

/** Scale/translate path data (non-uniform scaling supported; arc radii scale per axis). */
export function transformPath(cmds: PathCommand[], sx: number, sy: number, tx = 0, ty = 0): PathCommand[] {
  const X = (v: number) => v * sx + tx
  const Y = (v: number) => v * sy + ty
  return cmds.map((c) => {
    switch (c.c) {
      case 'M':
      case 'L':
        return { ...c, x: X(c.x), y: Y(c.y) }
      case 'C':
        return { ...c, x1: X(c.x1), y1: Y(c.y1), x2: X(c.x2), y2: Y(c.y2), x: X(c.x), y: Y(c.y) }
      case 'Q':
        return { ...c, x1: X(c.x1), y1: Y(c.y1), x: X(c.x), y: Y(c.y) }
      case 'A': {
        const e = scaleArcEllipse(c.rx, c.ry, c.rot, sx, sy)
        return { ...c, ...e, sweep: sx * sy < 0 ? 1 - c.sweep : c.sweep, x: X(c.x), y: Y(c.y) }
      }
      case 'Z':
        return c
    }
  })
}

/**
 * Radii and x-axis rotation (degrees) of an ellipse after scaling by diag(sx, sy). Axis-aligned arcs and uniform
 * scales just scale the radii; a rotated arc under a non-uniform scale is a differently rotated ellipse, found
 * from the singular values of M = S·R(rot)·diag(rx, ry). Large-arc is preserved (linear maps keep area ratios);
 * the caller flips sweep for mirrors.
 */
function scaleArcEllipse(rx: number, ry: number, rot: number, sx: number, sy: number): { rx: number; ry: number; rot: number } {
  const ax = Math.abs(sx)
  const ay = Math.abs(sy)
  if (rot % 180 === 0 || sx === sy) {
    // rot of 0 or 180 keeps the axes; an equal scale keeps every angle (a mirror does not, hence sx === sy).
    return { rx: rx * ax, ry: ry * ay, rot }
  }
  // A quarter turn puts rx along y: the radii swap which axis scales them.
  if (rot % 90 === 0) return { rx: rx * ay, ry: ry * ax, rot }
  const t = (rot * Math.PI) / 180
  const cos = Math.cos(t)
  const sin = Math.sin(t)
  const a = sx * cos * rx
  const b = -sx * sin * ry
  const c = sy * sin * rx
  const d = sy * cos * ry
  // Eigen-decomposition of M·Mᵀ gives the squared radii and the principal direction.
  const A = a * a + b * b
  const B = a * c + b * d
  const C = c * c + d * d
  const mean = (A + C) / 2
  const diff = Math.hypot((A - C) / 2, B)
  const phi = (0.5 * Math.atan2(2 * B, A - C) * 180) / Math.PI
  return { rx: Math.sqrt(Math.max(0, mean + diff)), ry: Math.sqrt(Math.max(0, mean - diff)), rot: phi }
}

function arcPoints(x0: number, y0: number, a: Extract<PathCommand, { c: 'A' }>, steps = 16): VecLike[] {
  // SVG arc → center parameterization (F.6.5).
  let { rx, ry } = a
  const phi = (a.rot * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (x0 - a.x) / 2
  const dy = (y0 - a.y) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy
  // Same endpoints: the arc is omitted (F.6.2). Zero radius: a straight line.
  if (x1 === 0 && y1 === 0) return []
  if (rx === 0 || ry === 0) return [{ x: a.x, y: a.y }]
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lam > 1) {
    rx *= Math.sqrt(lam)
    ry *= Math.sqrt(lam)
  }
  const sign = a.large === a.sweep ? -1 : 1
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const coef = sign * Math.sqrt(Math.max(0, num / den))
  const cx1 = (coef * rx * y1) / ry
  const cy1 = (-coef * ry * x1) / rx
  const cx = cos * cx1 - sin * cy1 + (x0 + a.x) / 2
  const cy = sin * cx1 + cos * cy1 + (y0 + a.y) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
  if (!a.sweep && dt > 0) dt -= 2 * Math.PI
  if (a.sweep && dt < 0) dt += 2 * Math.PI
  const out: VecLike[] = []
  for (let i = 1; i <= steps; i++) {
    const t = t1 + (dt * i) / steps
    out.push({ x: cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, y: cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos })
  }
  // Radii or endpoints so small that their squares underflow (1e-200) turn the center math into 0/0 or Infinity: such an
  // arc is a point or a line at any size anyone can see, so it ends in a straight line instead of NaN vertices.
  if (!out.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) return [{ x: a.x, y: a.y }]
  return out
}

/** Flatten to polylines (one per subpath) for hit-testing and outlines. */
export function flattenPath(cmds: PathCommand[]): { points: VecLike[]; closed: boolean }[] {
  const out: { points: VecLike[]; closed: boolean }[] = []
  let cur: { points: VecLike[]; closed: boolean } | null = null
  let x = 0
  let y = 0
  for (const c of cmds) {
    // Drawing after Z starts a new subpath at the point Z returned to.
    if (c.c !== 'M' && c.c !== 'Z' && cur?.closed) {
      cur = { points: [{ x, y }], closed: false }
      out.push(cur)
    }
    switch (c.c) {
      case 'M':
        cur = { points: [{ x: c.x, y: c.y }], closed: false }
        out.push(cur)
        break
      case 'L':
        cur?.points.push({ x: c.x, y: c.y })
        break
      case 'C':
        cur?.points.push(...sampleCubic({ x, y }, { x: c.x1, y: c.y1 }, { x: c.x2, y: c.y2 }, { x: c.x, y: c.y }, 12).slice(1))
        break
      case 'Q':
        cur?.points.push(...sampleQuadratic({ x, y }, { x: c.x1, y: c.y1 }, { x: c.x, y: c.y }, 10).slice(1))
        break
      case 'A':
        cur?.points.push(...arcPoints(x, y, c))
        break
      case 'Z':
        if (cur) cur.closed = true
        break
    }
    if (c.c !== 'Z') {
      x = c.x
      y = c.y
    } else if (cur) {
      x = cur.points[0]!.x
      y = cur.points[0]!.y
    }
  }
  return out.filter((p) => p.points.length > 1)
}
