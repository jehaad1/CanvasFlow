import type { VecLike } from './vec'

/** 2D affine matrix: [a c e; b d f; 0 0 1] (same layout as DOMMatrix / SVG). */
export interface MatLike {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

export const Mat = {
  identity(): MatLike {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  },
  translate(x: number, y: number): MatLike {
    return { a: 1, b: 0, c: 0, d: 1, e: x, f: y }
  },
  rotate(r: number, cx = 0, cy = 0): MatLike {
    const cos = Math.cos(r)
    const sin = Math.sin(r)
    if (cx === 0 && cy === 0) return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 }
    return Mat.compose(Mat.translate(cx, cy), { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 }, Mat.translate(-cx, -cy))
  },
  scale(sx: number, sy = sx): MatLike {
    return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }
  },
  multiply(m: MatLike, n: MatLike): MatLike {
    return {
      a: m.a * n.a + m.c * n.b,
      b: m.b * n.a + m.d * n.b,
      c: m.a * n.c + m.c * n.d,
      d: m.b * n.c + m.d * n.d,
      e: m.a * n.e + m.c * n.f + m.e,
      f: m.b * n.e + m.d * n.f + m.f,
    }
  },
  compose(...ms: MatLike[]): MatLike {
    let r = Mat.identity()
    for (const m of ms) r = Mat.multiply(r, m)
    return r
  },
  invert(m: MatLike): MatLike {
    const det = m.a * m.d - m.b * m.c
    if (det === 0 || !Number.isFinite(det)) return Mat.identity()
    return {
      a: m.d / det,
      b: -m.b / det,
      c: -m.c / det,
      d: m.a / det,
      e: (m.c * m.f - m.d * m.e) / det,
      f: (m.b * m.e - m.a * m.f) / det,
    }
  },
  applyToPoint(m: MatLike, p: VecLike): VecLike {
    return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }
  },
  applyToPoints(m: MatLike, ps: VecLike[]): VecLike[] {
    return ps.map((p) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f }))
  },
  rotation(m: MatLike): number {
    return Math.atan2(m.b, m.a)
  },
  toCss(m: MatLike): string {
    return `matrix(${m.a},${m.b},${m.c},${m.d},${m.e},${m.f})`
  },
}
