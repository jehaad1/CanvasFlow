import type { BoxLike } from '../math/box'

const CELL = 256
const MAX_CELLS = 64
const LIMIT = 32767

function cell(v: number) {
  const c = Math.floor(v / CELL)
  return c < -LIMIT ? -LIMIT : c > LIMIT ? LIMIT : c
}

function key(cx: number, cy: number) {
  return (cx + LIMIT) * 65536 + (cy + LIMIT)
}

/**
 * Uniform grid over page space, so point and small-area queries touch the shapes nearby instead of
 * every shape on the page. Shapes spanning many cells (or with non-finite bounds) live in one list
 * that every query includes. Results are candidates; callers still run exact tests.
 */
export class SpatialGrid {
  private cells = new Map<number, Set<string>>()
  private big = new Set<string>()
  private entries = new Map<string, number[] | null>()

  get size() {
    return this.entries.size
  }

  insert(id: string, b: BoxLike) {
    this.remove(id)
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.w) || !Number.isFinite(b.h)) {
      this.big.add(id)
      this.entries.set(id, null)
      return
    }
    const x0 = cell(b.x)
    const y0 = cell(b.y)
    const x1 = cell(b.x + b.w)
    const y1 = cell(b.y + b.h)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) {
      this.big.add(id)
      this.entries.set(id, null)
      return
    }
    const keys: number[] = []
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = key(cx, cy)
        let set = this.cells.get(k)
        if (!set) this.cells.set(k, (set = new Set()))
        set.add(id)
        keys.push(k)
      }
    }
    this.entries.set(id, keys)
  }

  remove(id: string) {
    const keys = this.entries.get(id)
    if (keys === undefined) return
    this.entries.delete(id)
    if (keys === null) {
      this.big.delete(id)
      return
    }
    for (const k of keys) {
      const set = this.cells.get(k)
      if (!set) continue
      set.delete(id)
      if (!set.size) this.cells.delete(k)
    }
  }

  /** Ids whose cells touch the box, or null when the box is too large for the grid to help. */
  query(b: BoxLike, maxCells = 256): Set<string> | null {
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.w) || !Number.isFinite(b.h)) return null
    const x0 = cell(b.x)
    const y0 = cell(b.y)
    const x1 = cell(b.x + b.w)
    const y1 = cell(b.y + b.h)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > maxCells) return null
    const out = new Set(this.big)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const set = this.cells.get(key(cx, cy))
        if (set) for (const id of set) out.add(id)
      }
    }
    return out
  }
}
