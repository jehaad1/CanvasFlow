import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'

/**
 * Where the rounding of the corner at `curr` starts (toward `prev`) and ends (toward `next`): `radius` along each edge, at most
 * half of it. The drawn path and the sampled outline both come from here, so they stay one outline.
 */
export function roundedCorner(prev: VecLike, curr: VecLike, next: VecLike, radius: number): [VecLike, VecLike] {
  const before = Vec.dist(prev, curr)
  const after = Vec.dist(curr, next)
  const r = Math.min(radius, before / 2, after / 2)
  const toward = (p: VecLike, len: number): VecLike =>
    Vec.equals(curr, p) ? Vec.clone(curr) : { x: curr.x + ((p.x - curr.x) / len) * r, y: curr.y + ((p.y - curr.y) / len) * r }
  return [toward(prev, before), toward(next, after)]
}
