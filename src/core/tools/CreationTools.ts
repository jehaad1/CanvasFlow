import { StateNode } from '../editor/StateNode'
import type { StateNodeConstructor } from '../editor/StateNode'
import type { KeyboardEventInfo, PointerEventInfo } from '../editor/types'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { GeoKind } from '../shapes/GeoShape'
import type { ShapeRecord } from '../store/records'
import { getBindingCandidate } from '../editor/arrows'
import { LINE_HEIGHT } from '../styles'
import { NOTE_SIZE } from '../shapes/NoteShape'

/** Escape in any creation tool goes back to select. */
abstract class CreationIdle extends StateNode {
  static override id = 'idle'
  cursor: 'cross' | 'text' = 'cross'

  override onEnter() {
    this.editor.setCursor(this.cursor)
  }

  override onPointerMove() {
    if (!this.editor.inputs.isSpaceDown) this.editor.setCursor(this.cursor)
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.editor.setTool('select')
      this.editor.markHandled()
    }
  }

  override onCancel() {
    this.editor.setTool('select')
  }
}

/** The press before a drag or click is decided: Escape, a cancel or a blur drops back to idle. */
abstract class CreationPointing extends StateNode {
  static override id = 'pointing'

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.parent!.transition('idle')
      this.editor.markHandled()
    }
  }

  override onCancel() {
    this.parent!.transition('idle')
  }

  override onInterrupt() {
    this.parent!.transition('idle')
  }
}

// ---------------------------------------------------------------------------------------------
// Box shapes (geo, frame): click for default size, drag to size via select.resizing.

const DEFAULT_SIZES: Partial<Record<GeoKind, [number, number]>> = {
  ellipse: [120, 120],
  diamond: [140, 140],
  triangle: [140, 120],
  star: [140, 140],
  pentagon: [140, 140],
  hexagon: [150, 130],
  octagon: [140, 140],
  heart: [140, 130],
  cloud: [180, 120],
  'check-box': [48, 48],
  'x-box': [48, 48],
}

export interface BoxToolConfig {
  id: string
  shapeType: string
  props?: Record<string, unknown>
  /** Computed props at creation time (e.g. ensure a spec asset exists). */
  getProps?: (editor: import('../editor/Editor').Editor) => Record<string, unknown>
  defaultSize: [number, number]
}

export function createBoxTool(cfg: BoxToolConfig): StateNodeConstructor {
  class Idle extends CreationIdle {
    static override id = 'idle'
    override onPointerDown(info: PointerEventInfo) {
      if (info.button !== 0) return
      this.parent!.transition('pointing')
    }
  }

  class Pointing extends CreationPointing {
    static override id = 'pointing'

    override onPointerMove() {
      const e = this.editor
      if (!e.inputs.isDragging) return
      const o = e.inputs.originPage
      const snapped = e.state.gridSnap ? Vec.snapToGrid(o, e.getDocument().gridSize) : o
      e.history.begin('create')
      const id = e.createShape({ type: cfg.shapeType, x: snapped.x, y: snapped.y, props: { ...cfg.props, ...cfg.getProps?.(e), w: 0.01, h: 0.01 } })
      e.setSelectedIds([id])
      e.setTool('select')
      e.root.children!.select!.transition('resizing', { handle: 'bottom_right', isCreating: true, creationToolId: cfg.id })
      e.history.end()
    }

    override onPointerUp() {
      const e = this.editor
      const p = e.inputs.currentPage
      const [w, h] = cfg.defaultSize
      // Creating and dropping into the frame under the point is one undo step.
      const id = e.batch(
        () => {
          const created = e.createShape({ type: cfg.shapeType, x: p.x - w / 2, y: p.y - h / 2, props: { ...cfg.props, ...cfg.getProps?.(e), w, h } })
          e.updateFrameMembership([created])
          return created
        },
        { label: 'create' },
      )
      this.parent!.transition('idle')
      e.completeCreation([id])
    }
  }

  return class BoxTool extends StateNode {
    static override id = cfg.id
    static override initial = 'idle'
    static override children = () => [Idle, Pointing]
    readonly geo = cfg.shapeType === 'geo' ? (cfg.props?.geo as string) : undefined
  }
}

export function createGeoTool(id: string, geo: GeoKind): StateNodeConstructor {
  return createBoxTool({ id, shapeType: 'geo', props: { geo }, defaultSize: DEFAULT_SIZES[geo] ?? [160, 100] })
}

export const FrameTool = /* @__PURE__ */ createBoxTool({ id: 'frame', shapeType: 'frame', defaultSize: [320, 240] })

export const GEO_TOOLS: [string, GeoKind][] = [
  ['rectangle', 'rectangle'],
  ['ellipse', 'ellipse'],
  ['diamond', 'diamond'],
  ['triangle', 'triangle'],
  ['pentagon', 'pentagon'],
  ['hexagon', 'hexagon'],
  ['octagon', 'octagon'],
  ['star', 'star'],
  ['parallelogram', 'parallelogram'],
  ['trapezoid', 'trapezoid'],
  ['arrow-right', 'arrow-right'],
  ['arrow-left', 'arrow-left'],
  ['arrow-up', 'arrow-up'],
  ['arrow-down', 'arrow-down'],
  ['cloud', 'cloud'],
  ['heart', 'heart'],
  ['check-box', 'check-box'],
  ['x-box', 'x-box'],
]

// ---------------------------------------------------------------------------------------------
// Line & arrow.
//   Drag: two points, then hands over to select.dragging_handle (keeps editing the end).
//   Click: starts a multi-point path. Each click adds a point; finish with double-click, Enter,
//   Escape, or by clicking the last point again. Shift snaps to 15° steps, Backspace removes the
//   last point, an arrow ending on a shape finishes by itself.

const DOUBLE_CLICK_MS = 450

function createLinearTool(id: 'line' | 'arrow'): StateNodeConstructor {
  class Idle extends CreationIdle {
    static override id = 'idle'
    override onPointerDown(info: PointerEventInfo) {
      if (info.button !== 0) return
      const e = this.editor
      // Shift-click extends the selected line or arrow with a new point.
      const only = e.getOnlySelectedShape()
      if (info.shiftKey && only?.type === id && !only.locked && !(only.props as { closed?: boolean }).closed) {
        const local = e.pageToLocal(only, e.inputs.currentPage)
        e.history.begin('add point')
        let handleId: string
        if (id === 'line') {
          const pts = (only.props as { points: VecLike[] }).points
          e.updateShape({ id: only.id, props: { points: [...pts, local] } } as never)
          handleId = `v${pts.length}`
        } else {
          const props = only.props as { end: VecLike; mid?: VecLike[]; arrowKind: string }
          if (props.arrowKind === 'elbow') {
            e.history.bail()
            return
          }
          e.unbindArrow(only.id, 'end')
          e.updateShape({ id: only.id, props: { mid: [...(props.mid ?? []), props.end], end: local } } as never)
          handleId = 'end'
        }
        e.setTool('select')
        e.root.children!.select!.transition('dragging_handle', {
          shapeId: only.id,
          handle: { id: handleId, type: 'vertex', x: local.x, y: local.y, canSnap: true, canBind: id === 'arrow' },
          isCreating: false,
          creationToolId: id,
        })
        e.history.end()
        return
      }
      this.parent!.transition('pointing')
    }
  }

  const create = (e: import('../editor/Editor').Editor, o: VecLike): string => {
    e.history.begin('create')
    let shapeId: string
    if (id === 'arrow') {
      shapeId = e.createShape({ type: 'arrow', x: o.x, y: o.y, props: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, mid: [] } })
      if (!e.inputs.accelKey) {
        const cand = getBindingCandidate(e, e.inputs.originPage, shapeId)
        if (cand) e.bindArrow(shapeId, 'start', cand.target.id, cand.anchor, cand.isPrecise)
      }
    } else {
      shapeId = e.createShape({ type: 'line', x: o.x, y: o.y, props: { points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } })
    }
    e.setSelectedIds([shapeId])
    return shapeId
  }

  class Pointing extends CreationPointing {
    static override id = 'pointing'

    override onPointerMove() {
      const e = this.editor
      if (!e.inputs.isDragging) return
      let o = e.inputs.originPage
      if (e.state.gridSnap) o = Vec.snapToGrid(o, e.getDocument().gridSize)
      const shapeId = create(e, o)
      e.setTool('select')
      const handle = id === 'arrow' ? { id: 'end', type: 'vertex' as const, x: 1, y: 1, canBind: true, canSnap: true } : { id: 'v1', type: 'vertex' as const, x: 1, y: 1, canSnap: true }
      e.root.children!.select!.transition('dragging_handle', { shapeId, handle, isCreating: true, creationToolId: id })
      e.history.end()
    }

    override onPointerUp() {
      this.parent!.transition('placing')
    }
  }

  class Placing extends StateNode {
    static override id = 'placing'
    override captureKeys = true
    private shapeId = ''
    private origin: VecLike = { x: 0, y: 0 }
    /** Fixed points, page space. The last path point (under the cursor) is not in here. */
    private fixed: VecLike[] = []
    private lastFixedAt = 0
    private bindingTarget: string | null = null

    override onEnter() {
      const e = this.editor
      let o = e.inputs.originPage
      if (e.state.gridSnap) o = Vec.snapToGrid(o, e.getDocument().gridSize)
      this.done = false
      this.origin = o
      this.fixed = [o]
      this.shapeId = create(e, o)
      this.lastFixedAt = e.scheduler.now()
      e.setCursor('cross')
      this.follow()
    }

    /** The point under the cursor, constrained and snapped. */
    private cursorPoint(): VecLike {
      const e = this.editor
      let p = e.inputs.currentPage
      this.bindingTarget = null
      if (e.inputs.shiftKey) return Vec.snapDirection(this.fixed[this.fixed.length - 1]!, p, Math.PI / 12)
      if (id === 'arrow' && !e.inputs.accelKey) {
        const cand = getBindingCandidate(e, p, this.shapeId)
        if (cand) {
          this.bindingTarget = cand.target.id
          e.bindArrow(this.shapeId, 'end', cand.target.id, cand.anchor, cand.isPrecise)
          if (cand.isPrecise) {
            const b = e.getShapeGeometry(cand.target).bodyBounds
            return e.localToPage(cand.target, { x: b.x + cand.anchor.x * b.w, y: b.y + cand.anchor.y * b.h })
          }
          return p
        }
      }
      const snap = e.state.objectSnap !== e.inputs.accelKey
      if (snap || e.state.gridSnap) {
        const r = e.snaps.snapPoint(p, [this.shapeId], { objects: snap, grid: e.state.gridSnap })
        e.updateState({ snapLines: r.lines })
        p = r.point
      } else e.updateState({ snapLines: [] })
      return p
    }

    /** Writes the fixed points plus the cursor point into the shape. */
    private follow(cursor: VecLike = this.cursorPoint()) {
      const e = this.editor
      if (!this.bindingTarget && id === 'arrow') e.unbindArrow(this.shapeId, 'end')
      const local = [...this.fixed, cursor].map((p) => ({ x: p.x - this.origin.x, y: p.y - this.origin.y }))
      if (id === 'arrow') {
        const end = local[local.length - 1]!
        e.updateShape({ id: this.shapeId, props: { start: local[0]!, mid: local.slice(1, -1), end } } as never)
      } else e.updateShape({ id: this.shapeId, props: { points: local } } as never)
      e.updateState({ bindingTargetId: this.bindingTarget })
    }

    /**
     * The shape being placed is gone (an undo took it back, a peer deleted it): there is nothing left to extend, so the path
     * ends here instead of collecting clicks that draw into a void. An undo has closed the history step already; a peer's
     * delete has not, so a step still open is rolled back here (leaving it open would fold every later edit into it).
     */
    private vanished(): boolean {
      if (this.done || this.editor.getShape(this.shapeId)) return false
      this.done = true
      this.editor.history.bail()
      this.parent!.transition('idle')
      return true
    }

    override onPointerMove() {
      if (this.vanished()) return
      this.follow()
    }

    override onPointerDown(info: PointerEventInfo) {
      if (info.button !== 0 || this.vanished()) return
      const e = this.editor
      const cursor = this.cursorPoint()
      const last = this.fixed[this.fixed.length - 1]!
      const tol = (info.pointerType === 'touch' ? 24 : 8) / e.zoom
      const now = e.scheduler.now()
      if (Vec.dist(cursor, last) < tol) {
        // A quick second click is a double-click (handled there); a slow one on the last point finishes.
        if (now - this.lastFixedAt > DOUBLE_CLICK_MS) this.finish(false)
        return
      }
      this.fixed.push(cursor)
      this.lastFixedAt = now
      // An arrow that lands on a shape is done.
      if (this.bindingTarget) this.finish(true)
      else this.follow(cursor)
    }

    override onDoubleClick() {
      if (this.vanished()) return
      this.finish(false)
    }

    override onKeyDown(info: KeyboardEventInfo) {
      const e = this.editor
      if (['Enter', 'Escape', 'Backspace', 'Delete'].includes(info.key) && this.vanished()) {
        e.markHandled()
        return
      }
      if (info.key === 'Enter' || info.key === 'Escape') {
        this.finish(false)
        e.markHandled()
      } else if (info.key === 'Backspace' || info.key === 'Delete') {
        // Removes the last point; with only the first one left it backs out of the shape.
        if (this.fixed.length > 1) {
          this.fixed.pop()
          this.follow()
        } else this.finish(false)
        e.markHandled()
      }
    }

    override onCancel() {
      this.finish(false)
    }

    override onExit() {
      this.commit(false)
      this.editor.updateState({ snapLines: [], bindingTargetId: null })
    }

    private done = false

    /**
     * Writes the final path (the fixed points only: whatever was under the cursor is dropped) and closes
     * the history step. `endBound`: the last point was placed on a shape and keeps its binding.
     */
    private commit(endBound: boolean) {
      if (this.done) return
      this.done = true
      const e = this.editor
      if (this.fixed.length < 2) {
        // Nothing drawn: no trace in history.
        e.history.bail()
        return
      }
      if (id === 'arrow' && !endBound) e.unbindArrow(this.shapeId, 'end')
      const local = this.fixed.map((p) => ({ x: p.x - this.origin.x, y: p.y - this.origin.y }))
      if (id === 'arrow') e.updateShape({ id: this.shapeId, props: { start: local[0]!, mid: local.slice(1, -1), end: local[local.length - 1]! } } as never)
      else e.updateShape({ id: this.shapeId, props: { points: local } } as never)
      // Like every other creation: a path drawn inside a frame joins it, in the same undo step.
      e.updateFrameMembership([this.shapeId])
      e.history.end()
      e.setSelectedIds([this.shapeId])
    }

    private finish(endBound: boolean) {
      const e = this.editor
      this.commit(endBound)
      this.parent!.transition('idle')
      if (!e.state.toolLocked) e.setTool('select')
    }
  }

  return class LinearTool extends StateNode {
    static override id = id
    static override initial = 'idle'
    static override children = () => [Idle, Pointing, Placing]
  }
}

export const LineTool = /* @__PURE__ */ createLinearTool('line')
export const ArrowTool = /* @__PURE__ */ createLinearTool('arrow')

// ---------------------------------------------------------------------------------------------
// Text

class TextIdle extends CreationIdle {
  static override id = 'idle'
  override cursor = 'text' as const
  override onPointerDown(info: PointerEventInfo) {
    if (info.button !== 0) return
    this.parent!.transition('pointing')
  }
}

class TextPointing extends CreationPointing {
  static override id = 'pointing'

  override onPointerUp() {
    const e = this.editor
    const p = e.inputs.currentPage
    const o = e.inputs.originPage
    // Clicking an existing text edits it.
    const existing = e.getShapeAtPoint(p)
    if (existing && e.canEditShape(existing) && !e.inputs.isDragging) {
      this.parent!.transition('idle')
      e.startEditing(existing.id)
      return
    }
    const fontSize = e.state.styles.fontSize
    const dragged = e.inputs.isDragging && Math.abs(p.x - o.x) > 20
    e.history.begin('create text')
    const id = e.createShape({
      type: 'text',
      x: Math.min(o.x, p.x),
      y: (dragged ? Math.min(o.y, p.y) : p.y) - (dragged ? 0 : (fontSize * LINE_HEIGHT) / 2),
      props: dragged ? { autoSize: false, w: Math.abs(p.x - o.x) } : { autoSize: true },
    })
    e.updateFrameMembership([id])
    this.parent!.transition('idle')
    // The editing session closes the history step (empty text leaves no trace).
    e.startEditing(id)
    if (e.state.editingId !== id) e.history.end()
  }
}

export class TextTool extends StateNode {
  static override id = 'text'
  static override initial = 'idle'
  static override children = () => [TextIdle, TextPointing]
}

// ---------------------------------------------------------------------------------------------
// Sticky notes

class NoteIdle extends CreationIdle {
  static override id = 'idle'
  override onPointerDown(info: PointerEventInfo) {
    if (info.button !== 0) return
    this.parent!.transition('pointing')
  }
}

class NotePointing extends CreationPointing {
  static override id = 'pointing'
  override onPointerUp() {
    const e = this.editor
    const p = e.inputs.currentPage
    e.history.begin('create note')
    const id = e.createShape({ type: 'note', x: p.x - NOTE_SIZE / 2, y: p.y - NOTE_SIZE / 2 })
    e.updateFrameMembership([id])
    this.parent!.transition('idle')
    e.startEditing(id)
    if (e.state.editingId !== id) e.history.end()
  }
}

export class NoteTool extends StateNode {
  static override id = 'note'
  static override initial = 'idle'
  static override children = () => [NoteIdle, NotePointing]
}

// ---------------------------------------------------------------------------------------------
// Freehand (draw & highlighter)

function createFreehandTool(id: 'draw' | 'highlight'): StateNodeConstructor {
  class Idle extends CreationIdle {
    static override id = 'idle'
    override onPointerDown(info: PointerEventInfo) {
      if (info.button !== 0) return
      this.parent!.transition('drawing', info)
    }
  }

  class Drawing extends StateNode {
    static override id = 'drawing'
    private shapeId = ''
    private origin: VecLike = { x: 0, y: 0 }
    private segmentStart = 0
    private isPen = false
    private lastShift = false
    private active = false

    override onEnter(info: PointerEventInfo) {
      const e = this.editor
      this.isPen = info.pointerType === 'pen'
      const p = this.pressured(e.inputs.originPage)
      const tool = this.parent as unknown as { lastShapeId?: string }
      const last = tool.lastShapeId ? e.getShape(tool.lastShapeId) : undefined
      e.history.begin(id)
      this.active = true
      if (e.inputs.shiftKey && last && last.type === id && !last.locked && last.pageId === e.state.currentPageId) {
        // Shift-click continues the last stroke with a straight segment.
        this.shapeId = last.id
        this.origin = { x: last.x, y: last.y }
        const pts = (last.props as { points: VecLike[] }).points
        this.segmentStart = pts.length - 1
        this.lastShift = true
        this.addPoint(p, true)
        return
      }
      this.origin = { x: p.x, y: p.y }
      this.segmentStart = 0
      this.lastShift = e.inputs.shiftKey
      this.shapeId = e.createShape({ type: id, x: p.x, y: p.y, props: { points: [{ x: 0, y: 0, z: p.z ?? 0.5 }], isPen: this.isPen, isComplete: false } })
      tool.lastShapeId = this.shapeId
    }

    private pressured(p: VecLike): VecLike {
      const z = this.isPen ? (p.z ?? this.editor.inputs.pressure ?? 0.5) : 0.5
      return { x: p.x, y: p.y, z }
    }

    private toLocal(page: VecLike): VecLike {
      return { x: page.x - this.origin.x, y: page.y - this.origin.y, z: page.z ?? 0.5 }
    }

    private addPoint(page: VecLike, straight: boolean) {
      const e = this.editor
      const s = e.getShape(this.shapeId)
      if (!s) return
      const pts = (s.props as { points: VecLike[] }).points
      const local = this.toLocal(page)
      let next: VecLike[]
      if (straight) {
        // Replace everything after the segment start with a straight line.
        const start = pts[this.segmentStart] ?? pts[0]!
        next = [...pts.slice(0, this.segmentStart + 1), local]
        if (Vec.dist(start, local) < 0.5) next = pts.slice(0, this.segmentStart + 1)
      } else {
        const last = pts[pts.length - 1]!
        if (Vec.dist(last, local) * e.zoom < 0.6) return
        next = [...pts, local]
      }
      e.putShapes([{ ...s, props: { ...s.props, points: next } } as ShapeRecord])
    }

    /** Appends a batch of freehand samples with a single write (one copy of the stroke per move). */
    private addPoints(pages: VecLike[]) {
      const e = this.editor
      const s = e.getShape(this.shapeId)
      if (!s) return
      const pts = (s.props as { points: VecLike[] }).points
      let next: VecLike[] | null = null
      let last = pts[pts.length - 1]!
      for (const page of pages) {
        const local = this.toLocal(page)
        if (Vec.dist(last, local) * e.zoom < 0.6) continue
        if (!next) next = pts.slice()
        next.push(local)
        last = local
      }
      if (next) e.putShapes([{ ...s, props: { ...s.props, points: next } } as ShapeRecord])
    }

    override onPointerMove(info: PointerEventInfo) {
      const e = this.editor
      if (info.pointerType === 'pen') this.isPen = true
      const shift = e.inputs.shiftKey
      if (shift !== this.lastShift) {
        const s = e.getShape(this.shapeId)
        const pts = (s?.props as { points: VecLike[] } | undefined)?.points ?? []
        this.segmentStart = Math.max(0, pts.length - 1)
        this.lastShift = shift
      }
      if (shift) {
        this.addPoint(this.pressured({ ...e.inputs.currentPage, z: info.point.z }), true)
        return
      }
      const pts = e.inputs.coalesced.length ? e.inputs.coalesced : [e.inputs.currentPage]
      this.addPoints(pts.map((p) => this.pressured({ ...p, z: p.z ?? info.point.z })))
    }

    private commit() {
      const e = this.editor
      this.active = false
      const s = e.getShape(this.shapeId)
      if (s) {
        const pts = (s.props as { points: VecLike[] }).points
        let isClosed = false
        if (id === 'draw' && pts.length > 8) {
          let len = 0
          for (let i = 1; i < pts.length; i++) len += Vec.dist(pts[i - 1]!, pts[i]!)
          isClosed = Vec.dist(pts[0]!, pts[pts.length - 1]!) * e.zoom < 12 && len * e.zoom > 80
        }
        e.putShapes([{ ...s, props: { ...s.props, isComplete: true, ...(id === 'draw' ? { isClosed } : {}) } } as ShapeRecord])
        e.updateFrameMembership([s.id])
      }
      e.history.end()
    }

    private finish() {
      this.commit()
      this.parent!.transition('idle')
    }

    private cancel() {
      this.active = false
      this.editor.history.bail()
      this.parent!.transition('idle')
    }

    override onKeyDown(info: KeyboardEventInfo) {
      if (info.key === 'Escape') {
        this.cancel()
        this.editor.markHandled()
      }
    }

    override onExit() {
      // Tool switched mid-stroke: keep the stroke as drawn and close the step.
      if (this.active) this.commit()
    }

    override onPointerUp() {
      this.finish()
    }
    override onInterrupt() {
      this.finish()
    }
    override onCancel() {
      this.cancel()
    }
  }

  return class FreehandTool extends StateNode {
    static override id = id
    static override initial = 'idle'
    static override children = () => [Idle, Drawing]
    lastShapeId?: string
  }
}

export const DrawTool = /* @__PURE__ */ createFreehandTool('draw')
export const HighlightTool = /* @__PURE__ */ createFreehandTool('highlight')
