import type { AnyRecord, BaseRecord } from './records'
import type { RecordsDiff } from './diff'
import { emptyDiff, rebaseUpdate, deepEqual, addInto, updateInto, removeInto } from './diff'

const EMPTY_HANDLERS: readonly SideEffectHandlers<any>[] = []

/** Who caused a change. Only `user` changes enter history and get broadcast to peers. */
export type ChangeSource = 'user' | 'remote' | 'system'

export interface StoreChange<R extends BaseRecord = AnyRecord> {
  diff: RecordsDiff<R>
  source: ChangeSource
  /**
   * The `store.version` this change produced. Delivery can lag the store (a change committed by a
   * listener is queued until the current delivery finishes), so `store.version` may already be ahead
   * of the change being handled; caches that patch themselves per change must compare against this.
   */
  version: number
}

export type StoreListener<R extends BaseRecord = AnyRecord> = (change: StoreChange<R>) => void

export interface SideEffectHandlers<R extends BaseRecord = AnyRecord> {
  /** Return a modified record, or the same record. */
  beforeCreate?: (record: R, source: ChangeSource) => R
  afterCreate?: (record: R, source: ChangeSource) => void
  beforeChange?: (prev: R, next: R, source: ChangeSource) => R
  afterChange?: (prev: R, next: R, source: ChangeSource) => void
  /** Return false to veto the delete. */
  beforeDelete?: (record: R, source: ChangeSource) => boolean | void
  afterDelete?: (record: R, source: ChangeSource) => void
}

/**
 * The single source of truth. Records are immutable: every update stores a new object, so caches can
 * be keyed by identity. Changes made inside `transact` are delivered to listeners as one diff.
 */
export class Store<R extends BaseRecord = AnyRecord> {
  private records = new Map<string, R>()
  private byType = new Map<string, Map<string, R>>()
  private listeners = new Set<StoreListener<R>>()
  private sideEffects = new Map<string, SideEffectHandlers<R>[]>()
  private pending: RecordsDiff<R> | null = null
  /** How many records `pending` holds, and whether one of them was written more than once. @internal */
  pendingSize = 0
  private pendingAgain = false
  private pendingSource: ChangeSource = 'user'
  private depth = 0
  /** Committed changes waiting for delivery, and whether a delivery loop is running. */
  private queue: StoreChange<R>[] = []
  private delivering = false
  /**
   * Called synchronously the moment a change commits, before it is queued for listeners. The editor records
   * history here: a change made by a listener is delivered late, after the caller's `history.ignore` or
   * gesture scope has already closed, so history must look at its state at commit time. `again`: some record was written more than once,
   * so the diff may hold an update that changes nothing.
   */
  onCommit: ((change: StoreChange<R>, again: boolean) => void) | null = null
  /**
   * Called synchronously for every record written (`prev` and `next`) or removed (`next` undefined), also inside an open transaction and
   * with side effects off. An index over some records stays exact by following this instead of rebuilding when the store version moves.
   */
  onRecord: ((prev: R | undefined, next: R | undefined) => void) | null = null
  private sideEffectsEnabled = true
  /** Monotonic version, bumped on every committed change. */
  version = 0

  get(id: string): R | undefined {
    return this.records.get(id)
  }

  has(id: string): boolean {
    return this.records.has(id)
  }

  /** All records of a type (live map view, don't mutate). */
  ofType<T extends R = R>(typeName: string): Map<string, T> {
    let m = this.byType.get(typeName)
    if (!m) this.byType.set(typeName, (m = new Map()))
    return m as unknown as Map<string, T>
  }

  all(): R[] {
    return Array.from(this.records.values())
  }

  get size() {
    return this.records.size
  }

  listen(fn: StoreListener<R>): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  registerSideEffects(typeName: string, handlers: SideEffectHandlers<R>): () => void {
    // Copy on write: a handler may unsubscribe (or register another) while the list is being iterated.
    this.sideEffects.set(typeName, (this.sideEffects.get(typeName) ?? []).concat(handlers))
    return () => {
      const l = this.sideEffects.get(typeName)
      const i = l ? l.indexOf(handlers) : -1
      if (l && i >= 0) this.sideEffects.set(typeName, l.slice(0, i).concat(l.slice(i + 1)))
    }
  }

  /** Run `fn` with side effects off (used when applying undo/redo or remote diffs verbatim). */
  withoutSideEffects<T>(fn: () => T): T {
    const prev = this.sideEffectsEnabled
    this.sideEffectsEnabled = false
    try {
      return fn()
    } finally {
      this.sideEffectsEnabled = prev
    }
  }

  /** Group changes into one diff. Nested calls join the outermost transaction. */
  transact<T>(fn: () => T, source: ChangeSource = 'user'): T {
    const outer = this.depth === 0
    if (outer) {
      this.pending = emptyDiff<R>()
      this.pendingAgain = false
      this.pendingSource = source
    }
    this.depth++
    try {
      return fn()
    } finally {
      this.depth--
      if (outer) this.flush()
    }
  }

  get isInTransaction() {
    return this.depth > 0
  }

  /** Changes made so far in the open transaction (null outside one). Read-only. */
  get pendingDiff(): Readonly<RecordsDiff<R>> | null {
    return this.pending
  }

  get currentSource(): ChangeSource {
    return this.depth > 0 ? this.pendingSource : 'user'
  }

  /**
   * Commit the open transaction and deliver it. Delivery is ordered: a listener that mutates the store
   * commits a new change (and bumps `version`) right away, but that change is queued and handed to
   * every listener only after the current change has reached all of them. So no listener ever sees
   * change #2 before change #1. The outermost call still returns after everything has been delivered.
   */
  private flush() {
    const diff = this.pending
    const source = this.pendingSource
    const size = this.pendingSize
    this.pending = null
    this.pendingSize = 0
    if (!diff || !size) return
    const change = { diff, source, version: ++this.version }
    if (this.onCommit) {
      try {
        this.onCommit(change, this.pendingAgain)
      } catch (err) {
        console.error('[canvasflow] store commit hook threw', err)
      }
    }
    this.queue.push(change)
    if (this.delivering) return
    this.delivering = true
    try {
      for (let change = this.queue.shift(); change; change = this.queue.shift()) {
        for (const fn of Array.from(this.listeners)) {
          // Skip listeners removed by an earlier listener during this delivery.
          if (!this.listeners.has(fn)) continue
          try {
            fn(change)
          } catch (err) {
            console.error('[canvasflow] store listener threw', err)
          }
        }
      }
    } finally {
      this.delivering = false
    }
  }

  private handlers(typeName: string): readonly SideEffectHandlers<R>[] {
    return this.sideEffectsEnabled ? (this.sideEffects.get(typeName) ?? EMPTY_HANDLERS) : EMPTY_HANDLERS
  }

  /** Count what folding a write into the open transaction did to its diff. */
  private folded(grew: number) {
    this.pendingSize += grew
    if (grew < 1) this.pendingAgain = true
  }

  private setRaw(rec: R, prev: R | undefined) {
    if (prev && prev.typeName !== rec.typeName) this.byType.get(prev.typeName)?.delete(rec.id)
    this.records.set(rec.id, rec)
    let byType = this.byType.get(rec.typeName)
    if (!byType) this.byType.set(rec.typeName, (byType = new Map()))
    byType.set(rec.id, rec)
    if (this.onRecord) this.onRecord(prev, rec)
  }

  private deleteRaw(rec: R) {
    this.records.delete(rec.id)
    this.byType.get(rec.typeName)?.delete(rec.id)
    if (this.onRecord) this.onRecord(rec, undefined)
  }

  /** Create or replace records. */
  put(records: R[], source?: ChangeSource): void {
    if (!records.length) return
    this.transact(() => {
      const src = this.pendingSource
      for (let i = 0; i < records.length; i++) {
        let rec = records[i]!
        // Diffs are keyed by id in plain objects: `__proto__` would swap the object's prototype for the record instead of adding one.
        if (rec.id === '__proto__') continue
        const prev = this.records.get(rec.id)
        if (prev) {
          if (prev === rec) continue
          for (const h of this.handlers(rec.typeName)) if (h.beforeChange) rec = h.beforeChange(prev, rec, src)
          if (prev === rec || deepEqual(prev, rec)) continue
          rec = Object.freeze(rec) as R
          this.setRaw(rec, prev)
          if (this.pending) this.folded(updateInto(this.pending, rec.id, prev, rec))
          for (const h of this.handlers(rec.typeName)) h.afterChange?.(prev, rec, src)
        } else {
          for (const h of this.handlers(rec.typeName)) if (h.beforeCreate) rec = h.beforeCreate(rec, src)
          rec = Object.freeze(rec) as R
          this.setRaw(rec, this.records.get(rec.id))
          if (this.pending) this.folded(addInto(this.pending, rec.id, rec))
          for (const h of this.handlers(rec.typeName)) h.afterCreate?.(rec, src)
        }
      }
    }, source ?? this.currentSource)
  }

  update(id: string, updater: (r: R) => R, source?: ChangeSource): R | undefined {
    const prev = this.records.get(id)
    if (!prev) return undefined
    const next = updater(prev)
    if (next === prev) return prev
    this.put([next], source)
    return this.records.get(id)
  }

  remove(ids: Iterable<string>, source?: ChangeSource): void {
    this.transact(() => {
      const src = this.pendingSource
      for (const id of ids) {
        const rec = this.records.get(id)
        if (!rec) continue
        let veto = false
        for (const h of this.handlers(rec.typeName)) if (h.beforeDelete?.(rec, src) === false) veto = true
        if (veto) continue
        // A side effect may already have removed it.
        if (!this.records.has(id)) continue
        this.deleteRaw(rec)
        if (this.pending) this.folded(removeInto(this.pending, id, rec))
        for (const h of this.handlers(rec.typeName)) h.afterDelete?.(rec, src)
      }
    }, source ?? this.currentSource)
  }

  /**
   * Apply a diff. With `rebase`, updates only touch fields that changed (undo/redo on top of
   * collaborators' edits); otherwise records are written verbatim.
   */
  applyDiff(diff: RecordsDiff<R>, opts: { source?: ChangeSource; rebase?: boolean; runSideEffects?: boolean } = {}) {
    const run = () =>
      this.transact(() => {
        const toPut: R[] = []
        let firstType: string | undefined
        let mixedTypes = false
        const pushPut = (r: R) => {
          if (firstType === undefined) firstType = r.typeName
          else if (!mixedTypes && r.typeName !== firstType) mixedTypes = true
          toPut.push(r)
        }
        for (const id in diff.added) pushPut(diff.added[id]!)
        for (const id in diff.updated) {
          const [from, to] = diff.updated[id]!
          const current = this.records.get(id)
          if (!current) {
            if (!opts.rebase) pushPut(to)
            continue
          }
          pushPut(opts.rebase ? rebaseUpdate(current, from, to) : to)
        }
        // Keep deterministic order: parents (pages) before children.
        if (mixedTypes) toPut.sort((a, b) => typeOrder(a.typeName) - typeOrder(b.typeName))
        if (toPut.length) this.put(toPut)
        let hasRemoved = false
        for (const _ in diff.removed) {
          hasRemoved = true
          break
        }
        if (hasRemoved) this.remove(Object.keys(diff.removed))
      }, opts.source ?? 'user')
    if (opts.runSideEffects) run()
    else this.withoutSideEffects(run)
  }

  /** Replace everything (no side effects). */
  load(records: R[], source: ChangeSource = 'system') {
    this.withoutSideEffects(() =>
      this.transact(() => {
        if (this.records.size) {
          const keep = new Set<string>()
          for (let i = 0; i < records.length; i++) keep.add(records[i]!.id)
          const toRemove: string[] = []
          for (const id of this.records.keys()) if (!keep.has(id)) toRemove.push(id)
          if (toRemove.length) this.remove(toRemove)
        }
        this.put(records)
      }, source),
    )
  }

  serialize(filter?: (r: R) => boolean): R[] {
    const out = this.all()
    return filter ? out.filter(filter) : out
  }
}

function typeOrder(t: string) {
  return t === 'document' ? 0 : t === 'page' ? 1 : t === 'asset' ? 2 : t === 'shape' ? 3 : 4
}
