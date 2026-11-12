import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { ShapeHandle } from './ShapeUtil'
import { catmullRomSegments } from '../geometry/Geometry'

/** A point as the shapes read it: an object with numeric `x` and `y` (finite-ness is the editor's business, see `withFiniteProps`). */
export function isPoint(p: unknown): p is VecLike {
  return !!p && typeof p === 'object' && typeof (p as VecLike).x === 'number' && typeof (p as VecLike).y === 'number'
}

/**
 * A list of points from outside made safe to walk: the same array when every entry is a point, otherwise the entries that are
 * (a `null` or a string in the list would throw in every render, hit test and handle), or `null` when it is not a list at all.
 */
export function validPoints(v: unknown): VecLike[] | null {
  if (!Array.isArray(v)) return null
  return v.every(isPoint) ? (v as VecLike[]) : v.filter(isPoint)
}

/** Angle step Shift snaps to while drawing or moving a point (15°). */
export const SHIFT_ANGLE = Math.PI / 12

/**
 * Handles for a path through `verts`: one draggable vertex per point plus a virtual midpoint on every
 * segment (drag it to add a point). Shared by lines and arrows.
 */
export function vertexHandles(verts: VecLike[], idOf: (i: number, n: number) => string, opts: { closed?: boolean; bind?: boolean; curved?: boolean } = {}): ShapeHandle[] {
  const out: ShapeHandle[] = []
  const n = verts.length
  // On a curve the "add point" dot sits on the curve itself (the segment at t = 0.5), not on the chord.
  const segs = opts.curved && n > 2 ? catmullRomSegments(verts, 0.5, !!opts.closed) : null
  verts.forEach((p, i) => {
    const end = i === 0 || i === n - 1
    out.push({ id: idOf(i, n), type: 'vertex', x: p.x, y: p.y, canSnap: true, canBind: !!opts.bind && end })
    const next = verts[i + 1] ?? (opts.closed ? verts[0] : undefined)
    if (next) {
      const seg = segs?.[i]
      const m = seg ? { x: (seg[0].x + 3 * seg[1].x + 3 * seg[2].x + seg[3].x) / 8, y: (seg[0].y + 3 * seg[1].y + 3 * seg[2].y + seg[3].y) / 8 } : Vec.med(p, next)
      out.push({ id: `m${i}`, type: 'virtual', x: m.x, y: m.y })
    }
  })
  return out
}

/** `point`, or the point on the nearest 15° ray from `anchor` when Shift is held. */
export function constrain(anchor: VecLike | undefined, point: VecLike, shift: boolean): VecLike {
  return shift && anchor ? Vec.snapDirection(anchor, point, SHIFT_ANGLE) : point
}

/**
 * Direction a path travels as it arrives at its first (`atStart`) or last point, measured from the nearest point that
 * is not on top of the tip, so a repeated point never leaves an arrowhead pointing the wrong way.
 */
export function tipAngle(pts: VecLike[], atStart: boolean): number {
  const n = pts.length
  const tip = atStart ? pts[0] : pts[n - 1]
  if (!tip) return 0
  for (let k = 1; k < n; k++) {
    const q = atStart ? pts[k]! : pts[n - 1 - k]!
    if (Vec.dist(q, tip) > 1e-6) return Vec.angle(q, tip)
  }
  return 0
}

/** Index of the point a vertex drag should measure its Shift angle from (previous point; the next one for the first). */
export function shiftAnchorIndex(index: number): number {
  return index === 0 ? 1 : index - 1
}
