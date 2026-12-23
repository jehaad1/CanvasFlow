// The code of 3.0.1, kept as it was: the tests check that what replaced it gives the same results, bit for bit.
import type { BoxLike } from '../../../src/core/math/box'
import { Box } from '../../../src/core/math/box'
import type { VecLike } from '../../../src/core/math/vec'
import type { Editor } from '../../../src/core/editor/Editor'
import type { SnapLine } from '../../../src/core/editor/types'

interface Candidate {
  value: number
  /** Extent along the other axis (for drawing the guide). */
  from: number
  to: number
}

interface AxisResult {
  delta: number
  value: number
}

const EPS = 0.01

/** Object, gap and grid snapping. Thresholds are in screen pixels. */
export class SnapManager {
  constructor(private editor: Editor) {}

  get threshold() {
    return 8 / this.editor.zoom
  }

  private targetBoxes(exclude: Set<string>): BoxLike[] {
    const viewport = Box.expand(this.editor.getViewportPageBounds(), 200 / this.editor.zoom)
    const out: BoxLike[] = []
    // The spatial index narrows a big page to the shapes near the viewport instead of testing every one per pointer move.
    for (const s of this.editor.getShapesNear(viewport)) {
      if (exclude.has(s.id) || this.editor.isShapeHidden(s)) continue
      if (!this.editor.getShapeUtil(s).canSnap(s)) continue
      const b = this.editor.getShapePageBounds(s)
      if (!b || !Box.collides(b, viewport)) continue
      out.push(b)
    }
    return out
  }

  private bestAxis(moving: number[], cands: Candidate[], threshold: number): AxisResult | null {
    let best: AxisResult | null = null
    for (const m of moving) {
      for (const c of cands) {
        const d = c.value - m
        if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, value: c.value }
      }
    }
    return best
  }

  /** Snap a moving box (translate). Returns the offset to add and guide lines. */
  snapBox(moving: BoxLike, excludeIds: Iterable<string>, opts: { objects: boolean; grid: boolean }): { offset: VecLike; lines: SnapLine[] } {
    const exclude = new Set(excludeIds)
    const t = this.threshold
    const lines: SnapLine[] = []
    let dx = 0
    let dy = 0
    let xs: AxisResult | null = null
    let ys: AxisResult | null = null
    // An object or gap snap that lands exactly where the box already is still beats the grid.
    let snappedX = false
    let snappedY = false
    const boxes = opts.objects ? this.targetBoxes(exclude) : []

    if (opts.objects && boxes.length) {
      const xc: Candidate[] = []
      const yc: Candidate[] = []
      for (const b of boxes) {
        for (const v of [b.x, b.x + b.w / 2, b.x + b.w]) xc.push({ value: v, from: b.y, to: b.y + b.h })
        for (const v of [b.y, b.y + b.h / 2, b.y + b.h]) yc.push({ value: v, from: b.x, to: b.x + b.w })
      }
      xs = this.bestAxis([moving.x, moving.x + moving.w / 2, moving.x + moving.w], xc, t)
      ys = this.bestAxis([moving.y, moving.y + moving.h / 2, moving.y + moving.h], yc, t)
      const gap = this.snapGaps(moving, boxes, t)
      if (gap.x && (!xs || Math.abs(gap.x.delta) < Math.abs(xs.delta))) {
        xs = null
        dx = gap.x.delta
        snappedX = true
        lines.push(...gap.x.lines)
      }
      if (gap.y && (!ys || Math.abs(gap.y.delta) < Math.abs(ys.delta))) {
        ys = null
        dy = gap.y.delta
        snappedY = true
        lines.push(...gap.y.lines)
      }
      if (xs) dx = xs.delta
      if (ys) dy = ys.delta
      snappedX ||= !!xs
      snappedY ||= !!ys
    }

    const grid = this.editor.getDocument().gridSize
    if (opts.grid && grid > 0 && Number.isFinite(grid)) {
      if (!snappedX) dx = Math.round(moving.x / grid) * grid - moving.x
      if (!snappedY) dy = Math.round(moving.y / grid) * grid - moving.y
    }

    // Guide lines through every aligned point.
    const snapped = Box.translate(moving, { x: dx, y: dy })
    if (xs) lines.push(this.alignLine('x', xs.value, snapped, boxes))
    if (ys) lines.push(this.alignLine('y', ys.value, snapped, boxes))
    return { offset: { x: dx, y: dy }, lines }
  }

  private alignLine(axis: 'x' | 'y', value: number, moving: BoxLike, boxes: BoxLike[]): SnapLine {
    const pts: VecLike[] = []
    const add = (b: BoxLike) => {
      if (axis === 'x') {
        for (const x of [b.x, b.x + b.w / 2, b.x + b.w])
          if (Math.abs(x - value) < EPS) pts.push({ x: value, y: b.y }, { x: value, y: b.y + b.h })
      } else {
        for (const y of [b.y, b.y + b.h / 2, b.y + b.h])
          if (Math.abs(y - value) < EPS) pts.push({ x: b.x, y: value }, { x: b.x + b.w, y: value })
      }
    }
    add(moving)
    boxes.forEach(add)
    // Plain loops: spreading thousands of points into Math.min/max overflows the call stack, and nothing
    // aligned at all (only possible through float noise at extreme zoom) must not draw an infinite guide.
    let lo = Infinity
    let hi = -Infinity
    for (const p of pts) {
      const n = axis === 'x' ? p.y : p.x
      if (n < lo) lo = n
      if (n > hi) hi = n
    }
    if (lo > hi) lo = hi = axis === 'x' ? moving.y : moving.x
    return axis === 'x'
      ? { type: 'points', points: [{ x: value, y: lo }, { x: value, y: hi }] }
      : { type: 'points', points: [{ x: lo, y: value }, { x: hi, y: value }] }
  }

  /** Equal-spacing snaps between neighboring shapes. */
  private snapGaps(moving: BoxLike, boxes: BoxLike[], t: number) {
    const res: { x: { delta: number; lines: SnapLine[] } | null; y: { delta: number; lines: SnapLine[] } | null } = { x: null, y: null }
    // Horizontal: boxes overlapping the moving box vertically.
    const rowBoxes = boxes.filter((b) => b.y < moving.y + moving.h && b.y + b.h > moving.y).sort((a, b) => a.x - b.x)
    for (let i = 0; i < rowBoxes.length - 1; i++) {
      const a = rowBoxes[i]!
      const b = rowBoxes[i + 1]!
      const gap = b.x - (a.x + a.w)
      if (gap <= 0) continue
      const cy = (Math.max(a.y, b.y, moving.y) + Math.min(a.y + a.h, b.y + b.h, moving.y + moving.h)) / 2
      const options: { x: number; segs: [number, number][] }[] = [
        { x: b.x + b.w + gap, segs: [[a.x + a.w, b.x], [b.x + b.w, b.x + b.w + gap]] },
        { x: a.x - gap - moving.w, segs: [[a.x - gap, a.x], [a.x + a.w, b.x]] },
      ]
      const inner = gap - moving.w
      if (inner > 0) options.push({ x: a.x + a.w + inner / 2, segs: [[a.x + a.w, a.x + a.w + inner / 2], [a.x + a.w + inner / 2 + moving.w, b.x]] })
      for (const o of options) {
        const d = o.x - moving.x
        if (Math.abs(d) <= t && (!res.x || Math.abs(d) < Math.abs(res.x.delta))) {
          res.x = { delta: d, lines: o.segs.map(([x0, x1]) => ({ type: 'gap' as const, points: [{ x: x0, y: cy }, { x: x1, y: cy }] })) }
        }
      }
    }
    const colBoxes = boxes.filter((b) => b.x < moving.x + moving.w && b.x + b.w > moving.x).sort((a, b) => a.y - b.y)
    for (let i = 0; i < colBoxes.length - 1; i++) {
      const a = colBoxes[i]!
      const b = colBoxes[i + 1]!
      const gap = b.y - (a.y + a.h)
      if (gap <= 0) continue
      const cx = (Math.max(a.x, b.x, moving.x) + Math.min(a.x + a.w, b.x + b.w, moving.x + moving.w)) / 2
      const options: { y: number; segs: [number, number][] }[] = [
        { y: b.y + b.h + gap, segs: [[a.y + a.h, b.y], [b.y + b.h, b.y + b.h + gap]] },
        { y: a.y - gap - moving.h, segs: [[a.y - gap, a.y], [a.y + a.h, b.y]] },
      ]
      const inner = gap - moving.h
      if (inner > 0) options.push({ y: a.y + a.h + inner / 2, segs: [[a.y + a.h, a.y + a.h + inner / 2], [a.y + a.h + inner / 2 + moving.h, b.y]] })
      for (const o of options) {
        const d = o.y - moving.y
        if (Math.abs(d) <= t && (!res.y || Math.abs(d) < Math.abs(res.y.delta))) {
          res.y = { delta: d, lines: o.segs.map(([y0, y1]) => ({ type: 'gap' as const, points: [{ x: cx, y: y0 }, { x: cx, y: y1 }] })) }
        }
      }
    }
    return res
  }

  /** Snap a single point (resize handles, line vertices) to edges, centers and the grid. */
  snapPoint(point: VecLike, excludeIds: Iterable<string>, opts: { objects: boolean; grid: boolean; axes?: { x: boolean; y: boolean } }): { point: VecLike; lines: SnapLine[] } {
    const exclude = new Set(excludeIds)
    const axes = opts.axes ?? { x: true, y: true }
    const t = this.threshold
    const boxes = opts.objects ? this.targetBoxes(exclude) : []
    let x = point.x
    let y = point.y
    const lines: SnapLine[] = []
    let snappedX = false
    let snappedY = false
    if (boxes.length) {
      const xc: Candidate[] = []
      const yc: Candidate[] = []
      for (const b of boxes) {
        for (const v of [b.x, b.x + b.w / 2, b.x + b.w]) xc.push({ value: v, from: b.y, to: b.y + b.h })
        for (const v of [b.y, b.y + b.h / 2, b.y + b.h]) yc.push({ value: v, from: b.x, to: b.x + b.w })
      }
      const bx = axes.x ? this.bestAxis([x], xc, t) : null
      const by = axes.y ? this.bestAxis([y], yc, t) : null
      if (bx) {
        x += bx.delta
        snappedX = true
      }
      if (by) {
        y += by.delta
        snappedY = true
      }
      const pBox = { x, y, w: 0, h: 0 }
      if (bx) lines.push(this.alignLine('x', bx.value, pBox, boxes))
      if (by) lines.push(this.alignLine('y', by.value, pBox, boxes))
    }
    const grid = this.editor.getDocument().gridSize
    if (opts.grid && grid > 0 && Number.isFinite(grid)) {
      if (!snappedX && axes.x) x = Math.round(x / grid) * grid
      if (!snappedY && axes.y) y = Math.round(y / grid) * grid
    }
    return { point: { x, y, z: point.z }, lines }
  }
}
