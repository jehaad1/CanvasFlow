import type { VecLike } from './vec'
import { Vec } from './vec'

export interface BoxLike {
  x: number
  y: number
  w: number
  h: number
}

export type SelectionHandle =
  | 'top'
  | 'right'
  | 'bottom'
  | 'left'
  | 'top_left'
  | 'top_right'
  | 'bottom_right'
  | 'bottom_left'

export type RotateCorner =
  | 'top_left_rotate'
  | 'top_right_rotate'
  | 'bottom_right_rotate'
  | 'bottom_left_rotate'
  | 'rotate'

export const Box = {
  from(x: number, y: number, w: number, h: number): BoxLike {
    return { x, y, w, h }
  },
  clone(b: BoxLike): BoxLike {
    return { x: b.x, y: b.y, w: b.w, h: b.h }
  },
  fromPoints(points: VecLike[]): BoxLike {
    if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const p of points) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x > maxX) maxX = p.x
      if (p.y > maxY) maxY = p.y
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
  },
  /** Box from two corner points, normalized. */
  fromCorners(a: VecLike, b: VecLike): BoxLike {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(b.x - a.x),
      h: Math.abs(b.y - a.y),
    }
  },
  union(boxes: BoxLike[]): BoxLike | null {
    if (boxes.length === 0) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const b of boxes) {
      minX = Math.min(minX, b.x)
      minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.w)
      maxY = Math.max(maxY, b.y + b.h)
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
  },
  expand(b: BoxLike, n: number): BoxLike {
    return { x: b.x - n, y: b.y - n, w: b.w + n * 2, h: b.h + n * 2 }
  },
  center(b: BoxLike): VecLike {
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 }
  },
  maxX(b: BoxLike) {
    return b.x + b.w
  },
  maxY(b: BoxLike) {
    return b.y + b.h
  },
  corners(b: BoxLike): VecLike[] {
    return [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h },
      { x: b.x, y: b.y + b.h },
    ]
  },
  containsPoint(b: BoxLike, p: VecLike, margin = 0): boolean {
    return p.x >= b.x - margin && p.y >= b.y - margin && p.x <= b.x + b.w + margin && p.y <= b.y + b.h + margin
  },
  /** True if `outer` fully contains `inner`. */
  contains(outer: BoxLike, inner: BoxLike): boolean {
    return (
      inner.x >= outer.x &&
      inner.y >= outer.y &&
      inner.x + inner.w <= outer.x + outer.w &&
      inner.y + inner.h <= outer.y + outer.h
    )
  },
  collides(a: BoxLike, b: BoxLike): boolean {
    return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y)
  },
  equals(a: BoxLike, b: BoxLike, t = 1e-6): boolean {
    return (
      Math.abs(a.x - b.x) <= t && Math.abs(a.y - b.y) <= t && Math.abs(a.w - b.w) <= t && Math.abs(a.h - b.h) <= t
    )
  },
  /** Point on the box for a handle. */
  handlePoint(b: BoxLike, handle: SelectionHandle): VecLike {
    switch (handle) {
      case 'top_left':
        return { x: b.x, y: b.y }
      case 'top':
        return { x: b.x + b.w / 2, y: b.y }
      case 'top_right':
        return { x: b.x + b.w, y: b.y }
      case 'right':
        return { x: b.x + b.w, y: b.y + b.h / 2 }
      case 'bottom_right':
        return { x: b.x + b.w, y: b.y + b.h }
      case 'bottom':
        return { x: b.x + b.w / 2, y: b.y + b.h }
      case 'bottom_left':
        return { x: b.x, y: b.y + b.h }
      case 'left':
        return { x: b.x, y: b.y + b.h / 2 }
    }
  },
  oppositeHandle(handle: SelectionHandle): SelectionHandle {
    const map: Record<SelectionHandle, SelectionHandle> = {
      top: 'bottom',
      bottom: 'top',
      left: 'right',
      right: 'left',
      top_left: 'bottom_right',
      bottom_right: 'top_left',
      top_right: 'bottom_left',
      bottom_left: 'top_right',
    }
    return map[handle]
  },
  isCornerHandle(handle: SelectionHandle): boolean {
    return handle.includes('_')
  },
  translate(b: BoxLike, d: VecLike): BoxLike {
    return { x: b.x + d.x, y: b.y + d.y, w: b.w, h: b.h }
  },
  /** Edges & centers used by snapping. */
  snapPoints(b: BoxLike): VecLike[] {
    return [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h },
      { x: b.x, y: b.y + b.h },
      { x: b.x + b.w / 2, y: b.y + b.h / 2 },
    ]
  },
  area(b: BoxLike): number {
    return b.w * b.h
  },
  /** True when the box has no area: either side is zero or negative. */
  isEmpty(b: BoxLike): boolean {
    return b.w <= 0 || b.h <= 0
  },
  center2(b: BoxLike) {
    return Vec.from(b.x + b.w / 2, b.y + b.h / 2)
  },
}
