import type { BoxLike } from '../math/box'
import type { ShapeRecord } from '../store/records'

const CELL = 256
const MAX_CELLS = 64
const LIMIT = 32767

function cell(v: number) {
  const c = Math.floor(v / CELL)
  return c < -LIMIT ? -LIMIT : c > LIMIT ? LIMIT : c
}

const keyOf = (cx: number, cy: number) => (cx + LIMIT) * 65536 + (cy + LIMIT)
const bucket = (key: number, mask: number) => (Math.imul(key, 0x9e3779b1) >>> 8) & mask

/** Keys of the cells a box (left, top, right, bottom) covers, or null when they are more than `max` or the box is no box (NaN). */
function cellsOf(l: number, t: number, r: number, b: number, max: number): number[] | null {
  const x0 = cell(l)
  const y0 = cell(t)
  const x1 = cell(r)
  const y1 = cell(b)
  if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= max)) return null
  const keys: number[] = []
  for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) keys.push(keyOf(cx, cy))
  return keys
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

  insert(id: string, b: BoxLike) {
    this.remove(id)
    const keys = cellsOf(b.x, b.y, b.x + b.w, b.y + b.h, MAX_CELLS)
    this.entries.set(id, keys)
    if (!keys) this.big.add(id)
    for (const k of keys ?? []) {
      const set = this.cells.get(k)
      if (set) set.add(id)
      else this.cells.set(k, new Set([id]))
    }
  }

  remove(id: string) {
    this.big.delete(id)
    for (const k of this.entries.get(id) ?? []) {
      const set = this.cells.get(k)!
      set.delete(id)
      if (!set.size) this.cells.delete(k)
    }
    this.entries.delete(id)
  }

  /** Ids whose cells touch the box, or null when the box is too large for the grid to help. */
  query(b: BoxLike, maxCells = 256): Set<string> | null {
    const keys = cellsOf(b.x, b.y, b.x + b.w, b.y + b.h, maxCells)
    if (!keys) return null
    const out = new Set(this.big)
    for (const k of keys) for (const id of this.cells.get(k) ?? []) out.add(id)
    return out
  }
}

/**
 * Visual page bounds of a page's shapes, in paint order, as flat numbers: one pass over them tests a whole page against a box in
 * microseconds and answers in paint order. Small boxes on big pages use a grid of positions instead. Entries are keyed on record
 * identity (records are immutable), so `sync` only reads the bounds of what changed. Drop the index when geometry changes without
 * the record (fonts, an asset).
 */
export class BoundsIndex {
  /** Page and store version of the list, for whoever keeps the index in step. */
  key = ''
  private list: readonly ShapeRecord[] = []
  /** Left, top, right, bottom of each shape. */
  private b = new Float64Array(0)
  /**
   * Positions by cell, in flat arrays: bucket `h` holds `items[start[h]]` up to `items[start[h + 1]]`, and cells share buckets by hash.
   * It is never edited: a position that changes later joins `loose`, which every query reads. A position found where it no longer is
   * fails the exact test. Built once it is asked for often enough, dropped when many positions change.
   */
  private start: Uint32Array | null = null
  private items = new Uint32Array(0)
  /** Positions that changed since, and those that cover too many cells. */
  private loose = new Set<number>()
  private room = 0
  private asked = 0

  /** Take over a list. `at`: the only positions that differ from the last one, when the caller knows. */
  sync(list: readonly ShapeRecord[], boundsOf: (s: ShapeRecord) => BoxLike, at?: number[]) {
    const old = this.list
    if (old === list) return
    const n = list.length
    // If reading bounds throws, the next sync starts over.
    this.list = []
    if (!old.length) this.start = null
    if (this.b.length < n * 4 || this.b.length > n * 16 + 4096) {
      const b = new Float64Array(n * 5)
      b.set(this.b.subarray(0, b.length))
      this.b = b
    }
    let changed = 0
    for (let j = 0; j < (at ?? list).length; j++) {
      const i = at ? at[j]! : j
      const s = list[i]!
      if (old[i] === s) continue
      if (this.start && this.loose.add(i).size > this.room) this.start = null
      // While everything moves, a grid would be out of date before it paid off.
      if (++changed === 1000) this.asked = 0
      const r = boundsOf(s)
      const o = i * 4
      this.b[o] = r.x
      this.b[o + 1] = r.y
      this.b[o + 2] = r.x + r.w
      this.b[o + 3] = r.y + r.h
    }
    this.list = list
  }

  /** The shapes whose bounds touch the box (the same test as `Box.collides`), in paint order. */
  query(box: BoxLike): ShapeRecord[] {
    const { list, b } = this
    const n = list.length
    const out: ShapeRecord[] = []
    const l = box.x
    const t = box.y
    const r = l + box.w
    const m = t + box.h
    // Building the grid costs about as much as eight scans, and only helps for an area with few cells for the size of the page.
    const keys = cellsOf(l, t, r, m, n / 32)
    const touches = (o: number) => !(b[o + 2]! < l || r < b[o]! || b[o + 3]! < t || m < b[o + 1]!)
    if (!keys || (!this.start && ++this.asked < 8)) {
      for (let i = 0; i < n; i++) if (touches(i * 4)) out.push(list[i]!)
      return out
    }
    const start = this.start ?? this.build(n)
    const hits: number[] = []
    const look = (i: number) => {
      if (i < n && touches(i * 4)) hits.push(i)
    }
    for (const k of keys) {
      const h = bucket(k, start.length - 2)
      for (let j = start[h]!; j < start[h + 1]!; j++) look(this.items[j]!)
    }
    this.loose.forEach(look)
    hits.sort((x, y) => x - y)
    // A shape in several of the cells was found in each.
    for (let i = 0; i < hits.length; i++) if (hits[i] !== hits[i - 1]) out.push(list[hits[i]!]!)
    return out
  }

  private build(n: number): Uint32Array {
    const { b, loose } = this
    let size = 1
    while (size < n) size *= 2
    const start = (this.start = new Uint32Array(size + 1))
    loose.clear()
    // Count what each bucket holds, then fill it from its end.
    for (let fill = 0; fill < 2; fill++) {
      for (let i = 0; i < n; i++) {
        const o = i * 4
        const x0 = cell(b[o]!)
        const y0 = cell(b[o + 1]!)
        const x1 = cell(b[o + 2]!)
        const y1 = cell(b[o + 3]!)
        if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= MAX_CELLS)) loose.add(i)
        else
          for (let cx = x0; cx <= x1; cx++)
            for (let cy = y0; cy <= y1; cy++) {
              const h = bucket(keyOf(cx, cy), size - 1)
              if (fill) this.items[--start[h]!] = i
              else start[h]!++
            }
      }
      if (fill) break
      for (let h = 0; h < size; h++) start[h + 1]! += start[h]!
      this.items = new Uint32Array(start[size]!)
    }
    this.room = loose.size + 1000
    return start
  }
}
