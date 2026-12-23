import { own } from '../utils/own'
import type { BoxLike, SelectionHandle } from '../math/box'
import { Box } from '../math/box'
import type { MatLike } from '../math/mat'
import { Mat } from '../math/mat'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { clamp, normalizeAngle, approximately, PI } from '../math/utils'
import { Geometry, GroupGeometry, rectVertices } from '../geometry/Geometry'
import { pointInPolygon } from '../geometry/intersect'
import { Store } from '../store/Store'
import type { StoreChange } from '../store/Store'
import { History } from '../store/History'
import type { HistoryState } from '../store/History'
import type { RecordsDiff } from '../store/diff'
import { isShallow } from '../store/diff'
import { BoundsIndex } from './spatial'
import type { AnyRecord, AssetRecord, BindingRecord, DocumentRecord, PageRecord, ShapeRecord } from '../store/records'
import { DOCUMENT_ID, isShape } from '../store/records'
import { Emitter } from '../utils/emitter'
import { createId } from '../utils/id'
import { compareIndex, safeIndexBetween as indexBetween, safeIndicesBetween as indicesBetween } from '../utils/fractional-index'
import type { ShapeHandle, ShapeUtil, ShapeUtilConstructor } from '../shapes/ShapeUtil'
import type { ArrowBinding, ArrowShape } from '../shapes/ArrowShape'
import { UnknownShapeUtil } from '../shapes/SpecShape'
import type { SharedStyles, StyleKey } from '../styles'
import { defaultStyles, STYLE_KEYS } from '../styles'
import type { TextLayout, TextMeasurer, TextStyle } from '../text'
import { approximateMeasurer, CachedMeasurer, layoutText, strongDirection } from '../text'
import type { RenderContext } from '../shapes/ShapeUtil'
import type { RenderNode } from '../render/nodes'
import { RootState, StateNode } from './StateNode'
import type { StateNodeConstructor } from './StateNode'
import type {
  Camera,
  ClickEventInfo,
  CustomEvents,
  EditorEvents,
  EventInfo,
  HitTarget,
  InstanceState,
  KeyboardEventInfo,
  PinchEventInfo,
  PointerEventInfo,
  PointerType,
  WheelEventInfo,
} from './types'
import { SnapManager } from './snapping'
import { computeArrowUpdate } from './arrows'
import { captureTransform, resizeShapes, rotateShapes } from './transforms'
import type { CanvasFlowContent } from './content'
import { CONTENT_VERSION, cleanAssets, fillShapeProps, remapContent, sanitizeRemoteRecord, sanitizeShapeRecord } from './content'
import { ActionRegistry } from '../actions/ActionRegistry'
import type { ActionDefinition } from '../actions/ActionRegistry'
import { migrateSnapshot, SCHEMA_VERSION } from './migrations'
import type { CanvasFlowSnapshot } from './migrations'

export interface Scheduler {
  raf(cb: (t: number) => void): unknown
  caf(handle: unknown): void
  now(): number
  setTimeout(cb: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultScheduler: Scheduler = {
  raf: (cb) =>
    typeof (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame === 'function'
      ? (globalThis as unknown as { requestAnimationFrame(cb: (t: number) => void): number }).requestAnimationFrame(cb)
      : setTimeout(() => cb(Date.now()), 16),
  caf: (h) =>
    typeof (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame === 'function'
      ? (globalThis as unknown as { cancelAnimationFrame(h: unknown): void }).cancelAnimationFrame(h)
      : clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => {
    const perf = (globalThis as { performance?: { now(): number } }).performance
    return perf ? perf.now() : Date.now()
  },
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export interface CanvasFlowPlugin {
  name: string
  shapes?: ShapeUtilConstructor<any>[]
  tools?: StateNodeConstructor[]
  actions?: ActionDefinition[]
  setup?(editor: Editor): void | (() => void)
}

export interface EditorOptions {
  shapes?: ShapeUtilConstructor<any>[]
  tools?: StateNodeConstructor[]
  plugins?: CanvasFlowPlugin[]
  initialState?: Partial<InstanceState>
  /** Document to open (what `getSnapshot()` returned; older versions are migrated). */
  snapshot?: CanvasFlowSnapshot
  measurer?: TextMeasurer
  scheduler?: Scheduler
  /** Mac/iOS: Mod = ⌘. */
  isApple?: boolean
  /** Start read-only (default false). A board saved by a newer build opens read-only whatever this says; see `isFromNewerVersion`. */
  readonly?: boolean
  /** Unique client id (collaboration); a random one by default. */
  clientId?: string
  /** Max undo steps (default 300). */
  historyLimit?: number
  /** Where images and other binary assets are uploaded (default: embedded data URLs). */
  assets?: import('../persistence').AssetStore
}

/** What is known about one shape record. */
interface Measured {
  shape: ShapeRecord
  geo?: Geometry
  /** The outline came from the props alone, so it stays true for a record that only moved. */
  keep?: boolean
  body?: BoxLike
  visual?: BoxLike
}

/** A page with nothing on it. */
const blankPage = (id: string, name: string, index: string): PageRecord => ({ id, typeName: 'page', name, index, background: '', meta: {} })
/**
 * The id of the blank page a new editor starts with. It is the same in every editor, so two blank clients that open an empty room
 * together seed one page, not one each (a random id gave each its own page, and neither showed what the other drew).
 */
const FIRST_PAGE_ID = 'page:first'

/** What `getDocument()` reports while the store holds no document record. */
const DEFAULT_DOCUMENT: DocumentRecord = /* @__PURE__ */ Object.freeze({ id: DOCUMENT_ID, typeName: 'document', name: 'Untitled', gridSize: 20, meta: {} }) as DocumentRecord

/** What a page without a stored camera reports; one object, so `editor.camera` keeps its identity. */
const DEFAULT_CAMERA: Camera = /* @__PURE__ */ Object.freeze({ x: 0, y: 0, z: 1 })

/** A value kept per page id in a plain object: a page named `constructor` or `toString` (ids come from peers) must not find an inherited member. */
/** Is `p` inside a filled part of the outline (a group: any of its parts, so a filled box with a label counts too)? */
function filledAround(geo: Geometry, p: VecLike, depth = 0): boolean {
  if (geo instanceof GroupGeometry) return depth < 8 && geo.children.some((c) => filledAround(c, p, depth + 1))
  return geo.isClosed && geo.isFilled && pointInPolygon(p, geo.vertices)
}

/** Page-space box around a local box of `shape`: the smallest one that holds its four corners where the shape's position and turn put them. */
function pageBox(shape: ShapeRecord, b: BoxLike): BoxLike {
  const cos = shape.rotation ? Math.cos(shape.rotation) : 1
  const sin = shape.rotation ? Math.sin(shape.rotation) : 0
  const c = shape.rotation ? -sin : 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < 4; i++) {
    const lx = i === 1 || i === 2 ? b.x + b.w : b.x
    const ly = i > 1 ? b.y + b.h : b.y
    const x = cos * lx + c * ly + shape.x
    const y = sin * lx + cos * ly + shape.y
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/** Paint order among siblings: by fractional index, ties by id so every replica agrees. */
function byPaintOrder(a: ShapeRecord, b: ShapeRecord): number {
  return compareIndex(a.index, b.index) || (a.id < b.id ? -1 : 1)
}

/** Position of `shape` in a list sorted by `byPaintOrder` (found by its place, not by scanning), or -1 when it is not there. */
function findSorted(list: ShapeRecord[], shape: ShapeRecord): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (byPaintOrder(list[mid]!, shape) < 0) lo = mid + 1
    else hi = mid
  }
  return list[lo]?.id === shape.id ? lo : -1
}

function ownEntry<T>(map: Record<string, T>, key: string): T | undefined {
  return own(map, key) ? map[key] : undefined
}

/** Frames inside frames are drawn, listed and exported down to this depth; anything deeper is not reached (a hostile document could nest without end). */
export const MAX_NESTING = 512

/**
 * Everything below `rootId` in paint order (pre-order). Iterative: a document is untrusted, and a chain of tens of
 * thousands of nested frames must not overflow the stack. `guard` also skips ids already seen, so parents that loop
 * back on themselves end the walk instead of growing it forever (the page walk needs none: a tree hangs off the page).
 * `maxDepth` stops going down after that many levels.
 */
function collectTree(map: Map<string, ShapeRecord[]>, rootId: string, guard = false, maxDepth = Infinity): ShapeRecord[] {
  const out: ShapeRecord[] = []
  const seen = guard ? new Set<string>([rootId]) : null
  const stack: { list: ShapeRecord[]; i: number }[] = [{ list: map.get(rootId) ?? [], i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]!
    if (top.i >= top.list.length) {
      stack.pop()
      continue
    }
    const s = top.list[top.i++]!
    if (seen) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
    }
    out.push(s)
    const kids = stack.length < maxDepth ? map.get(s.id) : undefined
    if (kids) stack.push({ list: kids, i: 0 })
  }
  return out
}

/**
 * The shape with a finite x, y and rotation and an opacity inside 0..1. A value that is not (NaN, Infinity from an overflow,
 * a string) is replaced by the one in `fallback` (the record before the change) or a default; the same record comes back when all is well.
 */
function withFiniteBase(s: ShapeRecord, fallback?: ShapeRecord): ShapeRecord {
  const o = s.opacity
  const sane = (v: unknown) => typeof v === 'number' && Math.abs(v) <= MAX_MAGNITUDE
  if (sane(s.x) && sane(s.y) && Number.isFinite(s.rotation) && Number.isFinite(o) && o >= 0 && o <= 1) return s
  const ok = (v: unknown, d: number | undefined, def: number) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof d === 'number' && Number.isFinite(d) ? d : def)
  const pos = (v: unknown, d: number | undefined) => (sane(v) ? (v as number) : sane(d) ? d! : 0)
  return {
    ...s,
    x: pos(s.x, fallback?.x),
    y: pos(s.y, fallback?.y),
    rotation: ok(s.rotation, fallback?.rotation, 0),
    opacity: Math.min(1, Math.max(0, ok(s.opacity, fallback?.opacity, 1))),
  }
}

/** Positions and prop numbers beyond this are overflow in the making (a size times a stroke scale, a sum of two positions), not a drawing. */
const MAX_MAGNITUDE = 1e15

/** Does a value hold a number that is not usable (not finite, or beyond MAX_MAGNITUDE), at any depth (a point list with one NaN in it)? */
function hasBadNumber(v: unknown, depth = 0): boolean {
  if (typeof v === 'number') return !(Math.abs(v) <= MAX_MAGNITUDE)
  if (!v || typeof v !== 'object' || depth > 6) return false
  if (Array.isArray(v)) return v.some((x) => hasBadNumber(x, depth + 1))
  // A point needs both coordinates: `{ x: 3 }` would put NaN into every bound the shape has.
  const o = v as { x?: unknown; y?: unknown }
  if (('x' in o || 'y' in o) && (typeof o.x !== 'number' || typeof o.y !== 'number')) return true
  for (const k in v as Record<string, unknown>) if (hasBadNumber((v as Record<string, unknown>)[k], depth + 1)) return true
  return false
}

/**
 * A props patch from a caller, without the entries that would corrupt the shape: `undefined` or a non-finite number
 * (`NaN`, `Infinity`, also inside a point list) overwrote the good value and made every bound and hit test non-finite,
 * so such an entry is skipped and the shape keeps what it had (or its default).
 */
function cleanPropsPatch(props: unknown): Record<string, unknown> {
  if (!props || typeof props !== 'object') return {}
  let out: Record<string, unknown> | null = null
  for (const k in props as Record<string, unknown>) {
    const v = (props as Record<string, unknown>)[k]
    if (v !== undefined && !hasBadNumber(v)) continue
    if (!out) out = { ...(props as Record<string, unknown>) }
    delete out[k]
  }
  return out ?? (props as Record<string, unknown>)
}

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 16
export const ZOOM_STEPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16]

const DRAG_THRESHOLD: Record<PointerType, number> = { mouse: 4, pen: 6, touch: 10 }
const HIT_TOLERANCE: Record<PointerType, number> = { mouse: 4, pen: 6, touch: 12 }
const HANDLE_RADIUS: Record<PointerType, number> = { mouse: 8, pen: 10, touch: 18 }
const DOUBLE_CLICK_MS = 450
const LONG_PRESS_MS = 500
/** A gesture whose pointer sent nothing for this long has probably lost its up event. */
const STALE_GESTURE_MS = 1500

export interface Inputs {
  originScreen: VecLike
  originPage: VecLike
  currentScreen: VecLike
  currentPage: VecLike
  previousScreen: VecLike
  previousPage: VecLike
  isPointing: boolean
  isDragging: boolean
  isPanning: boolean
  isPinching: boolean
  isSpaceDown: boolean
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  /** Ctrl on Windows/Linux, ⌘ on Apple. */
  accelKey: boolean
  pointerType: PointerType
  pointerId: number
  button: number
  pressure: number
  keys: Set<string>
  /** Points since the last move (freehand). */
  coalesced: VecLike[]
  lastPointer: PointerEventInfo | null
}

export class Editor {
  readonly store = new Store<AnyRecord>()
  readonly history: History<AnyRecord>
  readonly snaps: SnapManager
  readonly actions: ActionRegistry
  readonly root: StateNode
  readonly clientId: string
  readonly isApple: boolean
  readonly scheduler: Scheduler
  readonly inputs: Inputs
  /** Asset store (uploads); null = embed data URLs. */
  assets: import('../persistence').AssetStore | null
  private emitter = new Emitter<EditorEvents>()
  private customEmitter = new Emitter<Record<string, unknown>>()
  private utils = new Map<string, ShapeUtil<any>>()
  private _state: InstanceState
  private measurer: CachedMeasurer
  /** What was measured of each shape in the document, by id; an entry answers only for the very record it holds, and leaves with the shape. */
  private measured = new Map<string, Measured>()
  /**
   * The same by record: for those the document does not hold (a gesture's snapshot, a preview, an old version out of the history), and
   * for outlines the props do not settle. Such a record keeps the one outline it was measured with, also when undo brings it back.
   */
  private measuredLoose = new WeakMap<ShapeRecord, Measured>()
  /** Index of the topmost child per parent that was asked for, kept exact as records change (also inside a transaction). */
  private lastChild = new Map<string, string | null>()
  private renderCache = new WeakMap<object, { key: string; node: RenderNode | null }>()
  /** Assets written since the last change was handled (see `dropGeometryOfAssets`). */
  private changedAssets = new Set<string>()
  private childCache: { version: number; map: Map<string, ShapeRecord[]> } | null = null
  private renderingCache: { version: number; pageId: string; list: ShapeRecord[]; pos?: Map<string, number>; at?: number[] } | null = null
  private spatial: BoundsIndex | null = null
  private gestureSeen = 0
  /** Bindings by the shape they start at and end at; built on first use, then kept exact by `store.onRecord`. Lists are replaced, never edited, so a list handed out stays as it was. */
  private bindingIndex: { from: Map<string, BindingRecord[]>; to: Map<string, BindingRecord[]> } | null = null
  private subscribers = new Set<() => void>()
  private cleanups: (() => void)[] = []
  private activePointers = new Map<number, { point: VecLike; type: PointerType }>()
  private pinch: { dist: number; center: VecLike; camera: Camera; page: VecLike } | null = null
  private lastClick: { time: number; point: VecLike; count: number } | null = null
  private longPressTimer: unknown = null
  private tickHandle: unknown = null
  private lastTick = 0
  private cameraAnimation: unknown = null
  private handled = false
  private lastDuplicate: { sourceIds: string[]; newIds: string[]; offset: VecLike; positions: Map<string, VecLike> } | null = null
  private copiedStyles: Partial<SharedStyles> | null = null
  private selectedSet: { ids: string[]; set: Set<string> } | null = null
  private containerCache: { list: ShapeRecord[]; frames: ShapeRecord[] } | null = null
  private stateDeliveries: { prev: InstanceState; next: InstanceState; keys: (keyof InstanceState)[] }[] = []
  private deliveringState = false
  disposed = false

  constructor(opts: EditorOptions = {}) {
    this.clientId = opts.clientId ?? createId('client')
    this.isApple = opts.isApple ?? false
    this.scheduler = opts.scheduler ?? defaultScheduler
    this.assets = opts.assets ?? null
    this.measurer = new CachedMeasurer(opts.measurer ?? approximateMeasurer)
    this.snaps = new SnapManager(this)
    this.actions = new ActionRegistry(this)
    this.inputs = {
      originScreen: { x: 0, y: 0 },
      originPage: { x: 0, y: 0 },
      currentScreen: { x: 0, y: 0 },
      currentPage: { x: 0, y: 0 },
      previousScreen: { x: 0, y: 0 },
      previousPage: { x: 0, y: 0 },
      isPointing: false,
      isDragging: false,
      isPanning: false,
      isPinching: false,
      isSpaceDown: false,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      accelKey: false,
      pointerType: 'mouse',
      pointerId: -1,
      button: 0,
      pressure: 0.5,
      keys: new Set(),
      coalesced: [],
      lastPointer: null,
    }

    // Document skeleton.
    const docRecord: DocumentRecord = { id: DOCUMENT_ID, typeName: 'document', name: 'Untitled', gridSize: 20, meta: {} }
    const firstPage = blankPage(FIRST_PAGE_ID, 'Page 1', indexBetween(null, null))

    this._state = {
      currentPageId: firstPage.id,
      cameras: {},
      selections: {},
      selectedIds: [],
      focusedGroupId: null,
      hoveredId: null,
      editingId: null,
      erasingIds: [],
      brush: null,
      lasso: null,
      snapLines: [],
      dropTargetId: null,
      bindingTargetId: null,
      toolId: 'select',
      toolPath: 'select.idle',
      toolLocked: false,
      styles: defaultStyles(),
      opacity: 1,
      gridSnap: false,
      grid: 'none',
      objectSnap: true,
      brushMode: 'touch',
      readonly: opts.readonly ?? false,
      theme: 'light',
      direction: 'ltr',
      cursor: { type: 'default', rotation: 0 },
      viewport: { w: 1, h: 1 },
      isPenMode: false,
      isCoarsePointer: false,
      reduceMotion: false,
      laser: [],
      followingId: null,
      isFocusMode: false,
      announcement: '',
      wheelBehavior: 'pan',
      isEmpty: true,
      ...opts.initialState,
    }

    this.history = new History<AnyRecord>(
      (diff, state) => {
        this.store.applyDiff(diff, { source: 'user', rebase: true })
        this.sweepAfterHistory()
        if (state.pageId && this.store.has(state.pageId)) this.setCurrentPage(state.pageId)
        this.setSelectedIds(state.selectedIds.filter((id) => this.store.has(id)))
      },
      (): HistoryState => ({ selectedIds: this._state.selectedIds, pageId: this._state.currentPageId }),
      // The editor's clock, so merging nudges follows a custom scheduler (tests, replays) like everything else.
      { limit: typeof opts.historyLimit === 'number' && !Number.isNaN(opts.historyLimit) ? opts.historyLimit : 300, now: () => this.scheduler.now() },
    )
    this.history.onChange(() => this.emitter.emit('history', { canUndo: this.history.canUndo, canRedo: this.history.canRedo }))

    // Shapes and tools.
    const plugins = opts.plugins ?? []
    const shapes = [...(opts.shapes ?? []), ...plugins.flatMap((p) => p.shapes ?? [])]
    for (const S of shapes) this.utils.set(S.type, new S(this))

    this.root = new RootState(this)
    const tools = [...(opts.tools ?? []), ...plugins.flatMap((p) => p.tools ?? [])]
    this.root.children = {}
    for (const T of tools) this.root.children[T.id] = new T(this, this.root)

    this.registerSideEffects()
    this.store.onRecord = (prev, next) => {
      // Not for a move: the outline goes on to the new record then.
      const m = prev && (next as ShapeRecord | undefined)?.props !== (prev as ShapeRecord).props && this.measured.get(prev.id)
      if (m) {
        // Undo brings back the very same record: what is known about it waits with it, for as long as the history holds it.
        this.measuredLoose.set(m.shape, m)
        this.measured.delete(prev.id)
      }
      const from = prev as ShapeRecord | undefined
      const to = next as ShapeRecord | undefined
      if (from?.index !== to?.index || from?.parentId !== to?.parentId) {
        // The topmost one left: look again when asked.
        if (from && this.lastChild.get(from.parentId) === from.index) this.lastChild.delete(from.parentId)
        const last = to && this.lastChild.get(to.parentId)
        if (last !== undefined && (last === null || compareIndex(to!.index, last) > 0)) this.lastChild.set(to!.parentId, to!.index)
      }
      const { id, typeName } = (next ?? prev)!
      if (typeName === 'asset') this.changedAssets.add(id)
      this.trackBinding(prev, next)
    }
    this.store.onCommit = (change, again) => {
      if (change.source === 'user') this.history.record(change.diff, again)
    }
    this.store.listen((change) => this.onStoreChange(change))

    if (opts.snapshot) this.loadSnapshot(opts.snapshot)
    else this.store.load([docRecord, firstPage])

    if (!this.store.has(this._state.currentPageId)) this._state.currentPageId = this.getPages()[0]!.id

    for (const a of plugins.flatMap((p) => p.actions ?? [])) this.actions.register(a)

    const initialTool = this.root.children[this._state.toolId] ? this._state.toolId : 'select'
    if (this.root.children[initialTool]) {
      this.root.current = this.root.children[initialTool]
      this.root.isActive = true
      this.root.current.enter({}, '')
      this._onToolPathChange()
    }

    for (const p of plugins) {
      const c = p.setup?.(this)
      if (typeof c === 'function') this.cleanups.push(c)
    }
  }

  // ===========================================================================================
  // Events & subscriptions

  on<K extends keyof EditorEvents>(event: K, fn: (payload: EditorEvents[K]) => void): () => void {
    return this.emitter.on(event, fn)
  }

  emit<K extends keyof EditorEvents>(event: K, payload: EditorEvents[K]) {
    this.emitter.emit(event, payload)
  }

  /** Listen to a plugin-owned event (declare it on `CustomEvents` for a typed payload). Returns an unsubscribe function. */
  onCustom<K extends keyof CustomEvents & string>(name: K, fn: (payload: CustomEvents[K]) => void): () => void
  onCustom(name: string, fn: (payload: unknown) => void): () => void
  onCustom(name: string, fn: (payload: never) => void): () => void {
    return this.customEmitter.on(name, fn as (payload: unknown) => void)
  }

  /** Emit a plugin-owned event. Built-in event names are not accepted here: use `emit`. */
  emitCustom<K extends keyof CustomEvents & string>(name: K, payload: CustomEvents[K]): void
  emitCustom(name: string, payload?: unknown): void
  emitCustom(name: string, payload?: unknown): void {
    this.customEmitter.emit(name, payload)
  }

  /** Called after any document or instance-state change (sync). */
  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn)
    return () => this.subscribers.delete(fn)
  }

  private notify() {
    for (const fn of Array.from(this.subscribers)) fn()
  }

  use(plugin: CanvasFlowPlugin): () => void {
    // What each registration replaced, so the cleanup can hand it back (and leave alone what someone else registered since).
    const undo: (() => void)[] = []
    for (const S of plugin.shapes ?? []) {
      const before = this.utils.get(S.type)
      const mine = new S(this)
      this.utils.set(S.type, mine)
      this.replaced.set(mine, before)
      undo.push(() => {
        if (this.utils.get(S.type) !== mine) {
          // Left alone, but gone for good: whoever took its place must not hand it back when that one leaves in turn.
          this.retired.add(mine)
          return
        }
        const back = this.liveBefore(before)
        if (back) this.utils.set(S.type, back)
        else this.utils.delete(S.type)
      })
    }
    // Shapes of these types may already be in the document, drawn and measured by the placeholder util.
    if (plugin.shapes?.length) this.invalidateGeometry()
    for (const T of plugin.tools ?? []) {
      const before = this.root.children?.[T.id]
      this.registerTool(T)
      const mine = this.root.children?.[T.id]
      if (mine) this.replaced.set(mine, before)
      undo.push(() => {
        if (this.root.children?.[T.id] !== mine) {
          if (mine) this.retired.add(mine)
          return
        }
        // The tool in use is left first (unregisterTool / registerTool close its gesture and hand the seat over).
        const back = this.liveBefore(before)
        if (back) this.registerTool(back.constructor as StateNodeConstructor)
        else this.unregisterTool(T.id)
      })
    }
    const offs = (plugin.actions ?? []).map((a) => this.actions.register(a))
    let c: void | (() => void)
    try {
      c = plugin.setup?.(this)
    } catch (err) {
      // A plugin that fails to set up must not leave its actions, tools or shapes behind with no cleanup to remove them.
      offs.forEach((o) => o())
      this.unregisterPlugin(plugin, undo)
      throw err
    }
    let done = false
    const cleanup = () => {
      if (done) return
      done = true
      // Mounting and unmounting a plugin over and over (a framework effect, hot reload) must not pile up dead cleanups.
      const at = this.cleanups.indexOf(cleanup)
      if (at >= 0) this.cleanups.splice(at, 1)
      offs.forEach((o) => o())
      // The plugin's own cleanup runs first, while its tools and shapes are still there; then they go.
      try {
        if (typeof c === 'function') c()
      } finally {
        this.unregisterPlugin(plugin, undo)
      }
    }
    this.cleanups.push(cleanup)
    return cleanup
  }

  /** What a plugin's registration replaced (a util or a tool), skipping registrations of plugins that were removed in the meantime. */
  private replaced = new WeakMap<object, object | undefined>()
  private retired = new WeakSet<object>()
  private liveBefore<T extends object>(before: T | undefined): T | undefined {
    let back: object | undefined = before
    while (back && this.retired.has(back)) back = this.replaced.get(back)
    return back as T | undefined
  }

  /** Undo the registrations of a plugin, last first. A failing one must not keep the rest from running. */
  private unregisterPlugin(plugin: CanvasFlowPlugin, undo: (() => void)[]) {
    for (const u of undo.splice(0).reverse()) {
      try {
        u()
      } catch (err) {
        console.error('[canvasflow] plugin unregister threw', err)
      }
    }
    // Shapes of a removed type stay in the document and draw as the placeholder again: what was cached for them goes.
    if (plugin.shapes?.length) this.invalidateGeometry()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    // Disposed in the middle of a gesture (a drag, a draw, a text edit): finish it so no undo step is left half open.
    // A text edit is committed as typed; a pointer gesture is cancelled, which rolls it back like Escape does.
    try {
      if (this._state.editingId) this.stopEditing()
      if (this.history.isOpen) this.cancel()
    } catch (err) {
      console.error('[canvasflow] ending the open gesture threw', err)
    } finally {
      // Whatever a tool left open (or a throw above left open) is rolled back.
      this.history.bail()
    }
    this.cancelCameraAnimation()
    // Unlike stopTicking(), this also stops the loop that fades the laser.
    if (this.tickHandle) this.scheduler.caf(this.tickHandle)
    this.tickHandle = null
    if (this.longPressTimer) this.scheduler.clearTimeout(this.longPressTimer)
    for (const c of this.cleanups.splice(0)) {
      try {
        c()
      } catch (err) {
        // One plugin failing to clean up must not leave the others (or the editor) half disposed.
        console.error('[canvasflow] plugin cleanup threw', err)
      }
    }
    this.emitter.emit('dispose', undefined)
    this.emitter.clear()
    this.customEmitter.clear()
    this.subscribers.clear()
  }

  // ===========================================================================================
  // Instance state

  get state(): InstanceState {
    return this._state
  }

  updateState(partial: Partial<InstanceState>) {
    const prev = this._state
    // Switching the page this way (a restored session) must not leave `isEmpty` describing the page that was shown before.
    if (partial.currentPageId !== undefined && partial.currentPageId !== prev.currentPageId && !('isEmpty' in partial)) partial = { ...partial, isEmpty: !this.pageHasShapes(partial.currentPageId) }
    const keys: (keyof InstanceState)[] = []
    for (const k in partial) {
      const key = k as keyof InstanceState
      if (prev[key] !== partial[key]) keys.push(key)
    }
    if (!keys.length) return
    const next = { ...prev, ...partial }
    this._state = next
    // Text without a direction of its own is laid out in this one.
    if (next.direction !== prev.direction) {
      this.measured.clear()
      this.measuredLoose = new WeakMap()
      this.spatial = null
    }
    this.stateDeliveries.push({ prev, next, keys })
    // A listener that changes state while one is being told must not have its change delivered inside the outer
    // delivery: the outer listeners still to run would hear the newer event first and see a stale prev/next. The
    // change lands at once (`editor.state` is current); its events wait their turn, in order, none dropped or repeated.
    if (this.deliveringState) return
    this.deliveringState = true
    // A subscriber that throws must neither wedge delivery nor swallow the events queued behind it: the rest are delivered, then
    // the first error goes to the caller of the update that started the delivery, as it always did.
    let failed = false
    let failure: unknown
    for (let i = 0; i < this.stateDeliveries.length; i++) {
      try {
        this.deliverState(this.stateDeliveries[i]!)
      } catch (err) {
        if (!failed) failure = err
        failed = true
      }
    }
    this.stateDeliveries.length = 0
    this.deliveringState = false
    if (failed) throw failure
  }

  private deliverState({ prev, next, keys }: { prev: InstanceState; next: InstanceState; keys: (keyof InstanceState)[] }) {
    if (keys.includes('hoveredId')) this.emitHover(prev.hoveredId, next.hoveredId)
    this.emitter.emit('state', { prev, next, keys })
    if (keys.includes('cameras') || keys.includes('currentPageId')) {
      this.emitter.emit('camera', ownEntry(next.cameras, next.currentPageId) ?? DEFAULT_CAMERA)
    }
    this.notify()
    // However the selection or the page changed (a click, a delete, an undo, a peer removing the page), listeners hear of it once.
    const a = prev.selectedIds
    const b = next.selectedIds
    if (keys.includes('selectedIds') && (a.length !== b.length || a.some((id, i) => id !== b[i]))) this.emitter.emit('select', { ids: b })
    if (keys.includes('currentPageId')) this.emitter.emit('page', { id: next.currentPageId })
  }

  private emitHover(prev: string | null, next: string | null) {
    const info = this.inputs.lastPointer
    if (!info) return
    const prevShape = prev ? this.getShape(prev) : undefined
    const nextShape = next ? this.getShape(next) : undefined
    if (prevShape) this.emitter.emit('shape:pointerleave', { shape: prevShape, point: this.inputs.currentPage, info })
    if (nextShape) this.emitter.emit('shape:pointerenter', { shape: nextShape, point: this.inputs.currentPage, info })
  }

  announce(message: string) {
    // The same words again ("Undo move" twice) must still be spoken: a live region only reads text that changed, so every other
    // repeat carries a zero-width space, which screen readers do not read.
    const was = this._state.announcement
    this.updateState({ announcement: was === message ? `${message}\u200b` : message })
  }

  get isReadonly() {
    return this._state.readonly
  }

  /**
   * Turn read-only mode on or off. Read-only closes text editing and leaves only the select, hand and laser tools. Calling it
   * (either way) also ends the automatic read-only of a board from a newer version, so `setReadonly(false)` opts in to editing it.
   */
  setReadonly(readonly: boolean) {
    this.newerLock = null
    if (readonly) {
      this.stopEditing()
      // A drag or resize already under way would otherwise keep changing shapes in a document that is now view-only.
      if (this.history.isOpen) this.cancel()
      if (!['select', 'hand', 'laser'].includes(this._state.toolId)) this.setTool('select')
    }
    this.updateState({ readonly })
  }

  setTheme(theme: 'light' | 'dark') {
    this.updateState({ theme })
  }

  /** Set the base direction of the document (see `InstanceState.direction`). */
  setDirection(direction: 'ltr' | 'rtl') {
    if (direction === this._state.direction) return
    this.updateState({ direction })
    // Label geometry of `auto` text depends on the document direction.
    this.invalidateGeometry()
  }

  /**
   * The direction a piece of text flows in: the shape's own `dir` when it is `ltr` or `rtl`, otherwise the
   * first strong character of the text, otherwise the document's direction.
   */
  resolveDirection(dir: 'auto' | 'ltr' | 'rtl' | undefined, text: string): 'ltr' | 'rtl' {
    if (dir === 'ltr' || dir === 'rtl') return dir
    return strongDirection(text) ?? this._state.direction
  }

  // ===========================================================================================
  // Store plumbing

  private onStoreChange(change: StoreChange) {
    if (!this.patchTreeCaches(change.diff, change.version)) {
      this.childCache = null
      this.renderingCache = null
    }
    this.patchSpatial(change.version)
    this.dropGeometryOfAssets()

    const removed = change.diff.removed
    // Diffs are plain objects: an id such as `constructor` must not count as removed because Object.prototype has that key.
    const gone = (id: string) => !!ownEntry(removed, id)
    let hasRemovals = false
    for (const _ in removed) {
      hasRemovals = true
      break
    }
    if (hasRemovals) {
      // Two peers can each delete one of the last two pages, and an undo can remove the page that was left: the document always
      // keeps one. The record has a fixed id so peers that repair at once write the same page instead of one each.
      if (!this.store.ofType('page').size) {
        this.history.ignore(() => this.store.put([blankPage('page:restored', 'Page 1', indexBetween(null, null))]))
      }
      const s = this._state
      const patch: Partial<InstanceState> = {}
      if (s.selectedIds.some((id) => gone(id))) patch.selectedIds = s.selectedIds.filter((id) => !gone(id))
      if (s.hoveredId && gone(s.hoveredId)) patch.hoveredId = null
      if (s.dropTargetId && gone(s.dropTargetId)) patch.dropTargetId = null
      if (s.bindingTargetId && gone(s.bindingTargetId)) patch.bindingTargetId = null
      if (s.erasingIds.some((id) => gone(id))) patch.erasingIds = s.erasingIds.filter((id) => !gone(id))
      if (s.focusedGroupId && !this.getCurrentPageShapes().some((x) => x.groupIds.includes(s.focusedGroupId!))) patch.focusedGroupId = null
      if (patch.selectedIds) patch.selections = { ...s.selections, [s.currentPageId]: patch.selectedIds }
      if (gone(s.currentPageId)) {
        const first = this.getPages()[0]
        if (first) {
          // Same as switching pages: the new page brings back the selection it had.
          patch.currentPageId = first.id
          patch.selectedIds = (ownEntry(s.selections, first.id) ?? []).filter((x) => !gone(x) && this.getShape(x)?.pageId === first.id)
          patch.selections = { ...s.selections, [first.id]: patch.selectedIds }
          patch.hoveredId = null
          patch.focusedGroupId = null
          patch.erasingIds = []
        }
      }
      if (Object.keys(patch).length) this.updateState(patch)
      // The shape being edited is gone (e.g. a collaborator deleted it): close the edit and its undo step.
      if (this._state.editingId && gone(this._state.editingId)) this.stopEditing()
    }
    // The group being entered lost its last members here (ungroup, an undo, a peer's change).
    if (this._state.focusedGroupId && !hasRemovals) {
      let touched = false
      for (const id in change.diff.added) if (change.diff.added[id]!.typeName === 'shape') touched = true
      for (const id in change.diff.updated) {
        const [from, to] = change.diff.updated[id]! as [ShapeRecord, ShapeRecord]
        if (to.typeName === 'shape' && (from.groupIds !== to.groupIds || from.pageId !== to.pageId)) touched = true
      }
      const g = this._state.focusedGroupId
      if (touched && !this.getCurrentPageShapes().some((x) => x.groupIds.includes(g))) this.updateState({ focusedGroupId: null })
    }
    // A shape moved to another page (reparent, a peer) is no longer on this one: it cannot stay selected, hovered or edited here.
    const here = this._state
    if (here.selectedIds.length || here.hoveredId || here.editingId) {
      const away = new Set<string>()
      for (const id in change.diff.updated) {
        const [from, to] = change.diff.updated[id]! as [ShapeRecord, ShapeRecord]
        if (to.typeName === 'shape' && from.pageId !== to.pageId && to.pageId !== here.currentPageId) away.add(id)
      }
      if (away.size) {
        const patch: Partial<InstanceState> = {}
        if (here.selectedIds.some((id) => away.has(id))) {
          patch.selectedIds = here.selectedIds.filter((id) => !away.has(id))
          patch.selections = { ...here.selections, [here.currentPageId]: patch.selectedIds }
        }
        if (here.hoveredId && away.has(here.hoveredId)) patch.hoveredId = null
        if (Object.keys(patch).length) this.updateState(patch)
        if (here.editingId && away.has(here.editingId)) this.stopEditing()
      }
    }
    const isEmpty = !this.pageHasShapes(this._state.currentPageId)
    if (isEmpty !== this._state.isEmpty) this.updateState({ isEmpty })
    this.emitter.emit('change', change)
    this.notify()
  }

  /**
   * A shape can take its outline from an asset it names (a spec shape is hit where its spec paints). The geometry caches key on the
   * shape record alone, so an asset that arrives or changes after the shape (a peer's two writes in the other order, a late upload)
   * would leave the shape with the outline it had without it. Forget the outline of every shape that names a changed asset.
   */
  private dropGeometryOfAssets() {
    const ids = this.changedAssets
    if (!ids.size) return
    this.changedAssets = new Set()
    let dropped = false
    for (const shape of this.store.ofType<ShapeRecord>('shape').values()) {
      const props = shape.props as Record<string, unknown> | null
      if (!props || typeof props !== 'object') continue
      for (const k in props) {
        const v = props[k]
        if (typeof v !== 'string' || !ids.has(v)) continue
        this.measured.delete(shape.id)
        this.measuredLoose.delete(shape)
        dropped = true
        break
      }
    }
    if (dropped) {
      this.spatial = null
      this.selectionGeoCache = null
    }
  }

  /**
   * Moves, resizes and restyles keep paint order, so the sorted tree caches are patched (copy on write)
   * instead of re-sorting every shape on each frame of a drag. Returns false when a rebuild is needed.
   */
  private patchTreeCaches(diff: RecordsDiff<AnyRecord>, v: number): boolean {
    const cc = this.childCache
    if (!cc || cc.version !== v - 1) return false
    // Per parent: who leaves its child list, who joins it, and who stays where it is but is a new record.
    const leaving = new Map<string, Set<string>>()
    const joining = new Map<string, ShapeRecord[]>()
    const replacing = new Map<string, ShapeRecord[]>()
    const moved: ShapeRecord[] = []
    let structural = false
    let pageChanged = false
    const leave = (parentId: string, id: string) => (leaving.get(parentId) ?? leaving.set(parentId, new Set()).get(parentId)!).add(id)
    const join = (s: ShapeRecord) => (joining.get(s.parentId) ?? joining.set(s.parentId, []).get(s.parentId)!).push(s)
    for (const id in diff.removed) {
      const r = diff.removed[id]!
      if (r.typeName !== 'shape') continue
      leave((r as ShapeRecord).parentId, id)
      structural = true
    }
    for (const id in diff.added) {
      const r = diff.added[id]!
      if (r.typeName !== 'shape') continue
      join(r as ShapeRecord)
      structural = true
    }
    for (const id in diff.updated) {
      const [from, to] = diff.updated[id]! as [ShapeRecord, ShapeRecord]
      if (to.typeName !== 'shape') continue
      if (from.pageId !== to.pageId) pageChanged = true
      if (from.parentId !== to.parentId || from.index !== to.index) {
        leave(from.parentId, id)
        join(to)
        structural = true
      } else {
        ;(replacing.get(to.parentId) ?? replacing.set(to.parentId, []).get(to.parentId)!).push(to)
        moved.push(to)
      }
    }
    // Only the child lists of the parents this change touched are copied; the others are shared with the old cache.
    const map = new Map(cc.map)
    for (const parentId of new Set([...leaving.keys(), ...joining.keys()])) {
      const list = cc.map.get(parentId) ?? []
      const out: ShapeRecord[] = []
      const gone = leaving.get(parentId)
      const swap = replacing.get(parentId)
      const swaps = swap && new Map(swap.map((x) => [x.id, x]))
      const add = joining.get(parentId)?.sort(byPaintOrder) ?? []
      let left = 0
      let a = 0
      for (const old of list) {
        if (gone?.has(old.id)) {
          left++
          continue
        }
        const cur = swaps?.get(old.id) ?? old
        while (a < add.length && byPaintOrder(add[a]!, cur) < 0) out.push(add[a++]!)
        out.push(cur)
      }
      while (a < add.length) out.push(add[a++]!)
      // A shape the cache did not hold where the diff says it was: the cache is out of step, rebuild it.
      if (left !== (gone?.size ?? 0)) return false
      if (out.length) map.set(parentId, out)
      else map.delete(parentId)
      replacing.delete(parentId)
    }
    // Many changed at once: walk the list and look each shape up in the diff. Null when `count` were expected and not all were found.
    const swapped = (list: ShapeRecord[], count: number) => {
      const out = list.map((s) => {
        const u = diff.updated[s.id]
        // Not `!u`: an id such as `constructor` finds something in every object, but never a list.
        if (!Array.isArray(u)) return s
        count--
        return u[1] as ShapeRecord
      })
      return count ? null : out
    }
    // Parents that only had shapes restyled or moved keep paint order: find each shape by its place in the sorted list.
    const copied = new Set<string>()
    for (const [parentId, shapes] of replacing) {
      let list = map.get(parentId)
      if (!list) return false
      if (shapes.length * 8 > list.length) {
        const out = swapped(list, shapes.length)
        if (!out) return false
        map.set(parentId, out)
        continue
      }
      for (const s of shapes) {
        const i = findSorted(list, s)
        if (i < 0) return false
        if (!copied.has(parentId)) {
          map.set(parentId, (list = list.slice()))
          copied.add(parentId)
        }
        list[i] = s
      }
    }
    const rc = this.renderingCache
    if (rc && rc.version === v - 1 && !structural && !pageChanged) {
      const here = moved.filter((s) => s.pageId === rc.pageId)
      let { pos } = rc
      let list: ShapeRecord[] | null
      let at: number[] | undefined
      if (here.length * 8 > rc.list.length) list = swapped(rc.list, here.length)
      else {
        // For a few shapes, looking through the list costs less than a table of every place in it.
        if (here.length > 4) pos ??= new Map(rc.list.map((s, i) => [s.id, i]))
        list = rc.list.slice()
        at = here.map((s) => pos?.get(s.id) ?? rc.list.indexOf(diff.updated[s.id]![0] as ShapeRecord))
        if (at.includes(-1)) list = null
        else at.forEach((i, j) => (list![i] = here[j]!))
      }
      this.renderingCache = list && { version: v, pageId: rc.pageId, list, pos, at }
    } else this.renderingCache = null
    this.childCache = { version: v, map }
    return true
  }

  /** After a small change that kept every shape's place, tell the spatial index which places to read again: it need not compare the whole page. */
  private patchSpatial(v: number) {
    const rc = this.renderingCache
    if (rc?.at && rc.at.length <= 500 && rc.version === v && this.spatial?.key === rc.pageId + (v - 1)) this.boundsIndex(rc.list, rc.at)
  }

  /** The bounds of the shapes on the current page, brought up to date (also inside a transaction: the list is live then). */
  private boundsIndex(list = this.getCurrentPageRenderingShapes(), at?: number[]): BoundsIndex {
    const index = (this.spatial ??= new BoundsIndex())
    const rc = this.renderingCache
    index.sync(list, (s) => this.getShapeVisualPageBounds(s)!, at)
    index.key = rc?.list === list ? rc.pageId + rc.version : ''
    return index
  }

  /** Shapes whose visual bounds may touch a page box, in paint order (bottom → top). */
  getShapesNear(box: BoxLike): ShapeRecord[] {
    // A little room, so a caller that goes by other bounds of the shape never misses one to rounding.
    return this.boundsIndex().query(Box.expand(box, 1))
  }

  /** @internal What a renderer mounts for a page box: every shape that is not hidden and whose visual bounds touch it, in paint order. */
  getDrawnShapes(box: BoxLike): ShapeRecord[] {
    return this.boundsIndex()
      .query(box)
      .filter((s) => !this.isShapeHidden(s))
  }

  /** Cheap emptiness test: stops at the first shape instead of building the page tree. */
  private pageHasShapes(pageId: string): boolean {
    for (const s of this.store.ofType<ShapeRecord>('shape').values()) if (s.pageId === pageId && (s.parentId === pageId || this.store.has(s.parentId))) return true
    return false
  }

  private registerSideEffects() {
    this.store.registerSideEffects('shape', {
      beforeCreate: (s) => {
        const shape = this.withFiniteProps(withFiniteBase(s as ShapeRecord))
        const util = this.utils.get(shape.type)
        return (util?.onBeforeCreate?.(shape) ?? shape) as AnyRecord
      },
      // Whatever wrote the record (a gesture, a transform that overflowed, a plugin), x, y, rotation, opacity and the numbers in props stay usable.
      beforeChange: (prev, next) => this.withFiniteProps(withFiniteBase(next as ShapeRecord, prev as ShapeRecord), prev as ShapeRecord),
      afterChange: (prev, next) => {
        const p = prev as ShapeRecord
        const n = next as ShapeRecord
        if (n.type === 'arrow') {
          // Any change (including one end moving) can move the other, bound end.
          if (p.x !== n.x || p.y !== n.y || p.rotation !== n.rotation || p.props !== n.props) this.updateArrowFromBindings(n.id)
          return
        }
        if (p.x !== n.x || p.y !== n.y || p.rotation !== n.rotation || p.props !== n.props) {
          const bindings = this.getBindingsToShape(n.id)
          if (bindings.length && p.props !== n.props) this.mirrorBindingAnchors(p, n, bindings)
          for (const b of bindings) this.updateArrowFromBindings(b.fromId)
        }
      },
      afterDelete: (s) => {
        const shape = s as ShapeRecord
        const bindings = [...this.getBindingsFromShape(shape.id), ...this.getBindingsToShape(shape.id)]
        if (bindings.length) this.store.remove(bindings.map((b) => b.id))
      },
    })
    this.store.registerSideEffects('binding', {
      afterCreate: (b) => this.updateArrowFromBindings((b as BindingRecord).fromId),
      afterChange: (_p, b) => this.updateArrowFromBindings((b as BindingRecord).fromId),
    })
    this.store.registerSideEffects('page', {
      afterDelete: (p) => {
        const ids = Array.from(this.store.ofType<ShapeRecord>('shape').values())
          .filter((s) => s.pageId === p.id)
          .map((s) => s.id)
        if (ids.length) this.store.remove(ids)
      },
    })
  }

  /**
   * Undo and redo write records without side effects, on top of whatever peers did since: undoing the creation of a page or frame
   * can leave a peer's shapes inside it, and redoing an edit can restore a binding whose shape a peer deleted. Remove what no longer
   * hangs off an existing page (shapes with no reachable parent, bindings with a missing or foreign end) and groups left with one member.
   */
  private sweepAfterHistory() {
    const shapes = this.store.ofType<ShapeRecord>('shape')
    if (shapes.size) {
      const kids = new Map<string, ShapeRecord[]>()
      for (const s of shapes.values()) {
        let l = kids.get(s.parentId)
        if (!l) kids.set(s.parentId, (l = []))
        l.push(s)
      }
      // Walk down from every page: a shape counts only when it sits on the page it hangs from. Loops and loose shapes are never reached.
      const reached = new Set<string>()
      for (const pageId of this.store.ofType('page').keys()) {
        const stack = [pageId]
        while (stack.length) {
          for (const c of kids.get(stack.pop()!) ?? []) {
            if (c.pageId !== pageId || reached.has(c.id)) continue
            reached.add(c.id)
            stack.push(c.id)
          }
        }
      }
      if (reached.size !== shapes.size) this.store.remove(Array.from(shapes.keys()).filter((id) => !reached.has(id)))
    }
    const dead: string[] = []
    for (const b of this.store.ofType<BindingRecord>('binding').values()) {
      const from = this.getShape(b.fromId)
      const to = this.getShape(b.toId)
      if (!from || !to || from.pageId !== to.pageId) dead.push(b.id)
    }
    if (dead.length) this.store.remove(dead)
    this.cleanupGroups()
  }

  /**
   * The shape with every prop that holds a non-finite number (an overflow, a NaN from a divide) put back to what it was before the
   * change, or to the type's default for a new shape. The same record comes back when all props are fine.
   */
  private withFiniteProps(shape: ShapeRecord, prev?: ShapeRecord): ShapeRecord {
    const props = shape.props as Record<string, unknown> | null | undefined
    if (!props || typeof props !== 'object' || props === prev?.props) return shape
    let fixed: Record<string, unknown> | null = null
    for (const k in props) {
      if (!hasBadNumber(props[k])) continue
      if (!fixed) fixed = { ...props }
      const before = (prev?.props as Record<string, unknown> | undefined)?.[k]
      const fallback = before !== undefined && !hasBadNumber(before) ? before : (this.utils.get(shape.type)?.getDefaultProps() as Record<string, unknown> | undefined)?.[k]
      if (fallback === undefined) delete fixed[k]
      else fixed[k] = fallback
    }
    return fixed ? { ...shape, props: fixed } : shape
  }

  /**
   * A shape that was mirrored (flip action, or a resize handle dragged across the opposite edge) carries its content with it,
   * so an arrow end attached to a point of that content stays on the same point: the stored anchor is mirrored too.
   */
  private mirrorBindingAnchors(prev: ShapeRecord, next: ShapeRecord, bindings: BindingRecord[]) {
    const util = this.getShapeUtil(next)
    const a = util.getFlip(prev)
    const b = util.getFlip(next)
    const fx = a.x !== b.x
    const fy = a.y !== b.y
    if (!fx && !fy) return
    const mirrored: BindingRecord[] = []
    for (const binding of bindings) {
      const ab = binding as ArrowBinding
      if (ab.type !== 'arrow' || !ab.props.isPrecise) continue
      const anchor = ab.props.anchor
      // A binding from outside may lack its anchor: there is nothing to mirror.
      if (!anchor || typeof anchor.x !== 'number' || typeof anchor.y !== 'number') continue
      mirrored.push({ ...ab, props: { ...ab.props, anchor: { x: fx ? 1 - anchor.x : anchor.x, y: fy ? 1 - anchor.y : anchor.y } } } as BindingRecord)
    }
    if (mirrored.length) this.store.put(mirrored)
  }

  private updateArrowFromBindings(arrowId: string) {
    const arrow = this.getShape(arrowId) as ArrowShape | undefined
    if (!arrow || arrow.type !== 'arrow') return
    // Following a binding normally settles after one write. At coordinates near the limit of float precision each write moves the
    // end by a rounding error, which would trigger the next write without end: stop after a few.
    if (this.arrowUpdateDepth >= 8) return
    this.arrowUpdateDepth++
    try {
      const next = computeArrowUpdate(this, arrow)
      if (next) this.store.put([next])
    } catch {
      // An arrow or binding from a file or a peer with props of the wrong kind cannot follow its target. That must not fail the
      // change that moved the target (this runs inside its write): the arrow keeps the ends it has until someone fixes it.
    } finally {
      this.arrowUpdateDepth--
    }
  }
  private arrowUpdateDepth = 0

  /** Group changes into one undo step. */
  batch<T>(fn: () => T, opts: { history?: 'record' | 'ignore'; label?: string; mergeKey?: string } = {}): T {
    if (opts.history === 'ignore') return this.history.ignore(() => this.store.transact(fn))
    this.history.begin(opts.label ?? 'change', opts.mergeKey)
    try {
      return this.store.transact(fn)
    } finally {
      this.history.end()
    }
  }

  /** Records from a peer made safe to store: a shape with fields of the wrong kind would throw in every renderer and hit test. */
  cleanRemoteRecords(records: AnyRecord[]): AnyRecord[] {
    const out: AnyRecord[] = []
    for (const r of records) {
      // A record with no id or kind is not one (it would sit in the store under nothing); the other kinds get the fields the app reads.
      const clean = r && r.typeName === 'shape' ? (typeof r.id === 'string' && r.id ? this.cleanShape(r as ShapeRecord) : null) : sanitizeRemoteRecord(r)
      if (clean) out.push(clean)
    }
    return out
  }

  /** The shape with props its util can walk (see `ShapeUtil.sanitizeProps`); a type without a util is kept as it is. */
  private withSafeProps(s: ShapeRecord): ShapeRecord {
    const util = this.utils.get(s.type)
    const props = util ? util.sanitizeProps(s.props) : s.props
    return props === s.props ? s : { ...s, props }
  }

  /** A shape from outside: base fields of the right kind (see `sanitizeShapeRecord`), positions and numbers in props that cannot overflow. */
  private cleanShape(s: ShapeRecord): ShapeRecord {
    return this.withFiniteProps(withFiniteBase(this.withSafeProps(sanitizeShapeRecord(s))))
  }

  /** Apply changes that came from a collaborator (never recorded, no side effects). */
  mergeRemoteChanges(fn: () => void) {
    this.history.ignore(() => this.store.withoutSideEffects(() => this.store.transact(fn, 'remote')))
  }

  undo() {
    if (this.isReadonly) return
    this.stopEditing()
    // Undo during a drag cancels the drag (reverting it) instead of splitting it across steps.
    if (this.history.isOpen && this.inputs.isPointing) return this.cancel()
    const e = this.history.undo()
    if (e) this.announce(`Undo ${e.label}`)
  }

  redo() {
    if (this.isReadonly) return
    this.stopEditing()
    if (this.history.isOpen && this.inputs.isPointing) return
    const e = this.history.redo()
    if (e) this.announce(`Redo ${e.label}`)
  }

  get canUndo() {
    return this.history.canUndo
  }
  get canRedo() {
    return this.history.canRedo
  }

  // ===========================================================================================
  // Shape utils

  getShapeUtil<S extends ShapeRecord>(shapeOrType: S | string): ShapeUtil<S> {
    const type = typeof shapeOrType === 'string' ? shapeOrType : shapeOrType.type
    const util = this.utils.get(type)
    if (util) return util as ShapeUtil<S>
    // A shape from a plugin this client doesn't have: keep it and draw a placeholder.
    if (typeof shapeOrType !== 'string') return (this.unknownUtil ??= new UnknownShapeUtil(this)) as unknown as ShapeUtil<S>
    throw new Error(`[canvasflow] No shape util registered for "${type}"`)
  }

  private unknownUtil: UnknownShapeUtil | null = null

  /** Register a shape util at runtime (plugins). Existing shapes of that type re-render. */
  registerShapeUtil(Util: ShapeUtilConstructor<any>) {
    this.utils.set(Util.type, new Util(this))
    this.invalidateGeometry()
  }

  /** Register a tool at runtime. */
  registerTool(Tool: StateNodeConstructor) {
    const old = this.root.children![Tool.id]
    const next = new Tool(this, this.root)
    // Replacing the tool in use: close the old one (its gesture and undo step) and hand the seat to the new one.
    const wasActive = !!old?.isActive
    if (wasActive) old!.exit({}, Tool.id)
    this.root.children![Tool.id] = next
    if (old && this.root.current === old) {
      this.root.current = next
      if (wasActive) next.enter({}, Tool.id)
      this._onToolPathChange()
    }
    this.emitter.emit('tool', { id: this._state.toolId, path: this.root.activePath })
  }

  unregisterTool(id: string) {
    if (this._state.toolId === id) this.setTool('select')
    delete this.root.children![id]
  }

  hasShapeUtil(type: string) {
    return this.utils.has(type)
  }

  getShapeTypes(): string[] {
    return [...this.utils.keys()]
  }

  // ===========================================================================================
  // Text

  setTextMeasurer(m: TextMeasurer) {
    this.measurer = new CachedMeasurer(m)
    this.invalidateGeometry()
  }

  /** Fonts loaded / measurer changed: recompute geometry and re-render. */
  invalidateGeometry() {
    this.measurer.clear()
    this.measured.clear()
    this.measuredLoose = new WeakMap()
    this.selectionGeoCache = null
    this.spatial = null
    this.renderCache = new WeakMap()
    this.notify()
    this.emitter.emit('change', { diff: { added: {}, updated: {}, removed: {} }, source: 'system', version: this.store.version })
  }

  measureText(text: string, style: TextStyle, maxWidth?: number): TextLayout {
    return layoutText(text, style, this.measurer, maxWidth)
  }

  // ===========================================================================================
  // Document, pages, assets

  getDocument(): DocumentRecord {
    // A peer can remove the record: the settings every caller reads (grid, name) must still be there.
    return (this.store.get(DOCUMENT_ID) as DocumentRecord | undefined) ?? DEFAULT_DOCUMENT
  }

  updateDocument(partial: Partial<Omit<DocumentRecord, 'id' | 'typeName'>>) {
    if (this.isReadonly) return
    this.batch(() => this.store.put([{ ...this.getDocument(), ...partial }]), { label: 'document' })
  }

  getPages(): PageRecord[] {
    return Array.from(this.store.ofType<PageRecord>('page').values()).sort((a, b) => compareIndex(a.index, b.index) || (a.id < b.id ? -1 : 1))
  }

  getCurrentPage(): PageRecord {
    return (this.store.get(this._state.currentPageId) as PageRecord) ?? this.getPages()[0]!
  }

  get currentPageId() {
    return this._state.currentPageId
  }

  setCurrentPage(id: string) {
    if (this.store.get(id)?.typeName !== 'page' || id === this._state.currentPageId) return
    this.stopEditing()
    const s = this._state
    this.updateState({
      currentPageId: id,
      selections: { ...s.selections, [s.currentPageId]: s.selectedIds },
      // Shapes may have been deleted while that page was in the background.
      selectedIds: (ownEntry(s.selections, id) ?? []).filter((x) => this.getShape(x)?.pageId === id),
      hoveredId: null,
      focusedGroupId: null,
      erasingIds: [],
      isEmpty: !this.pageHasShapes(id),
    })
    this.announce(`Page ${this.getCurrentPage().name}`)
  }

  createPage(name?: string, opts: { switchTo?: boolean } = {}): string {
    if (this.isReadonly) return ''
    const pages = this.getPages()
    const id = createId('page')
    this.batch(
      () =>
        this.store.put([
          blankPage(id, name?.trim() || `Page ${pages.length + 1}`, indexBetween(pages[pages.length - 1]?.index ?? null, null)),
        ]),
      { label: 'create page' },
    )
    if (opts.switchTo !== false) this.setCurrentPage(id)
    return id
  }

  /** The page record for an id, or undefined for anything else (a shape, the document): a page operation must never rewrite those. */
  private getPage(id: string): PageRecord | undefined {
    return this.store.ofType<PageRecord>('page').get(id)
  }

  renamePage(id: string, name: string) {
    const page = this.getPage(id)
    if (!page || this.isReadonly) return
    this.batch(() => this.store.put([{ ...page, name: name.trim() || page.name }]), { label: 'rename page' })
  }

  deletePage(id: string) {
    const pages = this.getPages()
    if (pages.length <= 1 || this.isReadonly) return
    const idx = pages.findIndex((p) => p.id === id)
    // Only pages: any other id (a shape, the document) would be removed from the store just the same.
    if (idx < 0) return
    if (id === this._state.currentPageId) this.setCurrentPage((pages[idx + 1] ?? pages[idx - 1])!.id)
    this.batch(() => this.store.remove([id]), { label: 'delete page' })
  }

  duplicatePage(id: string): string | undefined {
    const page = this.getPage(id)
    if (!page || this.isReadonly) return
    const pages = this.getPages()
    const idx = pages.findIndex((p) => p.id === id)
    const newId = createId('page')
    this.batch(
      () => {
        this.store.put([{ ...page, id: newId, name: `${page.name} copy`, index: indexBetween(page.index, pages[idx + 1]?.index ?? null) }])
        const ids = this.getPageShapes(id).map((s) => s.id)
        if (ids.length) {
          const content = this.getContent(ids, id)
          if (content) this.putContent(content, { pageId: newId, preservePosition: true, select: false })
        }
      },
      { label: 'duplicate page' },
    )
    this.setCurrentPage(newId)
    return newId
  }

  movePage(id: string, toIndex: number) {
    const pages = this.getPages().filter((p) => p.id !== id)
    const page = this.getPage(id)
    if (!page || this.isReadonly) return
    if (Number.isNaN(toIndex)) return
    const i = clamp(Math.trunc(toIndex), 0, pages.length)
    this.batch(() => this.store.put([{ ...page, index: indexBetween(pages[i - 1]?.index ?? null, pages[i]?.index ?? null) }]), { label: 'move page' })
  }

  getAsset(id: string): AssetRecord | undefined {
    return id ? (this.store.get(id) as AssetRecord | undefined) : undefined
  }

  createAsset(asset: Omit<AssetRecord, 'id' | 'typeName' | 'meta'> & { id?: string; meta?: AssetRecord['meta'] }): string {
    // Like every other write: a view-only editor does not take an asset (it would be an orphan the shape that uses it was refused).
    if (this.isReadonly) return ''
    const id = asset.id ?? createId('asset')
    if (!this.store.has(id)) this.batch(() => this.store.put([{ meta: {}, ...asset, id, typeName: 'asset' } as AssetRecord]), { label: 'add asset' })
    return id
  }

  // ===========================================================================================
  // Shapes: reading

  getShape<S extends ShapeRecord = ShapeRecord>(id: string | null | undefined): S | undefined {
    if (!id) return undefined
    const r = this.store.get(id)
    return isShape(r) ? (r as S) : undefined
  }

  getPageShapes(pageId = this._state.currentPageId): ShapeRecord[] {
    const out: ShapeRecord[] = []
    for (const s of this.store.ofType<ShapeRecord>('shape').values()) if (s.pageId === pageId) out.push(s)
    return out
  }

  getCurrentPageShapes(): ShapeRecord[] {
    return this.getCurrentPageRenderingShapes()
  }

  /** Children of a page or frame, sorted bottom → top. */
  getSortedChildren(parentId: string): ShapeRecord[] {
    return this.childIndex().map.get(parentId) ?? []
  }

  /**
   * Records change the moment they are written but `store.version` only moves when the transaction
   * commits, so inside a transaction that already wrote something a version-keyed cache is stale.
   */
  private hasUncommittedChanges(): boolean {
    return this.store.pendingSize > 0
  }

  private childIndex(): { map: Map<string, ShapeRecord[]> } {
    const dirty = this.hasUncommittedChanges()
    if (dirty || !this.childCache || this.childCache.version !== this.store.version) {
      const map = new Map<string, ShapeRecord[]>()
      for (const s of this.store.ofType<ShapeRecord>('shape').values()) {
        let list = map.get(s.parentId)
        if (!list) map.set(s.parentId, (list = []))
        list.push(s)
      }
      for (const list of map.values()) list.sort(byPaintOrder)
      // Never cache a view of half-written state; the commit bumps the version and the next read rebuilds.
      if (dirty) return { map }
      this.childCache = { version: this.store.version, map }
    }
    return this.childCache!
  }

  /** All shapes of the current page in paint order (frames followed by their children). */
  getCurrentPageRenderingShapes(): ShapeRecord[] {
    const pageId = this._state.currentPageId
    const dirty = this.hasUncommittedChanges()
    if (!dirty && this.renderingCache && this.renderingCache.version === this.store.version && this.renderingCache.pageId === pageId) return this.renderingCache.list
    const list = collectTree(this.childIndex().map, pageId, false, MAX_NESTING)
    if (!dirty) this.renderingCache = { version: this.store.version, pageId, list }
    return list
  }

  getShapeParentFrame(shape: ShapeRecord): ShapeRecord | undefined {
    return shape.parentId === shape.pageId ? undefined : this.getShape(shape.parentId)
  }

  /** Every shape nested below `id` (children of frames, at any depth), in paint order; `id` itself is not included. */
  getDescendants(id: string): ShapeRecord[] {
    const { map } = this.childIndex()
    // Gestures ask this of every shape they move, and only frames have children.
    return map.has(id) ? collectTree(map, id, true) : []
  }

  isAncestor(ancestorId: string, shape: ShapeRecord): boolean {
    let p = this.getShape(shape.parentId)
    // A document is untrusted: parents that loop back on themselves must end the walk, not hang it.
    for (let seen = new Set<string>(); p && !seen.has(p.id); p = this.getShape(p.parentId)) {
      if (p.id === ancestorId) return true
      seen.add(p.id)
    }
    return false
  }

  // ===========================================================================================
  // Geometry & transforms

  private measure(shape: ShapeRecord): Measured {
    const m = this.measured.get(shape.id)
    if (m?.shape === shape) return m
    const loose = this.store.get(shape.id) !== shape
    const known = this.measuredLoose.get(shape)
    if (known) {
      // Back in the document.
      if (!loose) this.measured.set(shape.id, known)
      return known
    }
    // A move writes a new record with the same props: the outline stays, only where it lies on the page is new.
    const same = m?.keep && m.shape.props === shape.props && m.shape.type === shape.type
    const next: Measured = { shape, geo: same ? m.geo : undefined, keep: same }
    if (loose) this.measuredLoose.set(shape, next)
    else this.measured.set(shape.id, next)
    return next
  }

  getShapeGeometry(shape: ShapeRecord): Geometry {
    const m = this.measure(shape)
    if (!m.geo) {
      try {
        const util = this.getShapeUtil(shape)
        const geo = util.getGeometry(shape)
        // Geometry is lazy: a broken outline only fails when its bounds are first asked for, so ask now, where it can be caught.
        // Props of the wrong kind do not always throw: a list of points that is a string gives NaN bounds, which every hit test, snap and selection box would inherit.
        const b = geo.bounds
        if (!Array.isArray(geo.vertices) || !Number.isFinite(b.x + b.y + b.w + b.h)) throw new Error('unusable geometry')
        m.geo = geo
        // Asked of the class itself: a subclass may read more than the class it extends, so it has to say so again.
        // An elbow arrow leaves its shapes by the side that faces the other end, which props do not tell.
        m.keep = !!ownEntry(util.constructor as never, 'pureOutline') && shape.props.arrowKind !== 'elbow'
      } catch {
        // A record from a file or a collaborator can hold props of the wrong kind; one such shape must not take bounds,
        // hit-testing and the render loop down with it. It becomes a plain box until it is fixed.
        const p = (shape.props ?? {}) as { w?: unknown; h?: unknown }
        const dim = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 100)
        m.geo = new Geometry(rectVertices(dim(p.w), dim(p.h)), { isClosed: true, isFilled: true })
      }
      if (!m.keep) this.measuredLoose.set(shape, m)
    }
    return m.geo
  }

  getShapePageTransform(shape: ShapeRecord): MatLike {
    return shape.rotation ? Mat.compose(Mat.translate(shape.x, shape.y), Mat.rotate(shape.rotation)) : Mat.translate(shape.x, shape.y)
  }

  /** Axis-aligned page bounds of the shape body (what transforms, snapping and alignment use). */
  getShapePageBounds(shape: ShapeRecord | string): BoxLike | undefined {
    const s = typeof shape === 'string' ? this.getShape(shape) : shape
    if (!s) return undefined
    const m = this.measure(s)
    return (m.body ??= pageBox(s, this.getShapeGeometry(s).bodyBounds))
  }

  /** Page bounds including outside labels and stroke (hit-testing, culling, export). */
  getShapeVisualPageBounds(shape: ShapeRecord | string): BoxLike | undefined {
    const s = typeof shape === 'string' ? this.getShape(shape) : shape
    if (!s) return undefined
    const m = this.measure(s)
    if (!m.visual) {
      const geo = this.getShapeGeometry(s)
      m.visual = pageBox(s, Box.expand(geo.bounds, geo.strokeRadius))
    }
    return m.visual
  }

  getShapesPageBounds(shapes: ShapeRecord[]): BoxLike | null {
    return Box.union(shapes.map((s) => this.getShapePageBounds(s)!).filter(Boolean))
  }

  /** Page-space outline points (for lasso / export). */
  getShapePageVertices(shape: ShapeRecord): VecLike[] {
    return Mat.applyToPoints(this.getShapePageTransform(shape), this.getShapeGeometry(shape).vertices)
  }

  pageToLocal(shape: ShapeRecord, point: VecLike): VecLike {
    const { x, y } = shape
    // Not turned: the same sums as the matrices below with their ones and zeros worked in (`-0 *` keeps even the sign of a zero).
    if (!shape.rotation) return { x: point.x + -0 * point.y + (0 * y - x), y: -0 * point.x + point.y + (0 * x - y) }
    return Mat.applyToPoint(Mat.invert(this.getShapePageTransform(shape)), point)
  }

  localToPage(shape: ShapeRecord, point: VecLike): VecLike {
    return Mat.applyToPoint(this.getShapePageTransform(shape), point)
  }

  /** Bounds of a set of shapes in their shared rotation (oriented selection box). */
  getRotatedBounds(shapes: ShapeRecord[]): { box: BoxLike; rotation: number } | null {
    if (!shapes.length) return null
    const r0 = shapes[0]!.rotation
    const same = shapes.every((s) => approximately(normalizeAngle(s.rotation - r0), 0, 1e-4) || approximately(normalizeAngle(s.rotation - r0), 2 * PI, 1e-4))
    const rotation = same ? r0 : 0
    const pts: VecLike[] = []
    for (const s of shapes) {
      const lb = this.getShapeGeometry(s).bodyBounds
      for (const c of Mat.applyToPoints(this.getShapePageTransform(s), Box.corners(lb))) pts.push(Vec.rot(c, -rotation))
    }
    return { box: Box.fromPoints(pts), rotation }
  }

  // ===========================================================================================
  // Rendering helpers

  getRenderNode(shape: ShapeRecord, opts: Partial<RenderContext> = {}): RenderNode | null {
    const ctx: RenderContext = {
      isEditing: opts.isEditing ?? this._state.editingId === shape.id,
      isExport: opts.isExport ?? false,
      isErasing: opts.isErasing ?? false,
    }
    // Keyed by props identity: moving/rotating a shape never re-renders its contents.
    const util = this.getShapeUtil(shape)
    let renderKey = ''
    try {
      renderKey = String(util.getRenderKey?.(shape) ?? '')
    } catch {
      // Corrupt props: the render below fails the same way and leaves the shape blank.
    }
    const key = `${shape.type}|${ctx.isEditing ? 1 : 0}${ctx.isExport ? 1 : 0}${this._state.direction}|${renderKey}`
    // Props that are not an object (a corrupt record) cannot key the cache, and a shape that throws while drawing stays blank.
    const keyable = !!shape.props && typeof shape.props === 'object'
    const cached = keyable ? this.renderCache.get(shape.props) : undefined
    if (cached && cached.key === key) return cached.node
    let node: RenderNode | null = null
    try {
      node = util.render(shape, ctx)
    } catch {
      node = null
    }
    if (keyable) this.renderCache.set(shape.props, { key, node })
    return node
  }

  // ===========================================================================================
  // Camera & viewport

  get camera(): Camera {
    return ownEntry(this._state.cameras, this._state.currentPageId) ?? DEFAULT_CAMERA
  }

  get zoom(): number {
    return this.camera.z
  }

  setViewport(w: number, h: number) {
    const v = this._state.viewport
    if (!Number.isFinite(w) || !Number.isFinite(h)) return
    const nw = Math.max(1, w)
    const nh = Math.max(1, h)
    if (v.w === nw && v.h === nh) return
    this.updateState({ viewport: { w: nw, h: nh } })
  }

  getViewportPageBounds(): BoxLike {
    const { w, h } = this._state.viewport
    const c = this.camera
    return { x: -c.x, y: -c.y, w: w / c.z, h: h / c.z }
  }

  screenToPage(p: VecLike): VecLike {
    const c = this.camera
    return { x: p.x / c.z - c.x, y: p.y / c.z - c.y, z: p.z }
  }

  pageToScreen(p: VecLike): VecLike {
    const c = this.camera
    return { x: (p.x + c.x) * c.z, y: (p.y + c.y) * c.z, z: p.z }
  }

  setCamera(camera: Partial<Camera>, opts: { animate?: boolean; duration?: number } = {}) {
    const cur = this.camera
    const next = { x: camera.x ?? cur.x, y: camera.y ?? cur.y, z: clamp(camera.z ?? cur.z, MIN_ZOOM, MAX_ZOOM) }
    // Beyond MAX_MAGNITUDE page coordinates overflow in the conversions (a wheel delta of 1e308 would park the camera at a place nothing maps to).
    if (!(Math.abs(next.x) <= MAX_MAGNITUDE) || !(Math.abs(next.y) <= MAX_MAGNITUDE) || !Number.isFinite(next.z)) return
    if (opts.animate && !this._state.reduceMotion) return this.animateCamera(next, opts.duration ?? 320)
    this.cancelCameraAnimation()
    this.applyCamera(next)
  }

  private applyCamera(next: Camera) {
    const cur = this.camera
    if (cur.x === next.x && cur.y === next.y && cur.z === next.z) return
    this.updateState({ cameras: { ...this._state.cameras, [this._state.currentPageId]: next } })
    // Keep the page pointer position in sync with the camera.
    this.inputs.currentPage = this.screenToPage(this.inputs.currentScreen)
  }

  private animateCamera(target: Camera, duration: number) {
    this.cancelCameraAnimation()
    if (!(duration > 0)) return this.applyCamera(target)
    const from = this.camera
    const pageId = this._state.currentPageId
    const start = this.scheduler.now()
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    const step = () => {
      // The camera belongs to a page: once another page is shown the animation has nothing left to move.
      if (this._state.currentPageId !== pageId) {
        this.cameraAnimation = null
        return
      }
      const t = clamp((this.scheduler.now() - start) / duration, 0, 1)
      const k = ease(t)
      // Interpolate zoom geometrically for a natural feel.
      const z = from.z * Math.pow(target.z / from.z, k)
      const vw = this._state.viewport.w
      const vh = this._state.viewport.h
      const fromCenter = { x: vw / 2 / from.z - from.x, y: vh / 2 / from.z - from.y }
      const toCenter = { x: vw / 2 / target.z - target.x, y: vh / 2 / target.z - target.y }
      const c = Vec.lrp(fromCenter, toCenter, k)
      this.applyCamera({ x: vw / 2 / z - c.x, y: vh / 2 / z - c.y, z })
      if (t < 1) this.cameraAnimation = this.scheduler.raf(step)
      else this.cameraAnimation = null
    }
    this.cameraAnimation = this.scheduler.raf(step)
  }

  cancelCameraAnimation() {
    if (this.cameraAnimation) {
      this.scheduler.caf(this.cameraAnimation)
      this.cameraAnimation = null
    }
  }

  pan(dx: number, dy: number) {
    const c = this.camera
    this.setCamera({ x: c.x + dx / c.z, y: c.y + dy / c.z })
  }

  zoomAt(screenPoint: VecLike, z: number, opts: { animate?: boolean } = {}) {
    const c = this.camera
    const nz = clamp(z, MIN_ZOOM, MAX_ZOOM)
    const page = { x: screenPoint.x / c.z - c.x, y: screenPoint.y / c.z - c.y }
    this.setCamera({ x: screenPoint.x / nz - page.x, y: screenPoint.y / nz - page.y, z: nz }, opts)
  }

  private viewportCenter(): VecLike {
    return { x: this._state.viewport.w / 2, y: this._state.viewport.h / 2 }
  }

  zoomIn(point = this.viewportCenter(), opts = { animate: true }) {
    const z = this.camera.z
    const next = ZOOM_STEPS.find((s) => s > z + 1e-6) ?? MAX_ZOOM
    this.zoomAt(point, next, opts)
  }

  zoomOut(point = this.viewportCenter(), opts = { animate: true }) {
    const z = this.camera.z
    const next = [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-6) ?? MIN_ZOOM
    this.zoomAt(point, next, opts)
  }

  resetZoom(point = this.viewportCenter(), opts = { animate: true }) {
    this.zoomAt(point, 1, opts)
  }

  zoomToBounds(box: BoxLike, opts: { padding?: number; maxZoom?: number; animate?: boolean } = {}) {
    const { w, h } = this._state.viewport
    const pad = opts.padding ?? Math.min(96, Math.min(w, h) * 0.12)
    const z = clamp(Math.min((w - pad * 2) / Math.max(box.w, 1), (h - pad * 2) / Math.max(box.h, 1)), MIN_ZOOM, opts.maxZoom ?? 2)
    this.setCamera({ x: w / 2 / z - (box.x + box.w / 2), y: h / 2 / z - (box.y + box.h / 2), z }, { animate: opts.animate ?? true })
  }

  zoomToFit(opts: { animate?: boolean } = {}) {
    const b = Box.union(this.getCurrentPageShapes().filter((s) => !this.isShapeHidden(s)).map((s) => this.getShapeVisualPageBounds(s)!))
    if (!b) return this.setCamera({ x: this._state.viewport.w / 2, y: this._state.viewport.h / 2, z: 1 }, { animate: opts.animate ?? true })
    this.zoomToBounds(b, { maxZoom: 1, animate: opts.animate })
  }

  zoomToSelection(opts: { animate?: boolean } = {}) {
    const b = this.getSelectionPageBounds()
    if (!b) return
    this.zoomToBounds(b, { maxZoom: Math.max(1, this.zoom), animate: opts.animate })
  }

  centerOnPoint(p: VecLike, opts: { animate?: boolean } = {}) {
    const z = this.camera.z
    this.setCamera({ x: this._state.viewport.w / 2 / z - p.x, y: this._state.viewport.h / 2 / z - p.y }, opts)
  }

  // ===========================================================================================
  // Selection

  getSelectedIds(): string[] {
    return this._state.selectedIds
  }

  getSelectedShapes(): ShapeRecord[] {
    return this.selectedShapesCached().slice()
  }

  getOnlySelectedShape(): ShapeRecord | undefined {
    const sel = this._state.selectedIds
    return sel.length === 1 ? this.getShape(sel[0]) : undefined
  }

  isSelected(id: string) {
    const ids = this._state.selectedIds
    if (ids.length < 12) return ids.includes(id)
    // Callers loop over every shape: answer in O(1), keyed on the array identity.
    if (this.selectedSet?.ids !== ids) this.selectedSet = { ids, set: new Set(ids) }
    return this.selectedSet.set.has(id)
  }

  setSelectedIds(ids: string[]) {
    const unique = Array.from(new Set(ids)).filter((id) => {
      const s = this.getShape(id)
      return s && s.pageId === this._state.currentPageId
    })
    // Selecting away from the shape being edited ends the edit (its text editor and undo step) instead of leaving it open on an unselected shape.
    const editing = this._state.editingId
    if (editing && !unique.includes(editing)) this.stopEditing()
    const prev = this._state.selectedIds
    if (prev.length === unique.length && prev.every((id, i) => id === unique[i])) return
    this.updateState({ selectedIds: unique, selections: { ...this._state.selections, [this._state.currentPageId]: unique } })
    if (unique.length) this.announce(unique.length === 1 ? `${this.getShapeName(unique[0]!)} selected` : `${unique.length} shapes selected`)
  }

  select(...ids: string[]) {
    this.setSelectedIds(ids)
  }

  addToSelection(ids: string[]) {
    this.setSelectedIds([...this._state.selectedIds, ...ids])
  }

  removeFromSelection(ids: string[]) {
    const rm = new Set(ids)
    this.setSelectedIds(this._state.selectedIds.filter((id) => !rm.has(id)))
  }

  selectNone() {
    if (this._state.focusedGroupId) this.updateState({ focusedGroupId: null })
    this.setSelectedIds([])
  }

  selectAll() {
    const focused = this._state.focusedGroupId
    const shapes = this.getCurrentPageShapes().filter((s) => !s.locked && !this.isShapeHidden(s) && (!focused || s.groupIds.includes(focused)))
    // Children of frames get selected through their frame.
    const present = new Set(shapes.map((s) => s.id))
    const ids = shapes.filter((s) => !present.has(s.parentId)).map((s) => s.id)
    this.setSelectedIds(ids)
  }

  /** Hidden itself, or inside a hidden frame: a hidden frame hides everything in it (drawing, hit-testing, snapping, export). */
  isShapeHidden(shape: ShapeRecord | string): boolean {
    let s: ShapeRecord | undefined = typeof shape === 'string' ? this.getShape(shape) : shape
    for (let depth = 0; s && depth <= MAX_NESTING; depth++) {
      if (s.hidden) return true
      s = s.parentId !== s.pageId ? this.getShape(s.parentId) : undefined
    }
    return false
  }

  getShapeName(id: string): string {
    const s = this.getShape(id)
    if (!s) return ''
    const custom = s.meta?.name
    if (typeof custom === 'string' && custom) return custom
    try {
      return this.getShapeUtil(s).getName(s)
    } catch {
      // Props of the wrong kind (a corrupt record): name it by its type instead of failing a selection or a layer list.
      return typeof s.type === 'string' ? s.type : 'Shape'
    }
  }

  /** Bounds of the current selection (axis-aligned, page space). */
  // Selection geometry is read many times per pointer move (handles, hit-testing, overlays), so it is
  // computed once per selection and store version.
  private selectionGeoCache: {
    ids: string[]
    version: number
    shapes?: ShapeRecord[]
    page?: BoxLike | null
    rotated?: { box: BoxLike; rotation: number } | null
    transformable?: boolean
    rotatable?: boolean
  } | null = null

  private selectedShapesCached(): ShapeRecord[] {
    const c = this.selectionGeo()
    return (c.shapes ??= this._state.selectedIds.map((id) => this.getShape(id)).filter(Boolean) as ShapeRecord[])
  }

  private selectionGeo() {
    const ids = this._state.selectedIds
    // Inside a transaction records change without a version bump: read live and do not cache.
    if (this.store.isInTransaction) return { ids, version: -1 } as NonNullable<Editor['selectionGeoCache']>
    const c = this.selectionGeoCache
    if (c && c.ids === ids && c.version === this.store.version) return c
    return (this.selectionGeoCache = { ids, version: this.store.version })
  }

  getSelectionPageBounds(): BoxLike | null {
    const c = this.selectionGeo()
    if (c.page === undefined) c.page = this.getShapesPageBounds(this.selectedShapesCached())
    return c.page
  }

  getSelectionRotatedBounds() {
    const c = this.selectionGeo()
    if (c.rotated === undefined) {
      // Handles act on the unlocked members only (locked ones stay put), so they are drawn around those.
      const shapes = this.selectedShapesCached()
      const free = shapes.filter((s) => !s.locked)
      c.rotated = this.getRotatedBounds(free.length ? free : shapes)
    }
    return c.rotated
  }

  /** Page-space corners of the oriented selection box. */
  getSelectionCorners(): VecLike[] | null {
    const rb = this.getSelectionRotatedBounds()
    if (!rb) return null
    return Box.corners(rb.box).map((c) => Vec.rot(c, rb.rotation))
  }

  // ===========================================================================================
  // Groups

  /** The ids that clicking `shape` should select, honoring groups and the focused group. */
  getSelectionTargetIds(shape: ShapeRecord): string[] {
    const focused = this._state.focusedGroupId
    const groups = shape.groupIds
    if (!groups.length) return [shape.id]
    let gid: string | undefined
    if (!focused) gid = groups[groups.length - 1]
    else {
      const fi = groups.indexOf(focused)
      if (fi === -1) gid = groups[groups.length - 1]
      else if (fi === 0) return [shape.id]
      else gid = groups[fi - 1]
    }
    if (!gid) return [shape.id]
    return this.getCurrentPageShapes()
      .filter((s) => s.groupIds.includes(gid!))
      .map((s) => s.id)
  }

  /** The group a set of ids forms (if they are exactly one group). */
  getCommonGroupId(ids: string[]): string | null {
    const shapes = ids.map((id) => this.getShape(id)).filter(Boolean) as ShapeRecord[]
    if (!shapes.length) return null
    const focused = this._state.focusedGroupId
    for (const gid of shapes[0]!.groupIds) {
      if (gid === focused) break
      if (shapes.every((s) => s.groupIds.includes(gid))) {
        const members = this.getCurrentPageShapes().filter((s) => s.groupIds.includes(gid))
        if (members.length === shapes.length) return gid
      }
    }
    return null
  }

  focusGroup(groupId: string | null) {
    // A group nobody on this page belongs to (gone, or never existed) cannot be entered.
    const exists = groupId !== null && this.getCurrentPageShapes().some((s) => s.groupIds.includes(groupId))
    this.updateState({ focusedGroupId: exists ? groupId : null })
  }

  // ===========================================================================================
  // Hit testing

  pointerTolerance(type: PointerType = this.inputs.pointerType) {
    return HIT_TOLERANCE[type] / this.zoom
  }

  /** Topmost shape at a page point. Filled/stroke hits win over the inside of hollow shapes. */
  getShapeAtPoint(
    point: VecLike,
    opts: { margin?: number; hitInside?: boolean; filter?: (s: ShapeRecord) => boolean; includeLocked?: boolean; includeFrameInside?: boolean } = {},
  ): ShapeRecord | undefined {
    const margin = opts.margin ?? this.pointerTolerance()
    const shapes = this.getShapesNear(Box.expand({ x: point.x, y: point.y, w: 0, h: 0 }, margin))
    let hollow: { shape: ShapeRecord; area: number } | null = null
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!
      // Most candidates end here, so this comes first.
      if (!Box.containsPoint(this.getShapeVisualPageBounds(s)!, point, margin)) continue
      if ((!opts.includeLocked && s.locked) || this.isShapeHidden(s)) continue
      if (opts.filter && !opts.filter(s)) continue
      if (this.isClippedAway(s, { x: point.x, y: point.y, w: 0, h: 0 })) continue
      const geo = this.getShapeGeometry(s)
      const lp = this.pageToLocal(s, point)
      const d = geo.distanceToPoint(lp, opts.hitInside ?? true)
      if (d <= margin) return s
      const util = this.getShapeUtil(s)
      if ((opts.hitInside ?? true) && geo.containsPoint(lp) && (util.hitInsideHollow(s) || opts.includeFrameInside)) {
        const area = Box.area(geo.bounds)
        if (!hollow || area < hollow.area) hollow = { shape: s, area }
      }
    }
    return hollow?.shape
  }

  /** Does an enclosing frame hide the shape from everything inside `box`? A frame clips its children, so a brush or eraser over the clipped part touches nothing. */
  private isClippedAway(shape: ShapeRecord, box: BoxLike): boolean {
    let f = shape.parentId !== shape.pageId ? this.getShape(shape.parentId) : undefined
    for (let depth = 0; f && depth < MAX_NESTING; depth++) {
      const fb = this.getShapePageBounds(f)
      if (fb && !Box.collides(fb, box)) return true
      f = f.parentId !== f.pageId ? this.getShape(f.parentId) : undefined
    }
    return false
  }

  /**
   * All shapes under a point (top first). This is a query, not an interaction: unlike `getShapeAtPoint`
   * (which picks the shape a click would grab) it includes locked shapes by default, so "what is here?"
   * answers truthfully. Pass `includeLocked: false` for the interactive view. Hidden shapes never match.
   */
  getShapesAtPoint(point: VecLike, opts: { margin?: number; hitInside?: boolean; includeLocked?: boolean } = {}): ShapeRecord[] {
    const margin = opts.margin ?? this.pointerTolerance()
    const out: ShapeRecord[] = []
    const pointBox = Box.expand({ x: point.x, y: point.y, w: 0, h: 0 }, margin)
    const shapes = this.getShapesNear(pointBox)
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!
      if (!Box.containsPoint(this.getShapeVisualPageBounds(s)!, point, margin)) continue
      if ((opts.includeLocked === false && s.locked) || this.isShapeHidden(s)) continue
      if (this.isClippedAway(s, pointBox)) continue
      const geo = this.getShapeGeometry(s)
      if (geo.hitTestPoint(this.pageToLocal(s, point), margin, opts.hitInside ?? true)) out.push(s)
    }
    return out
  }

  /** Shapes touched by a page-space segment (eraser, scribble). */
  getShapesAlongSegment(a: VecLike, b: VecLike, margin = this.pointerTolerance()): ShapeRecord[] {
    const out: ShapeRecord[] = []
    const seg = Box.expand(Box.fromPoints([a, b]), margin)
    for (const s of this.getShapesNear(seg)) {
      if (s.locked || this.isShapeHidden(s)) continue
      if (!Box.collides(this.getShapeVisualPageBounds(s)!, seg)) continue
      if (this.isClippedAway(s, seg)) continue
      const geo = this.getShapeGeometry(s)
      const la = this.pageToLocal(s, a)
      const lb = this.pageToLocal(s, b)
      if (geo.hitTestPoint(lb, margin, false) || geo.hitTestPoint(la, margin, false) || geo.intersectsPolyline([la, lb], false)) out.push(s)
    }
    return out
  }

  /** Shapes inside/touching a page box. */
  getShapesInBox(box: BoxLike, mode: 'touch' | 'contain' = 'touch'): ShapeRecord[] {
    const out: ShapeRecord[] = []
    const corners = Box.corners(box)
    for (const s of this.getShapesNear(box)) {
      const b = this.getShapeVisualPageBounds(s)!
      if (!Box.collides(b, box)) continue
      if (s.locked || this.isShapeHidden(s)) continue
      if (this.isClippedAway(s, box)) continue
      if (mode === 'contain') {
        if (Box.contains(box, b)) out.push(s)
        continue
      }
      if (Box.contains(box, b)) {
        out.push(s)
        continue
      }
      // Exact test in local space (box becomes a rotated polygon).
      const poly = corners.map((c) => this.pageToLocal(s, c))
      const geo = this.getShapeGeometry(s)
      const util = this.getShapeUtil(s)
      if (util.isContainer(s)) {
        // Frames are brushed by their outline or label only.
        if (geo.intersectsPolyline(poly, true)) out.push(s)
        continue
      }
      if (geo.vertices.some((v) => pointInPolygon(v, poly)) || geo.intersectsPolyline(poly, true) || filledAround(geo, poly[0]!)) out.push(s)
    }
    return out
  }

  /** Shapes inside/crossing a lasso polygon. */
  getShapesInLasso(poly: VecLike[]): ShapeRecord[] {
    if (poly.length < 3) return []
    const box = Box.fromPoints(poly)
    const out: ShapeRecord[] = []
    for (const s of this.getShapesNear(box)) {
      if (s.locked || this.isShapeHidden(s)) continue
      if (!Box.collides(this.getShapeVisualPageBounds(s)!, box)) continue
      if (this.isClippedAway(s, box)) continue
      const verts = this.getShapePageVertices(s)
      if (verts.every((v) => pointInPolygon(v, poly))) out.push(s)
      else if (verts.some((v) => pointInPolygon(v, poly)) && this.getShapeGeometry(s).transform(this.getShapePageTransform(s)).intersectsPolyline(poly, true)) out.push(s)
    }
    return out
  }

  /** What is under a screen point for the select tool. */
  getHit(screenPoint: VecLike, pointerType: PointerType = this.inputs.pointerType): HitTarget {
    const handle = this.getSelectionHandleAt(screenPoint, pointerType)
    if (handle) return handle
    const page = this.screenToPage(screenPoint)
    const shape = this.getShapeAtPoint(page, { margin: HIT_TOLERANCE[pointerType] / this.zoom })
    const sel = this._state.selectedIds
    if (sel.length > 1 || (sel.length === 1 && !shape)) {
      const corners = this.getSelectionCorners()
      if (corners && pointInPolygon(page, corners) && (!shape || sel.includes(shape.id))) return { type: 'selection' }
    }
    if (shape) return { type: 'shape', shape }
    return { type: 'canvas' }
  }

  /** Is the selection editable with handles right now. */
  canTransformSelection(): boolean {
    if (this.isReadonly) return false
    const c = this.selectionGeo()
    if (c.transformable === undefined) {
      const shapes = this.selectedShapesCached()
      c.transformable = shapes.length > 0 && !shapes.every((s) => s.locked)
    }
    return c.transformable
  }

  /** Visible resize handles for the current selection. */
  getVisibleResizeHandles(): SelectionHandle[] {
    const shapes = this.selectedShapesCached()
    if (!this.canTransformSelection()) return []
    if (shapes.length === 1) {
      const s = shapes[0]!
      const util = this.getShapeUtil(s)
      if (util.hideSelectionBounds(s) || !util.canResize(s)) return []
      const hidden = util.getHiddenHandles(s)
      return (['top_left', 'top', 'top_right', 'right', 'bottom_right', 'bottom', 'bottom_left', 'left'] as SelectionHandle[]).filter((h) => !hidden.includes(h))
    }
    return ['top_left', 'top', 'top_right', 'right', 'bottom_right', 'bottom', 'bottom_left', 'left']
  }

  showRotateHandle(): boolean {
    if (!this.canTransformSelection()) return false
    const c = this.selectionGeo()
    if (c.rotatable === undefined) {
      const shapes = this.selectedShapesCached()
      if (shapes.length === 1) {
        const s = shapes[0]!
        const util = this.getShapeUtil(s)
        c.rotatable = util.canRotate(s) && !util.hideRotateHandle(s) && !util.hideSelectionBounds(s)
      } else c.rotatable = shapes.some((s) => !s.locked && this.getShapeUtil(s).canRotate(s))
    }
    return c.rotatable
  }

  /** Shape handles (line vertices, arrow ends) of the single selected shape, in page space. */
  getSelectedShapeHandles(): { shape: ShapeRecord; handles: (ShapeHandle & { page: VecLike })[] } | null {
    const s = this.getOnlySelectedShape()
    if (!s || s.locked || this.isReadonly) return null
    const util = this.getShapeUtil(s)
    if (!util.getHandles) return null
    try {
      const handles = util.getHandles(s).map((h) => ({ ...h, page: this.localToPage(s, h) }))
      return { shape: s, handles }
    } catch {
      // Points of the wrong kind (a file or a peer wrote them): no handles, instead of every hover and click over the selection throwing.
      return null
    }
  }

  getSelectionHandleAt(screenPoint: VecLike, pointerType: PointerType = this.inputs.pointerType): HitTarget | null {
    if (!this.canTransformSelection() || this._state.editingId) return null
    const r = HANDLE_RADIUS[pointerType]
    // Shape handles first (they sit on top).
    const sh = this.getSelectedShapeHandles()
    if (sh) {
      let best: { h: ShapeHandle; d: number } | null = null
      for (const h of sh.handles) {
        const sp = this.pageToScreen(h.page)
        const d = Vec.dist(sp, screenPoint)
        const rr = h.type === 'virtual' ? r * 0.75 : r
        if (d <= rr && (!best || d < best.d || (best.h.type === 'virtual' && h.type !== 'virtual'))) best = { h, d }
      }
      if (best) return { type: 'handle', shape: sh.shape, handle: best.h }
    }
    const rb = this.getSelectionRotatedBounds()
    if (!rb) return null
    const toScreen = (p: VecLike) => this.pageToScreen(Vec.rot(p, rb.rotation))
    const box = rb.box
    const handles = this.getVisibleResizeHandles()
    const sw = box.w * this.zoom
    const shh = box.h * this.zoom
    // Rotate handle.
    if (this.showRotateHandle()) {
      const top = toScreen(Box.handlePoint(box, 'top'))
      const up = Vec.rot({ x: 0, y: -1 }, rb.rotation)
      const rp = Vec.add(top, Vec.mul(up, pointerType === 'touch' ? 34 : 26))
      if (Vec.dist(rp, screenPoint) <= r) return { type: 'rotate', corner: 'rotate' }
    }
    const corners: SelectionHandle[] = ['top_left', 'top_right', 'bottom_right', 'bottom_left']
    // Tiny selections: keep the inside for moving and offer one corner only.
    const minSide = Math.min(sw, shh)
    const tiny = minSide < r * 1.5
    const insideBox = (() => {
      const cs = this.getSelectionCorners()
      return !!cs && pointInPolygon(this.screenToPage(screenPoint), cs)
    })()
    for (const h of corners) {
      if (!handles.includes(h)) continue
      if (tiny && h !== 'bottom_right') continue
      if (insideBox && minSide < r * 4) continue
      if (Vec.dist(toScreen(Box.handlePoint(box, h)), screenPoint) <= r) return { type: 'resize', handle: h }
    }
    // Edges.
    const edgeTol = pointerType === 'touch' ? 12 : 5
    const edges: [SelectionHandle, SelectionHandle, SelectionHandle][] = [
      ['top', 'top_left', 'top_right'],
      ['right', 'top_right', 'bottom_right'],
      ['bottom', 'bottom_right', 'bottom_left'],
      ['left', 'bottom_left', 'top_left'],
    ]
    for (const [h, a, b] of edges) {
      if (!handles.includes(h)) continue
      const len = h === 'top' || h === 'bottom' ? sw : shh
      if (len < r * 2.5) continue
      const pa = toScreen(Box.handlePoint(box, a))
      const pb = toScreen(Box.handlePoint(box, b))
      const d = Vec.distToSegment(pa, pb, screenPoint)
      if (d <= edgeTol && Vec.dist(pa, screenPoint) > r && Vec.dist(pb, screenPoint) > r) return { type: 'resize', handle: h }
    }
    // Rotate zones just outside the corners (fine pointers only).
    if (pointerType === 'mouse' && this.showRotateHandle()) {
      const page = this.screenToPage(screenPoint)
      const corners2 = this.getSelectionCorners()
      if (corners2 && !pointInPolygon(page, corners2)) {
        for (const h of corners) {
          const d = Vec.dist(toScreen(Box.handlePoint(box, h)), screenPoint)
          if (d > r && d <= r + 14) return { type: 'rotate', corner: `${h}_rotate` }
        }
      }
    }
    return null
  }

  /** CSS-ish cursor for a resize handle given selection rotation. */
  cursorForHandle(handle: SelectionHandle, rotation: number) {
    const base: Record<SelectionHandle, number> = { right: 0, bottom_right: 45, bottom: 90, bottom_left: 135, left: 180, top_left: 225, top: 270, top_right: 315 }
    const deg = (((base[handle] + (rotation * 180) / PI) % 180) + 180) % 180
    const idx = Math.round(deg / 45) % 4
    return (['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const)[idx]!
  }

  setCursor(type: InstanceState['cursor']['type'], rotation = 0) {
    const c = this._state.cursor
    if (c.type === type && c.rotation === rotation) return
    this.updateState({ cursor: { type, rotation } })
  }

  // ===========================================================================================
  // Shapes: writing

  /** Style values relevant to a new shape of `type`. */
  getStylesForType(type: string): Record<string, unknown> {
    const util = this.getShapeUtil(type)
    const defaults = util.getDefaultProps() as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of STYLE_KEYS) if (k in defaults) out[k] = this._state.styles[k]
    // Line ends are an arrow habit: a new line starts bare (set its ends after drawing it).
    if (type === 'line') {
      delete out.arrowheadStart
      delete out.arrowheadEnd
    }
    // Text-ish shapes keep their own default font size per type.
    if (type === 'arrow' && 'fontSize' in out) out.fontSize = Math.round((out.fontSize as number) * 0.85)
    if (type === 'note' && 'color' in out && out.color === 'black') out.color = 'yellow'
    if (type === 'highlight' && 'color' in out && out.color === 'black') out.color = 'yellow'
    return out
  }

  createShape<S extends ShapeRecord = ShapeRecord>(partial: Partial<S> & { type: string }, opts: { select?: boolean; useStyles?: boolean } = {}): string {
    return this.createShapes([partial], opts)[0]!
  }

  createShapes<S extends ShapeRecord = ShapeRecord>(partials: (Partial<S> & { type: string })[], opts: { select?: boolean; useStyles?: boolean } = {}): string[] {
    if (this.isReadonly) return []
    const ids: string[] = []
    this.batch(
      () => {
        const records: ShapeRecord[] = []
        const lastIndexByParent = new Map<string, string | null>()
        const batchById = new Map<string, (typeof partials)[number]>()
        const stylesByType = new Map<string, Record<string, unknown>>()
        for (const q of partials) if (q.id) batchById.set(q.id, q)
        // The page a partial lands on: its parent's page when it has a parent, else its own `pageId` if that page exists, else this one.
        const pageOf = (q: (typeof partials)[number], depth = 0): string | undefined => {
          const parent = q.parentId
          if (parent && parent !== q.id) {
            const rec = this.store.get(parent)
            if (rec?.typeName === 'page') return parent
            if (isShape(rec)) return rec.pageId
            const inBatch = batchById.get(parent)
            if (inBatch && depth < 64) return pageOf(inBatch, depth + 1)
          }
          return q.pageId && this.store.get(q.pageId)?.typeName === 'page' ? q.pageId : undefined
        }
        for (const p of partials) {
          const util = this.getShapeUtil(p.type)
          // A parent that exists nowhere (or only later in this call) would orphan the shape: put it on the page.
          // The parent must be a page or a shape (not any record), never the shape itself, and it fixes the page.
          const parentRec = p.parentId ? this.store.get(p.parentId) : undefined
          const parentPartial = p.parentId ? batchById.get(p.parentId) : undefined
          const known =
            !!p.parentId &&
            p.parentId !== p.id &&
            (parentRec?.typeName === 'page' ||
              (isShape(parentRec) && this.getShapeUtil(parentRec).isContainer(parentRec)) ||
              (!parentRec && !!parentPartial && this.hasShapeUtil(parentPartial.type) && this.getShapeUtil(parentPartial.type).isContainer(parentPartial as never)))
          const pageId = (known ? pageOf(p) : undefined) ?? (p.pageId && this.store.get(p.pageId)?.typeName === 'page' ? p.pageId : undefined) ?? this._state.currentPageId
          const parentId = (known ? p.parentId : undefined) ?? pageId
          let index = p.index
          if (!index) {
            const last = lastIndexByParent.has(parentId) ? lastIndexByParent.get(parentId)! : this.lastChildIndex(parentId)
            index = indexBetween(last, null)
          }
          lastIndexByParent.set(parentId, index)
          // An id that names a page, the document or any other record would replace it with this shape; `__proto__` cannot be stored at all.
          const id = p.id && p.id !== '__proto__' && (this.store.get(p.id)?.typeName ?? 'shape') === 'shape' ? p.id : createId('shape')
          let styles = stylesByType.get(p.type)
          if (!styles) stylesByType.set(p.type, (styles = opts.useStyles !== false ? this.getStylesForType(p.type) : {}))
          const props = { ...(util.getDefaultProps() as object), ...styles, ...cleanPropsPatch(p.props) }
          records.push({
            typeName: 'shape',
            x: 0,
            y: 0,
            rotation: 0,
            opacity: opts.useStyles !== false ? this._state.opacity : 1,
            locked: false,
            hidden: false,
            groupIds: [],
            meta: {},
            ...this.withoutBadNumbers(p),
            id,
            type: p.type,
            pageId,
            parentId,
            index,
            props,
          } as ShapeRecord)
          ids.push(id)
        }
        this.store.put(records)
      },
      { label: 'create' },
    )
    if (opts.select) this.setSelectedIds(ids)
    return ids
  }

  updateShape<S extends ShapeRecord = ShapeRecord>(partial: { id: string } & Partial<Omit<S, 'props'>> & { props?: Partial<S['props']> }) {
    this.updateShapes([partial])
  }

  updateShapes(partials: ({ id: string } & Partial<Omit<ShapeRecord, 'props'>> & { props?: Record<string, unknown> })[], opts: { label?: string; mergeKey?: string } = {}) {
    if (this.isReadonly) return
    this.batch(
      () => {
        // Keyed by id: several patches for one shape build on each other instead of the last one replacing the rest.
        const out = new Map<string, ShapeRecord>()
        for (const p of partials) {
          const s = out.get(p.id) ?? this.getShape(p.id)
          if (!s) continue
          out.set(p.id, { ...s, ...this.withoutBadNumbers(p), props: p.props ? { ...s.props, ...cleanPropsPatch(p.props) } : s.props } as ShapeRecord)
        }
        this.store.put(Array.from(out.values()))
      },
      { label: opts.label ?? 'update', mergeKey: opts.mergeKey },
    )
  }

  /**
   * The patch without a position, rotation or opacity that is not a finite number: `undefined` or `NaN` would overwrite the
   * good value (and make every bounds and hit test non-finite), so the field keeps what it had instead.
   */
  private withoutBadNumbers<T extends object>(p: T): T {
    let out: Record<string, unknown> | null = null
    for (const k of ['x', 'y', 'rotation', 'opacity']) {
      if (!(k in p)) continue
      const v = (p as Record<string, unknown>)[k]
      if (typeof v === 'number' && Number.isFinite(v)) continue
      if (!out) out = { ...(p as Record<string, unknown>) }
      delete out[k]
    }
    return (out ?? p) as T
  }

  /** Write full records (tools use this during gestures). */
  putShapes(records: ShapeRecord[]) {
    if (this.isReadonly) return
    this.batch(() => this.store.put(records))
  }

  deleteShapes(ids: string[]) {
    if (this.isReadonly || !ids.length) return
    const all = new Set<string>()
    for (const id of ids) {
      const s = this.getShape(id)
      if (!s) continue
      all.add(id)
      for (const d of this.getDescendants(id)) all.add(d.id)
    }
    if (!all.size) return
    // Groups left with a single member dissolve in the same undo step.
    this.batch(
      () => {
        this.store.remove([...all])
        this.cleanupGroups()
      },
      { label: 'delete' },
    )
  }

  deleteSelected() {
    if (this.isReadonly) return
    const ids = this.selectedShapesCached().filter((s) => !s.locked).map((s) => s.id)
    if (!ids.length) return
    const n = ids.length
    this.deleteShapes(ids)
    this.emitter.emit('toast', { message: n === 1 ? 'Deleted 1 shape' : `Deleted ${n} shapes`, undoable: true })
  }

  /** Remove group ids that now have fewer than two members. */
  private cleanupGroups() {
    const counts = new Map<string, number>()
    // Live records: this runs inside the delete's transaction, where the cached page tree is stale.
    const shapes = Array.from(this.store.ofType<ShapeRecord>('shape').values())
    for (const s of shapes) for (const g of s.groupIds) counts.set(g, (counts.get(g) ?? 0) + 1)
    const stale = new Set([...counts].filter(([, n]) => n < 2).map(([g]) => g))
    if (!stale.size) return
    this.store.put(shapes.filter((s) => s.groupIds.some((g) => stale.has(g))).map((s) => ({ ...s, groupIds: s.groupIds.filter((g) => !stale.has(g)) })))
  }

  /**
   * Index above every child of a parent. Inside a transaction the cached tree misses what the transaction wrote,
   * so the pending diff is folded in (removed or moved-away children only make the bound higher, which is safe).
   */
  private lastChildIndex(parentId: string): string | null {
    let last = this.lastChild.get(parentId)
    if (last === undefined) this.lastChild.set(parentId, (last = this.getSortedChildren(parentId).at(-1)?.index ?? null))
    return last
  }

  /** Move shapes into a frame (or the page) keeping their page position. */
  reparentShapes(ids: string[], parentId: string) {
    if (this.isReadonly) return
    const parent = this.getShape(parentId)
    if (!parent && this.store.get(parentId)?.typeName !== 'page') return
    // Only a page or a container (a frame) holds shapes: anything else would hang them on a shape that neither clips nor lays them out.
    if (parent && !this.getShapeUtil(parent).isContainer(parent)) return
    const pageId = parent ? parent.pageId : parentId
    this.batch(() => {
      let last = this.lastChildIndex(parentId)
      // Keyed by id: a shape listed twice, or listed together with its parent, is written once (the explicit entry wins).
      const out = new Map<string, ShapeRecord>()
      const explicit = new Set<string>()
      for (const id of ids) {
        const s = this.getShape(id)
        if (!s || explicit.has(id) || s.parentId === parentId || s.id === parentId) continue
        if (parent && (this.isAncestor(s.id, parent) || s.id === parent.id)) continue
        const index = indexBetween(last, null)
        last = index
        explicit.add(id)
        out.set(id, { ...s, parentId, pageId, index })
        // Moving to another page takes the whole subtree along.
        if (s.pageId !== pageId) for (const d of this.getDescendants(s.id)) if (!explicit.has(d.id)) out.set(d.id, { ...d, pageId })
      }
      // A group lives on one page: a member that crosses to another page leaves every group that has a member staying behind.
      const crossing = new Set<string>()
      for (const [id, moved] of out) if (this.getShape(id)!.pageId !== moved.pageId) crossing.add(id)
      if (crossing.size) {
        const groups = new Set<string>()
        for (const id of crossing) for (const g of out.get(id)!.groupIds) groups.add(g)
        const staying = new Set<string>()
        if (groups.size) for (const s of this.store.ofType<ShapeRecord>('shape').values()) if (!crossing.has(s.id)) for (const g of s.groupIds) if (groups.has(g)) staying.add(g)
        if (staying.size) for (const id of crossing) out.set(id, { ...out.get(id)!, groupIds: out.get(id)!.groupIds.filter((g) => !staying.has(g)) })
      }
      this.store.put([...out.values()])
      this.cleanupGroups()
      // A binding cannot join shapes on different pages: drop the ones this move just split.
      const gone = new Set<string>()
      for (const [id, moved] of out) {
        if (this.getShape(id)?.pageId !== moved.pageId) continue
        for (const b of [...this.getBindingsFromShape(id), ...this.getBindingsToShape(id)]) {
          const other = this.getShape(b.fromId === id ? b.toId : b.fromId)
          if (other && other.pageId !== moved.pageId) gone.add(b.id)
        }
      }
      if (gone.size) this.store.remove([...gone])
    })
  }

  /** Frames (container shapes) of the current page in paint order; cached per page tree. */
  private getContainerShapes(): ShapeRecord[] {
    const list = this.getCurrentPageRenderingShapes()
    if (this.containerCache?.list !== list) this.containerCache = { list, frames: list.filter((f) => this.getShapeUtil(f).isContainer(f)) }
    return this.containerCache.frames
  }

  /** Which frame (if any) should contain a shape at its current position. */
  getDropFrame(shape: ShapeRecord, exclude: Set<string> = new Set()): ShapeRecord | undefined {
    const b = this.getShapePageBounds(shape)
    if (!b) return undefined
    const c = Box.center(b)
    const shapes = this.getContainerShapes()
    for (let i = shapes.length - 1; i >= 0; i--) {
      const f = shapes[i]!
      if (f.id === shape.id || exclude.has(f.id) || this.isShapeHidden(f)) continue
      if (this.isAncestor(shape.id, f)) continue
      const fb = this.getShapePageBounds(f)!
      if (Box.containsPoint(fb, c)) return f
    }
    return undefined
  }

  /** Put moved top-level shapes into the frame under them (or back on the page). */
  updateFrameMembership(ids: string[]) {
    const moving = new Set(ids)
    const byTarget = new Map<string, string[]>()
    for (const id of ids) {
      const s = this.getShape(id)
      if (!s) continue
      if (s.parentId !== s.pageId && moving.has(s.parentId)) continue
      const frame = this.getDropFrame(s, moving)
      const target = frame ? frame.id : s.pageId
      if (target !== s.parentId) (byTarget.get(target) ?? byTarget.set(target, []).get(target)!).push(id)
    }
    for (const [target, list] of byTarget) this.reparentShapes(list, target)
  }

  // ===========================================================================================
  // Bindings

  private buildBindingIndex() {
    if (this.bindingIndex) return this.bindingIndex
    const from = new Map<string, BindingRecord[]>()
    const to = new Map<string, BindingRecord[]>()
    for (const b of this.store.ofType<BindingRecord>('binding').values()) {
      ;(from.get(b.fromId) ?? from.set(b.fromId, []).get(b.fromId)!).push(b)
      ;(to.get(b.toId) ?? to.set(b.toId, []).get(b.toId)!).push(b)
    }
    return (this.bindingIndex = { from, to })
  }

  /** Follow one record write or removal in the binding index (when it exists): the old binding leaves its lists, the new one joins them. */
  private trackBinding(prev: AnyRecord | undefined, next: AnyRecord | undefined) {
    const ix = this.bindingIndex
    if (!ix) return
    for (const rec of [prev, next]) {
      const b = rec as BindingRecord | undefined
      if (b?.typeName !== 'binding') continue
      for (const [map, key] of [[ix.from, b.fromId], [ix.to, b.toId]] as const) {
        const list = (map.get(key) ?? []).filter((x) => x.id !== b.id)
        if (rec === next) list.push(b)
        if (list.length) map.set(key, list)
        else map.delete(key)
      }
    }
  }

  getBindingsFromShape(id: string): BindingRecord[] {
    // Hot path of every shape change: most documents have no bindings at all.
    if (!this.store.ofType('binding').size) return []
    return this.buildBindingIndex().from.get(id) ?? []
  }

  getBindingsToShape(id: string): BindingRecord[] {
    if (!this.store.ofType('binding').size) return []
    return this.buildBindingIndex().to.get(id) ?? []
  }

  getArrowBindings(arrowId: string): { start?: ArrowBinding; end?: ArrowBinding } {
    const out: { start?: ArrowBinding; end?: ArrowBinding } = {}
    for (const b of this.getBindingsFromShape(arrowId)) {
      if (b.type !== 'arrow') continue
      const ab = b as ArrowBinding
      // A binding from a file or a peer may carry anything: only a well-formed one can steer an arrow.
      const t = (ab.props as { terminal?: unknown } | null | undefined)?.terminal
      if (t !== 'start' && t !== 'end') continue
      out[t] = ab
    }
    return out
  }

  bindArrow(arrowId: string, terminal: 'start' | 'end', targetId: string, anchor: VecLike, isPrecise: boolean) {
    if (this.isReadonly) return
    // Same rules as when the binding is read: not the arrow itself, a bindable shape, on the arrow's own page.
    const arrow = this.getShape(arrowId)
    const target = this.getShape(targetId)
    if (!arrow || !target || arrow.id === target.id || arrow.pageId !== target.pageId || !this.getShapeUtil(target).canBind(target)) return
    // A non-finite anchor would put NaN into the arrow's end point.
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return
    const existing = this.getArrowBindings(arrowId)[terminal]
    const props = { terminal, anchor, isPrecise }
    if (existing && existing.toId === targetId && existing.props.isPrecise === isPrecise && Vec.equals(existing.props.anchor, anchor, 1e-4)) return
    this.batch(() => {
      if (existing && existing.toId === targetId) this.store.put([{ ...existing, props }])
      else {
        if (existing) this.store.remove([existing.id])
        this.store.put([{ id: createId('binding'), typeName: 'binding', type: 'arrow', fromId: arrowId, toId: targetId, props, meta: {} } as BindingRecord])
      }
    })
  }

  unbindArrow(arrowId: string, terminal: 'start' | 'end') {
    if (this.isReadonly) return
    const existing = this.getArrowBindings(arrowId)[terminal]
    if (existing) this.batch(() => this.store.remove([existing.id]))
  }

  // ===========================================================================================
  // Styles

  /** Style keys a shape supports. */
  getShapeStyleKeys(shape: ShapeRecord): StyleKey[] {
    return STYLE_KEYS.filter((k) => k in (shape.props as object))
  }

  /** Shared value per style across the selection (or the next-shape styles when nothing is selected). */
  getSharedStyles(): Partial<Record<StyleKey, { value: unknown; mixed: boolean }>> {
    const shapes = this.selectedShapesCached()
    const out: Partial<Record<StyleKey, { value: unknown; mixed: boolean }>> = {}
    if (!shapes.length) {
      const type = this.toolShapeType()
      const keys = type ? Object.keys(this.getStylesForType(type)) : STYLE_KEYS
      for (const k of keys as StyleKey[]) out[k] = { value: this._state.styles[k], mixed: false }
      return out
    }
    for (const s of shapes) {
      for (const k of this.getShapeStyleKeys(s)) {
        const v = (s.props as Record<string, unknown>)[k]
        const cur = out[k]
        if (!cur) out[k] = { value: v, mixed: false }
        else if (cur.value !== v) cur.mixed = true
      }
    }
    return out
  }

  getSharedOpacity(): { value: number; mixed: boolean } {
    const shapes = this.selectedShapesCached()
    if (!shapes.length) return { value: this._state.opacity, mixed: false }
    const v = shapes[0]!.opacity
    return { value: v, mixed: shapes.some((s) => s.opacity !== v) }
  }

  /** Shape type the current tool creates (for style panels). */
  toolShapeType(): string | null {
    const t = this._state.toolId
    const map: Record<string, string> = { draw: 'draw', highlight: 'highlight', text: 'text', note: 'note', line: 'line', arrow: 'arrow', frame: 'frame' }
    if (map[t]) return map[t]!
    if (this.root.children?.[t] && (this.root.children[t] as unknown as { geo?: string }).geo) return 'geo'
    return null
  }

  setStyle<K extends StyleKey>(key: K, value: SharedStyles[K]) {
    this.updateState({ styles: { ...this._state.styles, [key]: value } })
    const shapes = this.selectedShapesCached().filter((s) => !s.locked && key in (s.props as object))
    if (!shapes.length || this.isReadonly) return
    this.batch(
      () => {
        this.store.put(shapes.map((s) => this.withStyles(s, { [key]: value })))
      },
      { label: `style ${key}` },
    )
  }

  /** The shape with `styles` applied (only keys it has). Text-bearing shapes may grow after a font change. */
  private withStyles(shape: ShapeRecord, styles: Record<string, unknown>): ShapeRecord {
    const props = { ...shape.props } as Record<string, unknown>
    let fontChanged = false
    for (const [k, v] of Object.entries(styles)) {
      if (!(k in props)) continue
      props[k] = v
      if (k === 'font' || k === 'fontSize') fontChanged = true
    }
    let next = { ...shape, props } as ShapeRecord
    const util = this.getShapeUtil(shape)
    if (fontChanged && util.setText && util.getText) {
      try {
        const patch = util.setText(next, util.getText(next))
        next = { ...next, ...patch, props: { ...next.props, ...(patch.props ?? {}) } }
      } catch {
        // Text of the wrong kind (a file or a peer wrote it) cannot be re-measured; the new font still applies, and the other shapes' styles do too.
      }
    }
    return next
  }

  setOpacity(opacity: number, opts: { ephemeral?: boolean } = {}) {
    if (!Number.isFinite(opacity)) return
    opacity = Math.min(1, Math.max(0, opacity))
    this.updateState({ opacity })
    const shapes = this.selectedShapesCached().filter((s) => !s.locked)
    if (!shapes.length || this.isReadonly) return
    this.batch(() => this.store.put(shapes.map((s) => ({ ...s, opacity }))), { label: 'opacity', mergeKey: opts.ephemeral ? 'opacity' : undefined })
  }

  copyStyles() {
    const s = this.getOnlySelectedShape() ?? this.selectedShapesCached()[0]
    if (!s) return
    const styles: Partial<SharedStyles> = {}
    for (const k of this.getShapeStyleKeys(s)) (styles as Record<string, unknown>)[k] = (s.props as Record<string, unknown>)[k]
    this.copiedStyles = styles
    this.emitter.emit('toast', { message: 'Styles copied' })
  }

  pasteStyles() {
    const styles = this.copiedStyles
    if (!styles || this.isReadonly) return
    const shapes = this.selectedShapesCached().filter((s) => !s.locked)
    if (!shapes.length) return
    this.batch(() => this.store.put(shapes.map((s) => this.withStyles(s, styles))), { label: 'paste styles' })
  }

  // ===========================================================================================
  // Text editing

  canEditShape(shape: ShapeRecord | undefined): boolean {
    if (!shape || shape.locked || this.isReadonly) return false
    return this.getShapeUtil(shape).canEditText(shape)
  }

  /** Begin editing a shape's text. The host shows its text editor while `state.editingId` is set. */
  startEditing(id: string) {
    const s = this.getShape(id)
    if (!s || !this.canEditShape(s)) return
    // A shape on another page cannot be selected here, so there would be an editor for a shape nobody can see.
    if (s.pageId !== this._state.currentPageId) return
    if (this._state.editingId === id) return
    this.stopEditing()
    if (this._state.toolId !== 'select') this.setTool('select')
    // Leaving a tool in the middle of its gesture rolls the gesture back, which can take this shape with it, or go back to another page.
    if (this.getShape(id)?.pageId !== this._state.currentPageId) return
    if (!this.history.isOpen) this.history.begin('edit text')
    this.setSelectedIds([id])
    this.updateState({ editingId: id })
    const sel = this.root.children?.select
    if (sel?.isActive && sel.current?.id !== 'editing_shape') sel.transition('editing_shape', { id })
    this.emitter.emit('edit-start', { id })
  }

  updateShapeText(id: string, text: string) {
    const s = this.getShape(id)
    if (!s || this.isReadonly) return
    const util = this.getShapeUtil(s)
    if (!util.setText) return
    const patch = util.setText(s, text)
    this.batch(() => this.store.put([{ ...s, ...patch, props: { ...s.props, ...(patch.props ?? {}) } } as ShapeRecord]))
  }

  /** Commit editing. Empty text shapes are removed. */
  stopEditing() {
    const id = this._state.editingId
    if (!id) return
    const s = this.getShape(id)
    let deleted = false
    this.updateState({ editingId: null })
    // A text shape whose `text` is not a string (a file or a peer wrote it) holds no text.
    const body = (s?.props as { text?: unknown } | undefined)?.text
    if (s && s.type === 'text' && !(typeof body === 'string' ? body : '').trim()) {
      // Through deleteShapes so one batch also dissolves a group this leaves with a single member.
      this.deleteShapes([id])
      deleted = true
    } else if (s) {
      try {
        const util = this.getShapeUtil(s)
        const t = util.getText?.(s)
        if (t !== undefined && t !== t.replace(/\s+$/, '') && s.type !== 'text') this.updateShapeText(id, t.replace(/\s+$/, ''))
      } catch {
        // Trimming is a courtesy: a shape whose text cannot be read must still end its edit (history step, state, event) below.
      }
    }
    if (this.history.isOpen) this.history.end()
    const sel = this.root.children?.select
    if (sel?.isActive && sel.current?.id === 'editing_shape') sel.transition('idle')
    this.emitter.emit('edit-end', { id, deleted })
  }

  // ===========================================================================================
  // Tools

  setTool(id: string, info: unknown = {}) {
    if (!this.root.children?.[id]) return
    if (this.isReadonly && !['select', 'hand', 'laser'].includes(id)) return
    if (this._state.editingId) this.stopEditing()
    if (id !== 'select' && this._state.toolId === 'select') this.updateState({ hoveredId: null })
    this.root.transition(id, info)
    this.emitter.emit('tool', { id, path: this.root.activePath })
  }

  getCurrentTool(): StateNode {
    return this.root.current!
  }

  /** @internal Called by StateNode on transitions. */
  _onToolPathChange() {
    if (!this.root?.current) return
    const path = this.root.current.activePath
    const toolId = this.root.current.id
    if (path !== this._state.toolPath || toolId !== this._state.toolId) this.updateState({ toolPath: path, toolId })
  }

  isIn(path: string): boolean {
    return this._state.toolPath === path || this._state.toolPath.startsWith(path + '.')
  }

  toggleToolLock() {
    this.updateState({ toolLocked: !this._state.toolLocked })
  }

  /** After a creation tool finishes: go back to select unless locked. */
  completeCreation(ids: string[], opts: { edit?: boolean } = {}) {
    if (opts.edit && ids[0]) {
      this.startEditing(ids[0])
      return
    }
    if (!this._state.toolLocked) {
      this.setTool('select')
      this.setSelectedIds(ids)
    }
  }

  // ===========================================================================================
  // Input

  markHandled() {
    this.handled = true
  }

  /** Feed a normalized input event. Returns true when the editor consumed it. */
  dispatch(info: EventInfo): boolean {
    if (this.disposed) return false
    this.handled = false
    switch (info.type) {
      case 'pointer':
        this.handlePointer(info)
        break
      case 'wheel':
        this.handleWheel(info)
        break
      case 'keyboard':
        this.handleKeyboard(info)
        break
      case 'pinch':
        this.handlePinch(info)
        break
      default:
        this.root.handleEvent(info)
    }
    this.emitter.emit('event', info)
    return this.handled
  }

  private updateModifiers(info: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const i = this.inputs
    i.shiftKey = info.shiftKey
    i.altKey = info.altKey
    i.ctrlKey = info.ctrlKey
    i.metaKey = info.metaKey
    i.accelKey = this.isApple ? info.metaKey : info.ctrlKey
  }

  private touchCount() {
    let n = 0
    for (const p of this.activePointers.values()) if (p.type === 'touch') n++
    return n
  }

  private handlePointer(info: PointerEventInfo) {
    const i = this.inputs
    // A pointer that is not at a number (a lost touch, a bad synthetic event) would write NaN into the origin, the page point and every
    // shape the gesture moves. A press or a move is dropped; a release still has to end the gesture, so it counts at the last good point.
    if (!Number.isFinite(info.point.x) || !Number.isFinite(info.point.y)) {
      if (info.name === 'pointer_down' || info.name === 'pointer_move') return
      info = { ...info, point: { x: i.currentScreen.x, y: i.currentScreen.y } }
    }
    this.updateModifiers(info)
    i.lastPointer = info
    if (info.pointerType === 'pen' && !this._state.isPenMode) this.updateState({ isPenMode: true })
    const coarse = info.pointerType === 'touch'
    if (coarse !== this._state.isCoarsePointer && info.name === 'pointer_down') this.updateState({ isCoarsePointer: coarse })

    switch (info.name) {
      case 'pointer_down': {
        this.activePointers.set(info.pointerId, { point: info.point, type: info.pointerType })
        this.cancelCameraAnimation()
        if (this._state.followingId) this.updateState({ followingId: null })
        if (info.pointerType === 'touch' && this.touchCount() >= 2) {
          this.beginTouchPinch()
          return
        }
        if (i.isPinching) return
        // A second button or mouse/pen pointer mid-gesture must not rewrite the gesture's origin.
        if (i.isPointing && info.pointerType !== 'touch' && (info.pointerId !== i.pointerId || info.button !== i.button)) {
          // ...unless another pointer's gesture went quiet (its up was lost): then the new press takes over.
          if (info.pointerId === i.pointerId || this.scheduler.now() - this.gestureSeen < STALE_GESTURE_MS) return
          this.root.handleEvent({ type: 'misc', name: 'cancel' })
          this.activePointers.delete(i.pointerId)
          i.isPointing = i.isDragging = false
        }
        this.gestureSeen = this.scheduler.now()
        if (info.pointerType === 'touch' && this._state.isPenMode && !this.isIn('hand')) {
          // Fingers pan when a pen is in use (palm rejection).
          i.isPanning = true
          i.previousScreen = i.currentScreen = info.point
          return
        }
        if (info.button === 1 || (i.isSpaceDown && info.button === 0)) {
          i.isPanning = true
          i.previousScreen = i.currentScreen = info.point
          this.setCursor('grabbing')
          this.markHandled()
          return
        }
        // The back / forward buttons (3, 4) and beyond are not the canvas's: starting a gesture would hold the editor "pointing" until a
        // release that a browser that navigates on them may never send.
        if (info.button > 2) return
        i.pointerType = info.pointerType
        i.pointerId = info.pointerId
        i.button = info.button
        i.pressure = Number.isFinite(info.point.z) ? info.point.z! : 0.5
        i.previousScreen = i.currentScreen = i.originScreen = info.point
        i.previousPage = i.currentPage = i.originPage = this.screenToPage(info.point)
        i.coalesced = []
        if (info.button === 2) {
          this.handleRightClick(info)
          return
        }
        i.isPointing = true
        i.isDragging = false
        this.startTicking()
        if (info.pointerType !== 'mouse') {
          if (this.longPressTimer) this.scheduler.clearTimeout(this.longPressTimer)
          this.longPressTimer = this.scheduler.setTimeout(() => {
            this.longPressTimer = null
            if (!i.isPointing || i.isDragging) return
            const ev: ClickEventInfo = { type: 'click', name: 'long_press', point: i.currentScreen, pointerType: i.pointerType, pointerId: i.pointerId, shiftKey: i.shiftKey, altKey: i.altKey, ctrlKey: i.ctrlKey, metaKey: i.metaKey }
            this.root.handleEvent(ev)
            const shape = this.getShapeAtPoint(i.currentPage)
            this.emitter.emit('contextmenu', { point: i.currentScreen, shapeId: shape?.id ?? null })
          }, LONG_PRESS_MS)
        }
        this.root.handleEvent(info)
        const shape = this.getShapeAtPoint(i.currentPage, { includeLocked: true })
        if (shape) this.emitter.emit('shape:pointerdown', { shape, point: i.currentPage, info })
        this.markHandled()
        return
      }
      case 'pointer_move': {
        if (this.activePointers.has(info.pointerId)) this.activePointers.set(info.pointerId, { point: info.point, type: info.pointerType })
        if (i.isPinching) {
          this.updateTouchPinch()
          return
        }
        if (i.isPanning) {
          const d = Vec.sub(info.point, i.currentScreen)
          i.previousScreen = i.currentScreen
          i.currentScreen = info.point
          this.pan(d.x, d.y)
          return
        }
        if (i.isPointing && info.pointerId !== i.pointerId) return
        if (i.isPointing) this.gestureSeen = this.scheduler.now()
        i.previousScreen = i.currentScreen
        i.previousPage = i.currentPage
        i.currentScreen = info.point
        i.currentPage = this.screenToPage(info.point)
        i.pressure = Number.isFinite(info.point.z) ? info.point.z! : i.pressure
        i.coalesced = (info.coalesced ?? []).map((p) => this.screenToPage(p))
        if (i.isPointing && !i.isDragging && Vec.dist(i.originScreen, i.currentScreen) > DRAG_THRESHOLD[i.pointerType]) {
          i.isDragging = true
          if (this.longPressTimer) {
            this.scheduler.clearTimeout(this.longPressTimer)
            this.longPressTimer = null
          }
        }
        if (!i.isPointing) i.pointerType = info.pointerType
        this.root.handleEvent(info)
        return
      }
      case 'pointer_up':
      case 'pointer_cancel': {
        this.activePointers.delete(info.pointerId)
        if (i.isPinching) {
          if (this.touchCount() === 0) {
            i.isPinching = false
            this.pinch = null
          } else if (this.touchCount() < 2) this.pinch = null
          return
        }
        if (i.isPanning) {
          i.isPanning = false
          this.setCursor(i.isSpaceDown ? 'grab' : 'default')
          this.root.handleEvent({ ...info, name: 'pointer_move' })
          return
        }
        if (info.pointerId !== i.pointerId && i.isPointing) return
        if (this.longPressTimer) {
          this.scheduler.clearTimeout(this.longPressTimer)
          this.longPressTimer = null
        }
        const wasDragging = i.isDragging
        if (!i.isPointing) return
        i.currentScreen = info.point
        i.currentPage = this.screenToPage(info.point)
        try {
          if (info.name === 'pointer_cancel') this.root.handleEvent({ type: 'misc', name: 'cancel' })
          else this.root.handleEvent(info)
        } finally {
          // A throwing tool must not leave the editor stuck in a gesture that can never end.
          i.isPointing = false
          i.isDragging = false
          this.stopTicking()
        }
        if (info.name === 'pointer_cancel') return
        const shape = this.getShapeAtPoint(i.currentPage, { includeLocked: true })
        if (shape) {
          this.emitter.emit('shape:pointerup', { shape, point: i.currentPage, info })
          if (!wasDragging) this.emitter.emit('shape:click', { shape, point: i.currentPage, info })
        }
        // Double click.
        if (!wasDragging) {
          const now = this.scheduler.now()
          const last = this.lastClick
          const tol = i.pointerType === 'touch' ? 24 : 8
          if (last && now - last.time < DOUBLE_CLICK_MS && Vec.dist(last.point, info.point) < tol && last.count === 1) {
            this.lastClick = { time: now, point: info.point, count: 2 }
            const ev: ClickEventInfo = { type: 'click', name: 'double_click', point: info.point, pointerType: i.pointerType, pointerId: info.pointerId, shiftKey: info.shiftKey, altKey: info.altKey, ctrlKey: info.ctrlKey, metaKey: info.metaKey }
            this.root.handleEvent(ev)
            if (shape) this.emitter.emit('shape:dblclick', { shape, point: i.currentPage, info: ev })
          } else this.lastClick = { time: now, point: info.point, count: 1 }
        } else this.lastClick = null
        this.markHandled()
        return
      }
    }
  }

  private handleRightClick(info: PointerEventInfo) {
    const page = this.screenToPage(info.point)
    if (this._state.editingId) this.stopEditing()
    const shape = this.getShapeAtPoint(page, { includeLocked: true })
    if (shape) {
      const ids = this.getSelectionTargetIds(shape)
      if (!ids.every((id) => this.isSelected(id))) this.setSelectedIds(ids)
      this.emitter.emit('shape:contextmenu', { shape, point: page, info })
    } else if (this._state.selectedIds.length) {
      const corners = this.getSelectionCorners()
      if (!corners || !pointInPolygon(page, corners)) this.selectNone()
    }
    const ev: ClickEventInfo = { type: 'click', name: 'right_click', point: info.point, pointerType: info.pointerType, pointerId: info.pointerId, shiftKey: info.shiftKey, altKey: info.altKey, ctrlKey: info.ctrlKey, metaKey: info.metaKey }
    this.root.handleEvent(ev)
  }

  private beginTouchPinch() {
    const i = this.inputs
    // Cancel whatever the first finger started.
    if (i.isPointing) {
      this.root.handleEvent({ type: 'misc', name: 'cancel' })
      i.isPointing = false
      i.isDragging = false
      this.stopTicking()
    }
    if (this.longPressTimer) {
      this.scheduler.clearTimeout(this.longPressTimer)
      this.longPressTimer = null
    }
    i.isPanning = false
    i.isPinching = true
    const pts = [...this.activePointers.values()].filter((p) => p.type === 'touch').slice(0, 2).map((p) => p.point)
    const center = Vec.med(pts[0]!, pts[1]!)
    this.pinch = { dist: Math.max(1, Vec.dist(pts[0]!, pts[1]!)), center, camera: this.camera, page: this.screenToPage(center) }
  }

  private updateTouchPinch() {
    const pts = [...this.activePointers.values()].filter((p) => p.type === 'touch').slice(0, 2).map((p) => p.point)
    if (pts.length < 2) return
    if (!this.pinch) {
      this.beginTouchPinch()
      return
    }
    const center = Vec.med(pts[0]!, pts[1]!)
    const dist = Math.max(1, Vec.dist(pts[0]!, pts[1]!))
    const z = clamp(this.pinch.camera.z * (dist / this.pinch.dist), MIN_ZOOM, MAX_ZOOM)
    this.setCamera({ x: center.x / z - this.pinch.page.x, y: center.y / z - this.pinch.page.y, z })
  }

  private handlePinch(info: PinchEventInfo) {
    this.updateModifiers(info)
    if (info.name === 'pinch_start') {
      this.cancelCameraAnimation()
      this.pinch = { dist: 1, center: info.point, camera: this.camera, page: this.screenToPage(info.point) }
      return
    }
    if (!this.pinch) return
    if (info.name === 'pinch') {
      const z = clamp(this.pinch.camera.z * info.scale, MIN_ZOOM, MAX_ZOOM)
      this.setCamera({ x: info.point.x / z - this.pinch.page.x, y: info.point.y / z - this.pinch.page.y, z })
    } else this.pinch = null
    this.markHandled()
  }

  private handleWheel(info: WheelEventInfo) {
    this.updateModifiers(info)
    this.cancelCameraAnimation()
    if (this._state.followingId) this.updateState({ followingId: null })
    const zoomGesture = info.ctrlKey || info.metaKey || (this._state.wheelBehavior === 'zoom' && !info.shiftKey)
    if (zoomGesture) {
      const dy = clamp(info.delta.y, -60, 60)
      const factor = Math.exp(-dy * (info.ctrlKey && Math.abs(info.delta.y) < 20 ? 0.02 : 0.008))
      this.zoomAt(info.point, this.zoom * factor)
    } else {
      let dx = info.delta.x
      let dy = info.delta.y
      if (info.shiftKey && dx === 0) {
        dx = dy
        dy = 0
      }
      this.pan(-dx, -dy)
    }
    this.markHandled()
    this.root.handleEvent(info)
    // Keep drags under the pointer while the camera moves.
    if (this.inputs.isPointing && this.inputs.lastPointer) {
      this.inputs.currentPage = this.screenToPage(this.inputs.currentScreen)
      this.root.handleEvent({ ...this.inputs.lastPointer, name: 'pointer_move', point: this.inputs.currentScreen })
    }
  }

  private handleKeyboard(info: KeyboardEventInfo) {
    this.updateModifiers(info)
    const i = this.inputs
    const key = (info.key ?? '').toLowerCase()
    if (info.name === 'key_down') i.keys.add(key)
    if (info.name === 'key_up') i.keys.delete(key)
    if (this._state.editingId) {
      // Space held when the edit began (Space, then Enter) and released inside it: nothing else would end the pan mode it started.
      if (info.key === ' ' && info.name === 'key_up' && i.isSpaceDown) {
        i.isSpaceDown = false
        if (!i.isPanning) this.setCursor('default')
      }
      return
    }
    if (info.key === ' ') {
      if (info.name === 'key_down' || info.name === 'key_repeat') {
        if (!i.isSpaceDown) {
          i.isSpaceDown = true
          if (!i.isPointing) this.setCursor('grab')
        }
      } else {
        i.isSpaceDown = false
        if (!i.isPanning) this.setCursor('default')
      }
      this.markHandled()
      return
    }
    if (info.name !== 'key_up') {
      // Modal states (placing line points) see their keys first.
      if (this.root.leaf.captureKeys) {
        this.root.handleEvent(info)
        if (this.handled) return
      }
      if (this.actions.handleKeyboard(info)) {
        this.markHandled()
        return
      }
    }
    this.root.handleEvent(info)
    // Escape with a gesture still marked live after the tool has had its say: a pointer whose release never arrived (a lost
    // touch, a browser that swallowed the up) would otherwise hold the editor "pointing", "panning" or "pinching" forever.
    // Only the editor's own flags are cleared: the tool already handled the Escape, and a second cancel event would leave it.
    if (info.name === 'key_down' && info.key === 'Escape' && (i.isPointing || i.isPanning || i.isPinching)) {
      const panCursor = i.isPanning
      i.isPointing = i.isDragging = i.isPanning = i.isPinching = false
      this.pinch = null
      this.activePointers.clear()
      this.stopTicking()
      if (panCursor && !this.isIn('hand')) this.setCursor('default')
      this.markHandled()
    }
    // Modifier changes affect live drags (Shift to constrain, Alt to duplicate…).
    if (['shift', 'alt', 'control', 'meta'].includes(key) && i.isPointing && i.lastPointer) {
      // The press carries no motion: stale deltas and coalesced samples would replay the last move.
      i.previousScreen = i.currentScreen
      i.previousPage = i.currentPage
      i.coalesced = []
      this.root.handleEvent({ ...i.lastPointer, ...this.modifierSnapshot(), name: 'pointer_move', point: i.currentScreen })
    }
  }

  private modifierSnapshot() {
    const i = this.inputs
    return { shiftKey: i.shiftKey, altKey: i.altKey, ctrlKey: i.ctrlKey, metaKey: i.metaKey }
  }

  /** Cancel the gesture in progress (tools bail out). A window that lost focus uses `interrupt` instead. */
  cancel() {
    this.root.handleEvent({ type: 'misc', name: 'cancel' })
    const i = this.inputs
    const panCursor = i.isPanning || i.isSpaceDown
    i.isPointing = i.isDragging = i.isPanning = i.isPinching = i.isSpaceDown = false
    this.pinch = null
    i.keys.clear()
    this.activePointers.clear()
    this.stopTicking()
    // The grab cursors belonged to the pan that just ended (the hand tool sets its own).
    if (panCursor && !this.isIn('hand')) this.setCursor('default')
  }

  /** Interrupt (window lost focus): finish gestures as they are. */
  interrupt() {
    this.root.handleEvent({ type: 'misc', name: 'interrupt' })
    const i = this.inputs
    const panCursor = i.isPanning || i.isSpaceDown
    i.isPointing = i.isDragging = i.isPanning = i.isSpaceDown = i.isPinching = false
    this.pinch = null
    i.shiftKey = i.altKey = i.ctrlKey = i.metaKey = i.accelKey = false
    i.keys.clear()
    this.activePointers.clear()
    this.stopTicking()
    if (panCursor && !this.isIn('hand')) this.setCursor('default')
  }

  // Ticking (edge scrolling, laser fade)
  startTicking() {
    if (this.tickHandle) return
    this.lastTick = this.scheduler.now()
    const loop = () => {
      const now = this.scheduler.now()
      const elapsed = now - this.lastTick
      this.lastTick = now
      // A throwing tool must not leave a dead handle behind, or ticking never restarts.
      try {
        this.root.handleEvent({ type: 'misc', name: 'tick', elapsed })
        this.fadeLaser(now)
      } catch (err) {
        // Stop instead of repeating the error every frame; the next gesture starts ticking again.
        this.tickHandle = null
        throw err
      }
      if (!this.disposed && (this.inputs.isPointing || this._state.laser.length)) this.tickHandle = this.scheduler.raf(loop)
      else this.tickHandle = null
    }
    this.tickHandle = this.scheduler.raf(loop)
  }

  private stopTicking() {
    if (this._state.laser.length) return
    if (this.tickHandle) this.scheduler.caf(this.tickHandle)
    this.tickHandle = null
  }

  private fadeLaser(now: number) {
    const pts = this._state.laser
    if (!pts.length) return
    const keep = pts.filter((p) => now - p.t < 1100)
    if (keep.length !== pts.length) this.updateState({ laser: keep })
  }

  addLaserPoint(p: VecLike) {
    this.updateState({ laser: [...this._state.laser, { x: p.x, y: p.y, t: this.scheduler.now() }].slice(-200) })
    this.startTicking()
  }

  /** Pan the camera when dragging near the viewport edge. */
  edgeScroll(elapsed: number) {
    const i = this.inputs
    if (!i.isDragging || i.pointerType === 'touch') return
    const { w, h } = this._state.viewport
    const margin = 24
    const speed = 0.7 * Math.min(elapsed, 40)
    let dx = 0
    let dy = 0
    const p = i.currentScreen
    if (p.x < margin) dx = (margin - p.x) / margin
    else if (p.x > w - margin) dx = -(p.x - (w - margin)) / margin
    if (p.y < margin) dy = (margin - p.y) / margin
    else if (p.y > h - margin) dy = -(p.y - (h - margin)) / margin
    if (!dx && !dy) return
    this.pan(clamp(dx, -1, 1) * speed, clamp(dy, -1, 1) * speed)
    i.currentPage = this.screenToPage(i.currentScreen)
    if (i.lastPointer) this.root.handleEvent({ ...i.lastPointer, name: 'pointer_move', point: i.currentScreen })
  }

  // ===========================================================================================
  // Structure operations

  /** Selection units: groups count as one unit. */
  private getUnits(ids: string[]): ShapeRecord[][] {
    const shapes = ids.map((id) => this.getShape(id)).filter((s) => s && !s.locked) as ShapeRecord[]
    const units = new Map<string, ShapeRecord[]>()
    const focused = this._state.focusedGroupId
    for (const s of shapes) {
      let key = s.id
      const fi = focused ? s.groupIds.indexOf(focused) : s.groupIds.length
      const gid = fi > 0 ? s.groupIds[fi - 1] : undefined
      if (gid && ids.length > 1) key = gid
      ;(units.get(key) ?? units.set(key, []).get(key)!).push(s)
    }
    return [...units.values()]
  }

  private moveUnits(moves: { unit: ShapeRecord[]; dx: number; dy: number }[], label: string) {
    this.batch(
      () => {
        const out: ShapeRecord[] = []
        const seen = new Set<string>()
        for (const { unit, dx, dy } of moves) {
          if (!dx && !dy) continue
          for (const s of unit) {
            for (const t of [s, ...this.getDescendants(s.id)]) {
              if (seen.has(t.id)) continue
              seen.add(t.id)
              const cur = this.getShape(t.id)!
              out.push({ ...cur, x: cur.x + dx, y: cur.y + dy })
            }
          }
        }
        this.store.put(out)
      },
      { label },
    )
  }

  alignShapes(ids: string[], how: 'left' | 'center-horizontal' | 'right' | 'top' | 'center-vertical' | 'bottom') {
    if (this.isReadonly) return
    const units = this.getUnits(ids)
    if (units.length < 2) {
      // A single unit inside a frame aligns to its frame.
      const only = units[0]
      const frame = only && only[0] && this.getShapeParentFrame(only[0])
      if (!only || !frame) return
      return this.alignToBox(only, this.getShapePageBounds(frame)!, how)
    }
    const all = this.getShapesPageBounds(units.flat())!
    this.moveUnits(
      units.map((unit) => {
        const b = this.getShapesPageBounds(unit)!
        let dx = 0
        let dy = 0
        if (how === 'left') dx = all.x - b.x
        if (how === 'right') dx = all.x + all.w - (b.x + b.w)
        if (how === 'center-horizontal') dx = all.x + all.w / 2 - (b.x + b.w / 2)
        if (how === 'top') dy = all.y - b.y
        if (how === 'bottom') dy = all.y + all.h - (b.y + b.h)
        if (how === 'center-vertical') dy = all.y + all.h / 2 - (b.y + b.h / 2)
        return { unit, dx, dy }
      }),
      'align',
    )
  }

  private alignToBox(unit: ShapeRecord[], box: BoxLike, how: string) {
    const b = this.getShapesPageBounds(unit)!
    let dx = 0
    let dy = 0
    if (how === 'left') dx = box.x - b.x
    if (how === 'right') dx = box.x + box.w - (b.x + b.w)
    if (how === 'center-horizontal') dx = box.x + box.w / 2 - (b.x + b.w / 2)
    if (how === 'top') dy = box.y - b.y
    if (how === 'bottom') dy = box.y + box.h - (b.y + b.h)
    if (how === 'center-vertical') dy = box.y + box.h / 2 - (b.y + b.h / 2)
    this.moveUnits([{ unit, dx, dy }], 'align')
  }

  distributeShapes(ids: string[], axis: 'horizontal' | 'vertical') {
    if (this.isReadonly) return
    const units = this.getUnits(ids).map((unit) => ({ unit, b: this.getShapesPageBounds(unit)! }))
    if (units.length < 3) return
    const h = axis === 'horizontal'
    units.sort((a, b) => (h ? a.b.x + a.b.w / 2 - (b.b.x + b.b.w / 2) : a.b.y + a.b.h / 2 - (b.b.y + b.b.h / 2)))
    // The true outer extent: a big unit whose center is not last may still reach furthest.
    let lo = Infinity
    let hi = -Infinity
    for (const { b } of units) {
      lo = Math.min(lo, h ? b.x : b.y)
      hi = Math.max(hi, h ? b.x + b.w : b.y + b.h)
    }
    const sizes = units.reduce((acc, u) => acc + (h ? u.b.w : u.b.h), 0)
    const gap = (hi - lo - sizes) / (units.length - 1)
    let cursor = lo
    this.moveUnits(
      units.map(({ unit, b }) => {
        const d = cursor - (h ? b.x : b.y)
        cursor += (h ? b.w : b.h) + gap
        return { unit, dx: h ? d : 0, dy: h ? 0 : d }
      }),
      'distribute',
    )
  }

  stackShapes(ids: string[], axis: 'horizontal' | 'vertical', gap = 16) {
    if (this.isReadonly || !Number.isFinite(gap)) return
    const units = this.getUnits(ids).map((unit) => ({ unit, b: this.getShapesPageBounds(unit)! }))
    if (units.length < 2) return
    const h = axis === 'horizontal'
    units.sort((a, b) => (h ? a.b.x - b.b.x : a.b.y - b.b.y))
    let cursor = h ? units[0]!.b.x : units[0]!.b.y
    this.moveUnits(
      units.map(({ unit, b }) => {
        const d = cursor - (h ? b.x : b.y)
        cursor += (h ? b.w : b.h) + gap
        return { unit, dx: h ? d : 0, dy: h ? 0 : d }
      }),
      'stack',
    )
  }

  flipShapes(ids: string[], direction: 'horizontal' | 'vertical') {
    if (this.isReadonly) return
    const snap = captureTransform(this, ids.filter((id) => !this.getShape(id)?.locked))
    if (!snap) return
    const c = snap.bounds
    const updated = resizeShapes(this, snap, {
      handle: direction === 'horizontal' ? 'right' : 'bottom',
      scaleX: direction === 'horizontal' ? -1 : 1,
      scaleY: direction === 'vertical' ? -1 : 1,
      anchor: Box.center(c),
      isUniform: false,
      isCreating: false,
      fromCenter: true,
    })
    this.batch(() => this.store.put(updated), { label: 'flip' })
  }

  rotateShapesBy(ids: string[], delta: number) {
    if (this.isReadonly || !Number.isFinite(delta)) return
    const snap = captureTransform(this, ids.filter((id) => !this.getShape(id)?.locked))
    if (!snap) return
    this.batch(() => this.store.put(rotateShapes(this, snap, delta)), { label: 'rotate' })
  }

  nudgeShapes(ids: string[], dx: number, dy: number) {
    if (this.isReadonly || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    const shapes = ids.map((id) => this.getShape(id)).filter((s) => s && !s.locked) as ShapeRecord[]
    if (!shapes.length) return
    const all = new Map<string, ShapeRecord>()
    for (const s of shapes) {
      all.set(s.id, s)
      for (const t of this.getDescendants(s.id)) all.set(t.id, t)
    }
    this.batch(() => this.store.put([...all.values()].map((s) => ({ ...s, x: s.x + dx, y: s.y + dy }))), { label: 'nudge', mergeKey: 'nudge' })
  }

  /** Reorder within each parent. */
  private reorder(ids: string[], op: 'front' | 'back' | 'forward' | 'backward') {
    if (this.isReadonly) return
    const byParent = new Map<string, Set<string>>()
    for (const id of ids) {
      const s = this.getShape(id)
      // A locked shape stays where it is in the stack, like it stays where it is on the canvas.
      if (!s || s.locked) continue
      ;(byParent.get(s.parentId) ?? byParent.set(s.parentId, new Set()).get(s.parentId)!).add(id)
    }
    this.batch(
      () => {
        for (const [parentId, moving] of byParent) {
          const siblings = this.getSortedChildren(parentId)
          let order = siblings.slice()
          if (op === 'front') order = [...siblings.filter((s) => !moving.has(s.id)), ...siblings.filter((s) => moving.has(s.id))]
          else if (op === 'back') order = [...siblings.filter((s) => moving.has(s.id)), ...siblings.filter((s) => !moving.has(s.id))]
          else order = this.stepOrder(siblings, moving, op === 'forward')
          this.applyOrder(order, siblings)
        }
      },
      { label: 'reorder' },
    )
  }

  /**
   * The order after one step forward (or backward): each moving shape jumps over the nearest non-moving sibling above (below)
   * it that overlaps it, or over the next one when none does. The non-moving siblings never change order, so every moving
   * shape just lands in the gap after (before) one of them; shapes landing in the same gap keep their relative order.
   */
  private stepOrder(siblings: ShapeRecord[], moving: Set<string>, forward: boolean): ShapeRecord[] {
    const rest: ShapeRecord[] = []
    // Per moving shape (in stack order): how many non-moving shapes sit below it.
    const below: number[] = []
    const movers: ShapeRecord[] = []
    for (const s of siblings) {
      if (moving.has(s.id)) {
        movers.push(s)
        below.push(rest.length)
      } else rest.push(s)
    }
    if (!movers.length || !rest.length) return siblings.slice()
    const boundsOf = (s: ShapeRecord) => this.getShapePageBounds(s)!
    // The rest, found by place: a short look at the neighbors first, then an index for the far ones, so a long run of
    // shapes that do not overlap does not cost a walk to the end for every mover.
    const NEAR = 24
    let index: BoundsIndex | undefined
    const indexOf = new Map<ShapeRecord, number>()
    // First rest index >= from (<= from, going down) that overlaps b, or -1.
    const find = (from: number, b: BoxLike): number => {
      const step = forward ? 1 : -1
      let at = from
      for (let n = 0; n < NEAR && at >= 0 && at < rest.length; n++, at += step) if (Box.collides(boundsOf(rest[at]!), b)) return at
      if (at < 0 || at >= rest.length) return -1
      if (!index) {
        index = new BoundsIndex()
        index.sync(rest, boundsOf)
        rest.forEach((r, i) => indexOf.set(r, i))
      }
      const near = index.query(b).map((r) => indexOf.get(r)!)
      return (forward ? near.find((i) => i >= at) : near.reverse().find((i) => i <= at)) ?? -1
    }
    // gaps[q]: movers landing after rest[q] (forward) or before it (backward), in stack order.
    const gaps = new Map<number, ShapeRecord[]>()
    const stay: ShapeRecord[] = []
    movers.forEach((m, n) => {
      // The nearest non-moving shape above (below) it; none means it is already on top (at the bottom) and stays.
      const j = forward ? below[n]! : below[n]! - 1
      if (j < 0 || j >= rest.length) return void stay.push(m)
      const k = find(j, boundsOf(m))
      const q = k >= 0 ? k : j
      ;(gaps.get(q) ?? gaps.set(q, []).get(q)!).push(m)
    })
    const out: ShapeRecord[] = forward ? [] : stay
    rest.forEach((r, q) => {
      const g = gaps.get(q)
      if (!forward && g) for (const m of g) out.push(m)
      out.push(r)
      if (forward && g) for (const m of g) out.push(m)
    })
    if (forward) for (const m of stay) out.push(m)
    return out
  }

  /** Assign new indexes so `order` holds, touching as few shapes as possible. */
  private applyOrder(order: ShapeRecord[], original: ShapeRecord[]) {
    // Longest run kept: shapes whose relative order didn't change keep their index.
    const pos = new Map(original.map((s, i) => [s.id, i]))
    const keep = new Set<string>()
    // LIS on original positions.
    const seq = order.map((s) => pos.get(s.id)!)
    const tails: number[] = []
    const prev = new Array<number>(seq.length).fill(-1)
    const tailIdx: number[] = []
    for (let i = 0; i < seq.length; i++) {
      let lo = 0
      let hi = tails.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (tails[mid]! < seq[i]!) lo = mid + 1
        else hi = mid
      }
      tails[lo] = seq[i]!
      tailIdx[lo] = i
      prev[i] = lo > 0 ? tailIdx[lo - 1]! : -1
    }
    let k = tailIdx[tails.length - 1] ?? -1
    while (k >= 0) {
      keep.add(order[k]!.id)
      k = prev[k]!
    }
    const out: ShapeRecord[] = []
    let i = 0
    let lastIndex: string | null = null
    while (i < order.length) {
      if (keep.has(order[i]!.id)) {
        lastIndex = order[i]!.index
        i++
        continue
      }
      let j = i
      while (j < order.length && !keep.has(order[j]!.id)) j++
      const upper = j < order.length ? order[j]!.index : null
      const keys = indicesBetween(lastIndex, upper, j - i)
      for (let t = i; t < j; t++) {
        out.push({ ...order[t]!, index: keys[t - i]! })
        lastIndex = keys[t - i]!
      }
      i = j
    }
    this.store.put(out)
  }

  bringToFront(ids = this._state.selectedIds) {
    this.reorder(ids, 'front')
  }
  sendToBack(ids = this._state.selectedIds) {
    this.reorder(ids, 'back')
  }
  bringForward(ids = this._state.selectedIds) {
    this.reorder(ids, 'forward')
  }
  sendBackward(ids = this._state.selectedIds) {
    this.reorder(ids, 'backward')
  }

  /** Move a shape to a position in its parent's child list (layers drag). */
  moveShapeToIndex(id: string, targetParentId: string, position: number) {
    const s = this.getShape(id)
    if (!s || this.isReadonly || !Number.isFinite(position)) return
    this.batch(
      () => {
        if (s.parentId !== targetParentId) this.reparentShapes([id], targetParentId)
        // The move into the target was refused (missing target, or a cycle): leave the order alone.
        if (this.getShape(id)!.parentId !== targetParentId) return
        const siblings = this.getSortedChildren(targetParentId).filter((x) => x.id !== id)
        // A fractional position would index between siblings and fall back to the bottom of the stack.
        const p = Math.round(clamp(position, 0, siblings.length))
        const index = indexBetween(siblings[p - 1]?.index ?? null, siblings[p]?.index ?? null)
        this.store.put([{ ...this.getShape(id)!, index }])
      },
      { label: 'reorder' },
    )
  }

  groupShapes(ids = this._state.selectedIds): string | null {
    if (this.isReadonly) return null
    const shapes = Array.from(new Set(ids))
      .map((id) => this.getShape(id))
      // A group lives on one page (the one being shown): shapes from another page are left out.
      .filter((s) => s && !s.locked && s.pageId === this._state.currentPageId) as ShapeRecord[]
    if (shapes.length < 2) return null
    const gid = createId('group')
    const focused = this._state.focusedGroupId
    this.batch(
      () => {
        const updated = shapes.map((s) => {
          const fi = focused ? s.groupIds.indexOf(focused) : -1
          const groupIds = fi >= 0 ? [...s.groupIds.slice(0, fi), gid, ...s.groupIds.slice(fi)] : [...s.groupIds, gid]
          return { ...s, groupIds }
        })
        this.store.put(updated)
        // Make the group contiguous in z-order at the topmost member's position.
        const byParent = new Map<string, ShapeRecord[]>()
        for (const s of updated) (byParent.get(s.parentId) ?? byParent.set(s.parentId, []).get(s.parentId)!).push(s)
        for (const [parentId, members] of byParent) {
          const siblings = this.getSortedChildren(parentId)
          const memberIds = new Set(members.map((m) => m.id))
          let topIdx = -1
          for (let i = 0; i < siblings.length; i++) if (memberIds.has(siblings[i]!.id)) topIdx = i
          const before = siblings.slice(0, topIdx + 1).filter((s) => !memberIds.has(s.id))
          const after = siblings.slice(topIdx + 1)
          const inOrder = siblings.filter((s) => memberIds.has(s.id))
          this.applyOrder([...before, ...inOrder, ...after], siblings)
        }
      },
      { label: 'group' },
    )
    this.setSelectedIds(shapes.map((s) => s.id))
    this.announce('Grouped')
    return gid
  }

  ungroupShapes(ids = this._state.selectedIds) {
    if (this.isReadonly) return
    const shapes = ids.map((id) => this.getShape(id)).filter(Boolean) as ShapeRecord[]
    const focused = this._state.focusedGroupId
    const removeIds = new Set<string>()
    for (const s of shapes) {
      const fi = focused ? s.groupIds.indexOf(focused) : s.groupIds.length
      const gid = s.groupIds[fi - 1]
      if (gid) removeIds.add(gid)
    }
    if (!removeIds.size) return
    this.batch(
      () =>
        this.store.put(
          this.getCurrentPageShapes()
            .filter((s) => s.groupIds.some((g) => removeIds.has(g)))
            .map((s) => ({ ...s, groupIds: s.groupIds.filter((g) => !removeIds.has(g)) })),
        ),
      { label: 'ungroup' },
    )
    this.announce('Ungrouped')
  }

  toggleLock(ids = this._state.selectedIds) {
    const shapes = ids.map((id) => this.getShape(id)).filter(Boolean) as ShapeRecord[]
    if (!shapes.length || this.isReadonly) return
    const lock = !shapes.every((s) => s.locked)
    this.batch(() => this.store.put(shapes.map((s) => ({ ...s, locked: lock }))), { label: lock ? 'lock' : 'unlock' })
    this.announce(lock ? 'Locked' : 'Unlocked')
  }

  toggleHidden(ids = this._state.selectedIds) {
    const shapes = ids.map((id) => this.getShape(id)).filter(Boolean) as ShapeRecord[]
    if (!shapes.length || this.isReadonly) return
    const hide = !shapes.every((s) => s.hidden)
    this.batch(() => this.store.put(shapes.map((s) => ({ ...s, hidden: hide }))), { label: hide ? 'hide' : 'show' })
    if (hide) this.removeFromSelection(shapes.map((s) => s.id))
  }

  renameShape(id: string, name: string) {
    const s = this.getShape(id)
    if (!s || this.isReadonly) return
    if (s.type === 'frame') this.updateShape({ id, props: { name } })
    else {
      // An empty name removes the key: a key holding `undefined` differs from none, so clearing a name that was never set made an undo step.
      const meta = { ...s.meta }
      if (name) meta.name = name
      else delete meta.name
      this.batch(() => this.store.put([{ ...s, meta }]), { label: 'rename' })
    }
  }

  /** Select the next/previous shape in paint order (Tab / Shift+Tab). */
  selectAdjacent(dir: 1 | -1) {
    const shapes = this.getCurrentPageShapes().filter((s) => !s.hidden && s.parentId === s.pageId)
    if (!shapes.length) return
    const sel = this.getOnlySelectedShape()
    let idx = sel ? shapes.findIndex((s) => s.id === sel.id) : -1
    idx = idx === -1 ? (dir === 1 ? 0 : shapes.length - 1) : (idx + dir + shapes.length) % shapes.length
    const target = shapes[idx]!
    this.setSelectedIds([target.id])
    const b = this.getShapePageBounds(target)!
    if (!Box.contains(this.getViewportPageBounds(), b)) this.centerOnPoint(Box.center(b), { animate: true })
  }

  // ===========================================================================================
  // Content (clipboard, duplicate, export)

  getContent(ids: string[], pageId = this._state.currentPageId): CanvasFlowContent | null {
    const set = new Set<string>()
    for (const id of ids) {
      const s = this.getShape(id)
      if (!s || s.pageId !== pageId) continue
      set.add(id)
      for (const d of this.getDescendants(id)) set.add(d.id)
    }
    if (!set.size) return null
    // Keep paint order.
    const order = collectTree(this.childIndex().map, pageId).filter((s) => set.has(s.id))
    const bindings = Array.from(this.store.ofType<BindingRecord>('binding').values()).filter((b) => set.has(b.fromId) && set.has(b.toId))
    // Images name their picture (`assetId`), spec shapes the asset that holds their spec (`specId`): both travel with the content, or a
    // paste into another document would show a placeholder.
    const assetIds = new Set<string>()
    for (const s of order) {
      const p = s.props as { assetId?: unknown; specId?: unknown }
      if (typeof p.assetId === 'string' && p.assetId) assetIds.add(p.assetId)
      if (typeof p.specId === 'string' && p.specId) assetIds.add(p.specId)
    }
    const assets = [...assetIds].map((id) => this.getAsset(id)).filter(Boolean) as AssetRecord[]
    return { version: CONTENT_VERSION, kind: 'canvasflow/content', shapes: order, bindings, assets }
  }

  /** Insert content. Returns new shape ids. */
  putContent(
    content: CanvasFlowContent,
    opts: { point?: VecLike; offset?: VecLike; select?: boolean; pageId?: string; preservePosition?: boolean; parentId?: string } = {},
  ): string[] {
    // Content can come from outside (a clipboard, a file): anything that is not a list of shapes pastes nothing.
    if (this.isReadonly || !Array.isArray(content?.shapes) || !content.shapes.length) return []
    const pageId = opts.pageId ?? this._state.currentPageId
    // A page that does not exist would leave the pasted shapes on no page at all.
    if (this.store.get(pageId)?.typeName !== 'page') return []
    const { shapes, bindings } = remapContent(content, pageId)
    // Every entry was malformed: nothing to insert, so selection, assets and history stay as they are.
    if (!shapes.length) return []
    // Pasted props may be malformed: fill what is missing from the shape's defaults (types without a util are kept as they are).
    for (const s of shapes) {
      const util = this.utils.get(s.type)
      if (util) s.props = util.sanitizeProps(fillShapeProps(s.props, util.getDefaultProps() as Record<string, unknown>) as typeof s.props)
    }
    const known = shapes
    const knownIds = new Set(known.map((s) => s.id))
    // `parentId` (a frame) takes the pasted top-level shapes; nested shapes keep their pasted parents.
    // Coordinates are page coordinates at every level, so no position conversion is needed. A parent that
    // is missing or on another page is ignored and the shapes land on the page.
    const parent = opts.parentId ? this.getShape(opts.parentId) : undefined
    const parentId = parent && parent.pageId === pageId && this.getShapeUtil(parent).isContainer(parent) ? parent.id : pageId
    for (const s of known) if (s.parentId === pageId || !knownIds.has(s.parentId)) s.parentId = parentId
    // A group needs two members: copying part of a group must not leave a group of one.
    const members = new Map<string, number>()
    for (const s of known) for (const g of s.groupIds) members.set(g, (members.get(g) ?? 0) + 1)
    for (const s of known) if (s.groupIds.some((g) => members.get(g)! < 2)) s.groupIds = s.groupIds.filter((g) => members.get(g)! >= 2)
    const bounds = Box.union(
      known.map((s) => {
        // Through getShapeGeometry: a shape with props of the wrong kind becomes a plain box here instead of failing the whole paste.
        const geo = this.getShapeGeometry(s as ShapeRecord)
        return Box.fromPoints(Mat.applyToPoints(this.getShapePageTransform(s), Box.corners(geo.bounds)))
      }),
    )
    let dx = 0
    let dy = 0
    if (bounds && !opts.preservePosition) {
      if (opts.point) {
        dx = opts.point.x - (bounds.x + bounds.w / 2)
        dy = opts.point.y - (bounds.y + bounds.h / 2)
      } else if (opts.offset) {
        dx = opts.offset.x
        dy = opts.offset.y
      } else {
        const vp = this.getViewportPageBounds()
        if (!Box.collides(vp, bounds)) {
          dx = vp.x + vp.w / 2 - (bounds.x + bounds.w / 2)
          dy = vp.y + vp.h / 2 - (bounds.y + bounds.h / 2)
        }
      }
    }
    // A NaN or infinite point/offset must not write non-finite coordinates into the document.
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) dx = dy = 0
    const ids: string[] = []
    this.batch(
      () => {
        for (const a of cleanAssets(content.assets)) if (!this.store.has(a.id)) this.store.put([a])
        // New indexes on top of each parent, preserving relative order.
        const byParent = new Map<string, ShapeRecord[]>()
        for (const s of known) (byParent.get(s.parentId) ?? byParent.set(s.parentId, []).get(s.parentId)!).push(s)
        for (const [parentId, list] of byParent) {
          const top = knownIds.has(parentId) ? null : this.lastChildIndex(parentId)
          const keys = indicesBetween(top, null, list.length)
          list.forEach((s, i) => (s.index = keys[i]!))
        }
        // Side effects are off for this write, so the guard on positions and prop numbers is applied here (an offset can push a position over the limit).
        const records = known.map((s) => this.withFiniteProps(withFiniteBase({ ...s, x: s.x + dx, y: s.y + dy } as ShapeRecord)))
        this.store.withoutSideEffects(() => this.store.put(records))
        this.store.put(bindings.filter((b) => knownIds.has(b.fromId) && knownIds.has(b.toId)))
        // A loop, not push(...ids): a paste of a hundred thousand shapes would overflow the call stack as arguments.
        for (const r of records) ids.push(r.id)
      },
      { label: 'paste' },
    )
    if (opts.select !== false) {
      const made = new Set(ids)
      const roots = ids.filter((id) => {
        const s = this.getShape(id)
        return s && !made.has(s.parentId)
      })
      this.setSelectedIds(roots)
    }
    return ids
  }

  /** Internal clipboard (hosts mirror it to the system clipboard via the "copy" event). */
  clipboard: CanvasFlowContent | null = null

  copy(ids = this._state.selectedIds): CanvasFlowContent | null {
    const content = this.getContent(ids)
    if (!content) return null
    this.clipboard = content
    this.emitter.emit('copy', { content, cut: false })
    return content
  }

  cut(ids = this._state.selectedIds) {
    if (this.isReadonly) return
    // Locked shapes are neither copied nor removed, so a paste cannot duplicate what stays behind.
    const movable = ids.filter((id) => !this.getShape(id)?.locked)
    const content = this.getContent(movable)
    if (!content) return
    this.clipboard = content
    this.emitter.emit('copy', { content, cut: true })
    this.deleteShapes(movable)
  }

  /** Paste content (defaults to the internal clipboard) at a page point or in place. */
  paste(content: CanvasFlowContent | null = this.clipboard, point?: VecLike): string[] {
    if (!content) return []
    const same = content === this.clipboard && content.shapes.every((s) => this.store.has(s.id))
    return this.putContent(content, point ? { point } : same ? { offset: { x: 16, y: 16 } } : {})
  }

  duplicateShapes(ids = this._state.selectedIds): string[] {
    if (this.isReadonly || !ids.length) return []
    let offset = { x: 16, y: 16 }
    const idSet = new Set(ids)
    const last = this.lastDuplicate
    if (last && last.newIds.length === ids.length && last.newIds.every((id) => idSet.has(id))) {
      // Repeat the offset the user gave the previous duplicate (Figma-style step & repeat).
      const s = this.getShape(last.newIds[0]!)
      const p = last.positions.get(last.newIds[0]!)
      if (s && p) offset = { x: s.x - p.x, y: s.y - p.y }
    }
    const content = this.getContent(ids)
    if (!content) return []
    // Copies stay in the frame their originals share (shapes from different parents land on the page).
    const inContent = new Set(content.shapes.map((s) => s.id))
    const parents = new Set(content.shapes.filter((s) => !inContent.has(s.parentId)).map((s) => s.parentId))
    const sharedParent = parents.size === 1 ? [...parents][0] : undefined
    const newIds = this.putContent(content, { offset, select: true, parentId: sharedParent && this.getShape(sharedParent) ? sharedParent : undefined })
    const roots = this._state.selectedIds
    this.lastDuplicate = {
      sourceIds: ids,
      newIds: roots,
      offset,
      positions: new Map(roots.map((id) => [id, { x: this.getShape(id)!.x - offset.x, y: this.getShape(id)!.y - offset.y }])),
    }
    return newIds
  }

  // ===========================================================================================
  // Snapshot

  getSnapshot(): CanvasFlowSnapshot {
    // A document opened from a newer build keeps that build's version on re-save (see migrateSnapshot).
    return { schemaVersion: Math.max(SCHEMA_VERSION, this.loadedSchemaVersion), records: this.store.serialize() as AnyRecord[] }
  }

  /** Schema version of the last loaded snapshot when it came from a newer build (else 0). */
  private loadedSchemaVersion = 0

  /**
   * Replace the whole document (history is cleared, selection reset). Older snapshots are migrated. A snapshot from a NEWER
   * build is kept as it is and opens read-only with a warning toast (`isFromNewerVersion` is true); saving it again keeps its
   * version, so an older build never downgrades it. Loading a snapshot that is not newer restores the read-only setting from before.
   */
  loadSnapshot(snapshot: CanvasFlowSnapshot) {
    const migrated = migrateSnapshot(snapshot)
    this.loadedSchemaVersion = migrated.schemaVersion > SCHEMA_VERSION ? migrated.schemaVersion : 0
    const newer = this.loadedSchemaVersion > 0
    if (!newer && this.newerLock) this.setReadonly(this.newerLock.was)
    // Unknown shape types are kept (rendered as placeholders) so nobody's data is ever dropped.
    const records: AnyRecord[] = []
    for (const r of migrated.records) {
      if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !isShallow(r)) continue
      // The editor reads the document under one id, and a record of any other kind under that id would take its place.
      if ((r.typeName === 'document') !== (r.id === DOCUMENT_ID)) continue
      // Pages, bindings, assets and the document get the fields the app reads (a page without a name, a grid that is a string).
      const clean = r.typeName === 'shape' ? this.cleanShape(r as ShapeRecord) : sanitizeRemoteRecord(r)
      if (clean) records.push(clean)
    }
    if (!records.some((r) => r.typeName === 'document')) records.unshift(DEFAULT_DOCUMENT)
    if (!records.some((r) => r.typeName === 'page'))
      records.push(blankPage(createId('page'), 'Page 1', indexBetween(null, null)))
    this.stopEditing()
    // A drag, draw or resize under way belongs to the document being replaced: end it first, or the tool keeps writing into the new
    // one (its undo step was just cleared, so every frame would become a step of its own) and Escape could no longer revert it.
    if (this.inputs.isPointing || this.history.isOpen) this.cancel()
    this.store.load(records)
    this.history.clear()
    const pages = this.getPages()
    if (!this.store.has(this._state.currentPageId)) {
      this.updateState({ currentPageId: pages[0]!.id, selectedIds: [], focusedGroupId: null })
    } else this.setSelectedIds([])
    // Ids from the old document mean nothing in the new one.
    if (this._state.hoveredId || this._state.focusedGroupId || this._state.erasingIds.length) this.updateState({ hoveredId: null, focusedGroupId: null, erasingIds: [] })
    this.updateState({ isEmpty: this.getCurrentPageShapes().length === 0 })
    // This build cannot tell what a newer one changed, and an edit would be saved under the newer version's label, so a newer
    // build would trust records it never migrated. Open it for viewing; `setReadonly(false)` still lets an app opt in to editing.
    if (newer) {
      const was = this.newerLock ? this.newerLock.was : this._state.readonly
      this.setReadonly(true)
      this.newerLock = { was }
      this.emit('toast', { message: 'This board was made with a newer version, so it is open for viewing only', kind: 'warning' })
    }
  }

  /** Set while the editor is read-only because a newer board was loaded; remembers the setting to go back to. A later `setReadonly` call drops it. */
  private newerLock: { was: boolean } | null = null

  /** True when the loaded document came from a newer build than this one (it opens read-only). */
  get isFromNewerVersion() {
    return this.loadedSchemaVersion > 0
  }

  /** Clear the current page (undoable). */
  clearPage() {
    if (this.isReadonly) return
    // Locked shapes are protected here as in every other delete: they stay, and the toast says so.
    const all = this.getCurrentPageShapes()
    const ids = all.filter((s) => !s.locked).map((s) => s.id)
    if (!ids.length) return
    this.deleteShapes(ids)
    const kept = all.filter((s) => s.locked).length
    this.emitter.emit('toast', { message: kept ? `Canvas cleared, ${kept} locked ${kept === 1 ? 'shape' : 'shapes'} kept` : 'Canvas cleared', undoable: true })
  }
}
