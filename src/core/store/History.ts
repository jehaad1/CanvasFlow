import type { BaseRecord } from './records'
import type { RecordsDiff } from './diff'
import { cloneDiff, deepEqual, emptyDiff, invertDiff, isDiffEmpty, squashInto } from './diff'

export interface HistoryState {
  selectedIds: string[]
  pageId: string
}

export interface HistoryEntry<R extends BaseRecord = BaseRecord> {
  label: string
  diff: RecordsDiff<R>
  before: HistoryState
  after: HistoryState
  time: number
  /** Consecutive entries with the same key (e.g. nudges) merge within a short window. */
  mergeKey?: string
}

export interface HistoryOptions {
  /** Max undo steps kept. */
  limit?: number
  /** Window for merging entries that share a mergeKey (ms). */
  mergeWindow?: number
  now?: () => number
}

interface Open<R extends BaseRecord> {
  entry: HistoryEntry<R>
  depth: number
  /** 0: no change yet. 1: one, known to change something. 2: more, which together may come to nothing. */
  changes: 0 | 1 | 2
  /** The redo steps set aside when the first change landed in this step; they come back if the step is canceled or nets to nothing. */
  held?: HistoryEntry<R>[]
}

/**
 * Undo/redo of document changes. Changes between `begin` and `end` become one step; gestures that are
 * canceled call `bail` to roll back exactly to where they started.
 */
export class History<R extends BaseRecord = BaseRecord> {
  undos: HistoryEntry<R>[] = []
  redos: HistoryEntry<R>[] = []
  private open: Open<R> | null = null
  private ignoreDepth = 0
  private limit: number
  private mergeWindow: number
  private now: () => number
  private listeners = new Set<() => void>()

  constructor(
    private apply: (diff: RecordsDiff<R>, state: HistoryState) => void,
    private getState: () => HistoryState,
    opts: HistoryOptions = {},
  ) {
    // `NaN` compares false with every length, so it would keep every step: a limit that is not a number means the default.
    this.limit = typeof opts.limit === 'number' && !Number.isNaN(opts.limit) ? opts.limit : 200
    this.mergeWindow = opts.mergeWindow ?? 700
    this.now = opts.now ?? (() => Date.now())
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit() {
    for (const fn of Array.from(this.listeners)) {
      try {
        fn()
      } catch (err) {
        console.error('[canvasflow] history listener threw', err)
      }
    }
  }

  get canUndo() {
    return this.undos.length > 0 || (!!this.open && !isDiffEmpty(this.open.entry.diff))
  }

  get canRedo() {
    return this.redos.length > 0
  }

  get isRecording() {
    return this.ignoreDepth === 0
  }

  /** Run fn without recording its changes. */
  ignore<T>(fn: () => T): T {
    this.ignoreDepth++
    try {
      return fn()
    } finally {
      this.ignoreDepth--
    }
  }

  /** Start (or join) a step. */
  begin(label: string, mergeKey?: string) {
    if (this.open) {
      this.open.depth++
      return
    }
    const s = this.getState()
    this.open = {
      depth: 1,
      changes: 0,
      entry: { label, diff: emptyDiff<R>(), before: s, after: s, time: this.now(), mergeKey },
    }
  }

  /** Finish a step. */
  end() {
    if (!this.open) return
    this.open.depth--
    if (this.open.depth > 0) return
    const { entry, held, changes } = this.open
    this.open = null
    // Squashing compares by identity (cheap per frame), so a drag that ends where it started with fresh
    // objects still holds an update; drop those once, here, so no no-op step lands on the undo stack.
    if (changes !== 1) {
      const hadChanges = !isDiffEmpty(entry.diff)
      dropNoopUpdates(entry.diff)
      if (isDiffEmpty(entry.diff)) {
        // Nothing changed after all (a drag that ended where it began): what was undone can still be redone.
        if (held && !this.redos.length) this.redos = held
        // `canUndo` was true while the step was open; tell listeners it no longer is.
        if (hadChanges) this.emit()
        return
      }
    }
    entry.after = this.getState()
    this.push(entry)
  }

  /** Cancel the open step and revert everything it recorded. */
  bail() {
    if (!this.open) return
    const { entry, held } = this.open
    this.open = null
    if (!isDiffEmpty(entry.diff)) this.ignore(() => this.apply(invertDiff(entry.diff), entry.before))
    // Back at the document the redo steps were recorded against.
    if (held && !this.redos.length) this.redos = held
    this.emit()
  }

  get isOpen() {
    return !!this.open
  }

  /**
   * Feed a committed user diff. It is copied: listeners get the same object after this, and what they do to it must not reach undo.
   * The store passes `mayRepeat` false when it wrote no record twice, so the diff has something in it and nothing to clean up.
   */
  record(diff: RecordsDiff<R>, mayRepeat = true) {
    if (this.ignoreDepth > 0 || (mayRepeat && isDiffEmpty(diff))) return
    if (this.open) {
      squashInto(this.open.entry.diff, diff)
      this.open.changes = this.open.changes || mayRepeat ? 2 : 1
      // A new change ends the redo line now, not when the step closes: a gesture can stay open (a line being placed) while
      // the document changes, and redoing a step recorded against the old document would restore stale indexes and parents.
      if (this.redos.length) {
        this.open.held = this.redos
        this.redos = []
        this.emit()
      }
      return
    }
    const s = this.getState()
    this.push({ label: 'change', diff: cloneDiff(diff), before: s, after: s, time: this.now() })
  }

  private push(entry: HistoryEntry<R>) {
    const top = this.undos[this.undos.length - 1]
    if (top && entry.mergeKey && top.mergeKey === entry.mergeKey && entry.time - top.time < this.mergeWindow) {
      squashInto(top.diff, entry.diff)
      dropNoopUpdates(top.diff)
      top.after = entry.after
      top.time = entry.time
      // Nudge right then left nets to nothing: don't leave an empty step to undo.
      if (isDiffEmpty(top.diff)) this.undos.pop()
    } else {
      this.undos.push(entry)
      if (this.undos.length > this.limit) this.undos.splice(0, this.undos.length - this.limit)
    }
    this.redos = []
    this.emit()
  }

  /**
   * Undo the latest step. If applying it throws, the step goes back on the undo stack (nothing is lost, the redo stack
   * is untouched, listeners are not told of a change that did not happen) and the error is rethrown so the caller sees
   * it. Swallowing it instead would hide a broken step that then keeps failing silently.
   */
  undo(): HistoryEntry<R> | undefined {
    if (this.open) {
      // Undo mid-gesture: close what we have first.
      this.open.depth = 1
      this.end()
    }
    const entry = this.undos.pop()
    if (!entry) return undefined
    try {
      this.ignore(() => this.apply(invertDiff(entry.diff), entry.before))
    } catch (err) {
      this.undos.push(entry)
      throw err
    }
    this.redos.push(entry)
    this.emit()
    return entry
  }

  /** Redo the latest undone step; a throwing `apply` puts it back on the redo stack and rethrows, like `undo`. */
  redo(): HistoryEntry<R> | undefined {
    const entry = this.redos.pop()
    if (!entry) return undefined
    try {
      this.ignore(() => this.apply(entry.diff, entry.after))
    } catch (err) {
      this.redos.push(entry)
      throw err
    }
    this.undos.push(entry)
    this.emit()
    return entry
  }

  clear() {
    this.undos = []
    this.redos = []
    this.open = null
    this.emit()
  }
}

/** Remove updates whose before and after are structurally equal (a move away and back). Mutates `d`. */
function dropNoopUpdates<R extends BaseRecord>(d: RecordsDiff<R>) {
  for (const id in d.updated) {
    const [from, to] = d.updated[id]!
    if (from === to || deepEqual(from, to)) delete d.updated[id]
  }
}
