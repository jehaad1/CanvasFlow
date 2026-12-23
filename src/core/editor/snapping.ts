import type { BoxLike } from '../math/box'
import { Box } from '../math/box'
import type { VecLike } from '../math/vec'
import type { Editor } from './Editor'
import type { SnapLine } from './types'

interface AxisResult {
  delta: number
  value: number
}

const EPS = 0.01

/** The box (or guide) with x and y swapped: everything below is written for x, and the y axis is x of the flipped boxes. */
const flipBox = (b: BoxLike): BoxLike => ({ x: b.y, y: b.x, w: b.h, h: b.w })
const flipLine = (l: SnapLine): SnapLine => ({ ...l, points: l.points.map((p) => ({ x: p.y, y: p.x })) })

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

  /** The nearest edge or center of `boxes` along x to any of the `moving` values. */
  private bestAxis(moving: number[], boxes: BoxLike[], threshold: number): AxisResult | null {
    let best: AxisResult | null = null
    let reach = threshold
    for (const m of moving) {
      for (const { x, w } of boxes) {
        // All three values lie between the two edges.
        if (x - m > reach || m - (x + w) > reach) continue
        for (let i = 0; i < 3; i++) {
          const value = i ? x + (i === 1 ? w / 2 : w) : x
          const delta = value - m
          const d = Math.abs(delta)
          if (best ? d < reach : d <= reach) {
            best = { delta, value }
            reach = d
          }
        }
      }
    }
    return best
  }

  /** Alignment and gap snaps along x. A gap wins only when it is nearer; it brings its own guide lines. */
  private snapAxis(moving: BoxLike, boxes: BoxLike[], t: number): (AxisResult & { lines?: SnapLine[] }) | null {
    const near = this.bestAxis([moving.x, moving.x + moving.w / 2, moving.x + moving.w], boxes, t)
    const gap = this.snapGaps(moving, boxes, t)
    return gap && (!near || Math.abs(gap.delta) < Math.abs(near.delta)) ? gap : near
  }

  /** Snap a moving box (translate). Returns the offset to add and guide lines. */
  snapBox(moving: BoxLike, excludeIds: Iterable<string>, opts: { objects: boolean; grid: boolean }): { offset: VecLike; lines: SnapLine[] } {
    const t = this.threshold
    const boxes = opts.objects ? this.targetBoxes(new Set(excludeIds)) : []
    const flipped = boxes.map(flipBox)
    // An object or gap snap that lands exactly where the box already is still beats the grid.
    const xs = boxes.length ? this.snapAxis(moving, boxes, t) : null
    const ys = boxes.length ? this.snapAxis(flipBox(moving), flipped, t) : null
    let dx = xs ? xs.delta : 0
    let dy = ys ? ys.delta : 0

    const grid = this.editor.getDocument().gridSize
    if (opts.grid && grid > 0 && Number.isFinite(grid)) {
      if (!xs) dx = Math.round(moving.x / grid) * grid - moving.x
      if (!ys) dy = Math.round(moving.y / grid) * grid - moving.y
    }

    // Guide lines through every aligned point.
    const snapped = Box.translate(moving, { x: dx, y: dy })
    const lines: SnapLine[] = [...(xs?.lines ?? []), ...(ys?.lines?.map(flipLine) ?? [])]
    if (xs && !xs.lines) lines.push(this.alignLine(xs.value, snapped, boxes))
    if (ys && !ys.lines) lines.push(flipLine(this.alignLine(ys.value, flipBox(snapped), flipped)))
    return { offset: { x: dx, y: dy }, lines }
  }

  /** A vertical guide at x = `value`, as long as everything aligned with it. */
  private alignLine(value: number, moving: BoxLike, boxes: BoxLike[]): SnapLine {
    let lo = Infinity
    let hi = -Infinity
    const add = ({ x, y, w, h }: BoxLike) => {
      if (!(Math.abs(x - value) < EPS || Math.abs(x + w / 2 - value) < EPS || Math.abs(x + w - value) < EPS)) return
      lo = Math.min(lo, y, y + h)
      hi = Math.max(hi, y, y + h)
    }
    add(moving)
    boxes.forEach(add)
    // Nothing aligned at all (only possible through float noise at extreme zoom) must not draw an infinite guide.
    if (lo > hi) lo = hi = moving.y
    return { type: 'points', points: [{ x: value, y: lo }, { x: value, y: hi }] }
  }

  /** Equal-spacing snaps along x between neighboring shapes that overlap the moving box vertically. */
  private snapGaps(moving: BoxLike, boxes: BoxLike[], t: number) {
    let res: (AxisResult & { lines: SnapLine[] }) | null = null
    const row = boxes.filter((b) => b.y < moving.y + moving.h && b.y + b.h > moving.y).sort((a, b) => a.x - b.x)
    for (let i = 0; i < row.length - 1; i++) {
      const a = row[i]!
      const b = row[i + 1]!
      const end = a.x + a.w
      const gap = b.x - end
      if (gap <= 0) continue
      const inner = gap - moving.w
      // After both, before both, or (when it fits) in the middle between them.
      for (let k = 0; k < (inner > 0 ? 3 : 2); k++) {
        const value = k === 0 ? b.x + b.w + gap : k === 1 ? a.x - gap - moving.w : end + inner / 2
        const delta = value - moving.x
        if (!(Math.abs(delta) <= t && (!res || Math.abs(delta) < Math.abs(res.delta)))) continue
        const y = (Math.max(a.y, b.y, moving.y) + Math.min(a.y + a.h, b.y + b.h, moving.y + moving.h)) / 2
        const segs = k === 0 ? [end, b.x, b.x + b.w, value] : k === 1 ? [a.x - gap, a.x, end, b.x] : [end, value, value + moving.w, b.x]
        const line = (i: number): SnapLine => ({ type: 'gap', points: [{ x: segs[i]!, y }, { x: segs[i + 1]!, y }] })
        res = { delta, value, lines: [line(0), line(2)] }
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
      const flipped = boxes.map(flipBox)
      const bx = axes.x ? this.bestAxis([x], boxes, t) : null
      const by = axes.y ? this.bestAxis([y], flipped, t) : null
      if (bx) {
        x += bx.delta
        snappedX = true
      }
      if (by) {
        y += by.delta
        snappedY = true
      }
      const pBox = { x, y, w: 0, h: 0 }
      if (bx) lines.push(this.alignLine(bx.value, pBox, boxes))
      if (by) lines.push(flipLine(this.alignLine(by.value, flipBox(pBox), flipped)))
    }
    const grid = this.editor.getDocument().gridSize
    if (opts.grid && grid > 0 && Number.isFinite(grid)) {
      if (!snappedX && axes.x) x = Math.round(x / grid) * grid
      if (!snappedY && axes.y) y = Math.round(y / grid) * grid
    }
    return { point: { x, y, z: point.z }, lines }
  }
}
