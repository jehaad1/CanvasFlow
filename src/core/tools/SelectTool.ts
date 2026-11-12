import { StateNode } from '../editor/StateNode'
import type { ClickEventInfo, KeyboardEventInfo, PointerEventInfo } from '../editor/types'
import type { BoxLike, SelectionHandle } from '../math/box'
import { Box } from '../math/box'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { snapAngle, PI } from '../math/utils'
import type { ShapeRecord } from '../store/records'
import type { ShapeHandle } from '../shapes/ShapeUtil'
import type { TransformSnapshot } from '../editor/transforms'
import { captureTransform, computeResize, handleAffects, resizeShapes, rotateShapes } from '../editor/transforms'
import { getBindingCandidate } from '../editor/arrows'
import { simplify } from '../geometry/intersect'

function shouldSnap(tool: StateNode): boolean {
  const e = tool.editor
  return e.state.objectSnap !== e.inputs.accelKey
}

/**
 * Gesture records are built from a snapshot taken when the gesture began. Writing one for a shape a peer
 * deleted would bring it back, and one for a shape a peer locked would override the lock.
 */
function stillEditable(editor: StateNode['editor'], records: ShapeRecord[]): ShapeRecord[] {
  return records.filter((r) => {
    const live = editor.getShape(r.id)
    return !!live && !live.locked
  })
}

/** A creation that ended up (almost) a point: nothing the user could see or select. */
function isEmptyCreation(editor: StateNode['editor'], shape: ShapeRecord): boolean {
  const b = editor.getShapePageBounds(shape)
  return !b || Math.max(b.w, b.h) * editor.zoom < 2
}

// ---------------------------------------------------------------------------------------------

class Idle extends StateNode {
  static override id = 'idle'

  override onEnter() {
    this.editor.updateState({ brush: null, lasso: null, snapLines: [], dropTargetId: null, bindingTargetId: null })
    this.updateHover()
  }

  private updateHover() {
    const e = this.editor
    if (e.inputs.isPointing) return
    const p = e.inputs.currentScreen
    const hit = e.getHit(p)
    if (e.inputs.isSpaceDown) return e.setCursor('grab')
    switch (hit.type) {
      case 'resize': {
        const rb = e.getSelectionRotatedBounds()
        e.setCursor(e.cursorForHandle(hit.handle, rb?.rotation ?? 0), rb?.rotation ?? 0)
        break
      }
      case 'rotate':
        e.setCursor('rotate', e.getSelectionRotatedBounds()?.rotation ?? 0)
        break
      case 'handle':
        e.setCursor('grab')
        break
      case 'selection':
        e.setCursor('move')
        break
      default:
        e.setCursor('default')
    }
    const hovered = hit.type === 'shape' ? hit.shape.id : null
    if (e.state.hoveredId !== hovered) e.updateState({ hoveredId: hovered })
  }

  override onPointerMove() {
    this.updateHover()
  }

  override onPointerDown(info: PointerEventInfo) {
    const e = this.editor
    if (info.button !== 0) return
    const hit = e.getHit(info.point, info.pointerType)
    switch (hit.type) {
      case 'resize':
        this.parent!.transition('resizing', { handle: hit.handle, isCreating: false })
        return
      case 'rotate':
        this.parent!.transition('rotating', { corner: hit.corner })
        return
      case 'handle':
        this.parent!.transition('dragging_handle', { shapeId: hit.shape.id, handle: hit.handle, isCreating: false })
        return
      case 'selection': {
        const under = e.getShapeAtPoint(e.inputs.currentPage)
        if (info.shiftKey && under) {
          this.parent!.transition('pointing_shape', { shape: under })
          return
        }
        this.parent!.transition('pointing_selection', {})
        return
      }
      case 'shape':
        this.parent!.transition('pointing_shape', { shape: hit.shape })
        return
      default:
        this.parent!.transition('pointing_canvas', {})
    }
  }

  override onDoubleClick(info: ClickEventInfo) {
    const e = this.editor
    if (e.isReadonly) return
    const hit = e.getHit(info.point, info.pointerType)
    if (hit.type === 'handle') {
      const util = e.getShapeUtil(hit.shape)
      const patch = util.onHandleDoubleClick?.(hit.shape, hit.handle)
      if (patch) e.updateShapes([{ id: hit.shape.id, ...patch } as never], { label: 'edit points' })
      return
    }
    if (hit.type === 'resize') {
      const only = e.getOnlySelectedShape()
      if (only?.type === 'text' && !hit.handle.includes('_')) {
        e.updateShape({ id: only.id, props: { autoSize: true } } as never)
        return
      }
    }
    const shape = hit.type === 'shape' ? hit.shape : hit.type === 'selection' ? e.getShapeAtPoint(e.inputs.currentPage) : undefined
    if (shape) {
      // Enter groups one level at a time.
      const targets = e.getSelectionTargetIds(shape)
      if (targets.length > 1 || (targets[0] !== shape.id && shape.groupIds.length)) {
        const fi = e.state.focusedGroupId ? shape.groupIds.indexOf(e.state.focusedGroupId) : shape.groupIds.length
        const gid = shape.groupIds[fi - 1]
        if (gid) {
          e.focusGroup(gid)
          e.setSelectedIds(e.getSelectionTargetIds(shape))
          return
        }
      }
      if (e.canEditShape(shape)) {
        e.startEditing(shape.id)
        return
      }
      return
    }
    if (hit.type === 'canvas' && e.root.children?.text) {
      // Double-click on empty canvas starts a text.
      const p = e.inputs.currentPage
      const fontSize = e.state.styles.fontSize
      e.history.begin('create text')
      const id = e.createShape({ type: 'text', x: p.x, y: p.y - (fontSize * 1.3) / 2, props: { autoSize: true } })
      e.updateFrameMembership([id])
      e.startEditing(id)
      if (e.state.editingId !== id) e.history.end()
    }
  }

  override onKeyDown(info: KeyboardEventInfo) {
    const e = this.editor
    if (info.key === 'Escape') {
      if (e.state.focusedGroupId) {
        const gid = e.state.focusedGroupId
        const members = e.getCurrentPageShapes().filter((s) => s.groupIds.includes(gid))
        const outer = members[0]?.groupIds[members[0].groupIds.indexOf(gid) + 1] ?? null
        e.focusGroup(outer)
        e.setSelectedIds(members.map((m) => m.id))
      } else if (e.getSelectedIds().length) e.selectNone()
      e.markHandled()
    }
  }
}

// ---------------------------------------------------------------------------------------------

class PointingCanvas extends StateNode {
  static override id = 'pointing_canvas'

  override onEnter() {
    const e = this.editor
    if (!e.inputs.shiftKey) {
      if (e.state.focusedGroupId) e.focusGroup(null)
      e.selectNone()
    }
  }

  override onPointerMove(info: PointerEventInfo) {
    if (!this.editor.inputs.isDragging) return
    this.parent!.transition(info.altKey ? 'lasso' : 'brushing', {})
  }

  override onPointerUp() {
    this.parent!.transition('idle')
  }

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

function expandToTargets(editor: StateNode['editor'], shapes: ShapeRecord[], mode: 'touch' | 'contain', inside?: (s: ShapeRecord) => boolean) {
  const out = new Set<string>()
  const focused = editor.state.focusedGroupId
  for (const s of shapes) {
    if (focused && !s.groupIds.includes(focused)) continue
    const targets = editor.getSelectionTargetIds(s)
    if (mode === 'contain' && targets.length > 1 && inside) {
      const all = targets.map((id) => editor.getShape(id)!).filter(Boolean)
      if (!all.every(inside)) continue
    }
    targets.forEach((id) => out.add(id))
  }
  // A selected frame owns its children.
  for (const id of Array.from(out)) {
    const s = editor.getShape(id)
    if (!s) continue
    let p = editor.getShape(s.parentId)
    while (p) {
      if (out.has(p.id)) {
        out.delete(id)
        break
      }
      p = editor.getShape(p.parentId)
    }
  }
  return [...out]
}

class Brushing extends StateNode {
  static override id = 'brushing'
  private initial: string[] = []

  override onEnter() {
    const e = this.editor
    this.initial = e.inputs.shiftKey ? e.getSelectedIds().slice() : []
    this.update()
  }

  override onExit() {
    this.editor.updateState({ brush: null })
  }

  private update() {
    const e = this.editor
    const box: BoxLike = Box.fromCorners(e.inputs.originPage, e.inputs.currentPage)
    const mode = e.inputs.accelKey ? (e.state.brushMode === 'touch' ? 'contain' : 'touch') : e.state.brushMode
    const hits = e.getShapesInBox(box, mode)
    const inside = (s: ShapeRecord) => Box.contains(box, e.getShapePageBounds(s)!)
    const ids = expandToTargets(e, hits, mode, inside)
    e.updateState({ brush: box })
    e.setSelectedIds(Array.from(new Set([...this.initial, ...ids])))
  }

  override onPointerMove() {
    this.update()
  }

  override onTick(info: { elapsed?: number }) {
    this.editor.edgeScroll(info.elapsed ?? 16)
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.onCancel()
      this.editor.markHandled()
      return
    }
    this.update()
  }

  override onKeyUp() {
    this.update()
  }

  override onPointerUp() {
    this.parent!.transition('idle')
  }

  override onCancel() {
    this.editor.setSelectedIds(this.initial)
    this.parent!.transition('idle')
  }

  override onInterrupt() {
    this.parent!.transition('idle')
  }
}

class Lasso extends StateNode {
  static override id = 'lasso'
  private points: VecLike[] = []
  private initial: string[] = []

  override onEnter() {
    const e = this.editor
    this.initial = e.inputs.shiftKey ? e.getSelectedIds().slice() : []
    this.points = [e.inputs.originPage, e.inputs.currentPage]
    this.update()
  }

  override onExit() {
    this.editor.updateState({ lasso: null })
  }

  private update() {
    const e = this.editor
    const pts = this.points.length > 200 ? simplify(this.points, 1 / e.zoom) : this.points
    const hits = e.getShapesInLasso(pts)
    e.updateState({ lasso: this.points.slice() })
    e.setSelectedIds(Array.from(new Set([...this.initial, ...expandToTargets(e, hits, 'touch')])))
  }

  override onPointerMove() {
    const p = this.editor.inputs.currentPage
    const last = this.points[this.points.length - 1]!
    if (Vec.dist(p, last) * this.editor.zoom < 2) return
    this.points.push(p)
    this.update()
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.onCancel()
      this.editor.markHandled()
    }
  }

  override onPointerUp() {
    this.parent!.transition('idle')
  }

  override onCancel() {
    this.editor.setSelectedIds(this.initial)
    this.parent!.transition('idle')
  }

  override onInterrupt() {
    this.parent!.transition('idle')
  }
}

// ---------------------------------------------------------------------------------------------

class PointingShape extends StateNode {
  static override id = 'pointing_shape'
  private shape!: ShapeRecord
  private deferred: 'none' | 'select-only' | 'remove' = 'none'

  override onEnter(info: { shape: ShapeRecord }) {
    const e = this.editor
    this.shape = info.shape
    this.deferred = 'none'
    const targets = e.getSelectionTargetIds(info.shape)
    const allSelected = targets.every((id) => e.isSelected(id))
    // Clicking outside the focused group leaves it.
    if (e.state.focusedGroupId && !info.shape.groupIds.includes(e.state.focusedGroupId)) {
      e.focusGroup(null)
      e.setSelectedIds(e.getSelectionTargetIds(info.shape))
      return
    }
    if (e.inputs.shiftKey) {
      if (allSelected) this.deferred = 'remove'
      else e.addToSelection(targets)
    } else if (!allSelected) {
      e.setSelectedIds(targets)
    } else if (e.getSelectedIds().length > targets.length) {
      this.deferred = 'select-only'
    }
  }

  override onPointerMove() {
    const e = this.editor
    if (!e.inputs.isDragging) return
    if (e.isReadonly || e.getSelectedShapes().every((s) => s.locked)) {
      this.parent!.transition('brushing', {})
      return
    }
    this.parent!.transition('translating', {})
  }

  override onPointerUp() {
    const e = this.editor
    const targets = e.getSelectionTargetIds(this.shape)
    if (this.deferred === 'remove') e.removeFromSelection(targets)
    else if (this.deferred === 'select-only') e.setSelectedIds(targets)
    this.parent!.transition('idle')
  }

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

class PointingSelection extends StateNode {
  static override id = 'pointing_selection'

  override onPointerMove() {
    const e = this.editor
    if (!e.inputs.isDragging) return
    if (e.isReadonly || e.getSelectedShapes().every((s) => s.locked)) return
    this.parent!.transition('translating', {})
  }

  override onPointerUp() {
    const e = this.editor
    const under = e.getShapeAtPoint(e.inputs.currentPage)
    if (under) e.setSelectedIds(e.getSelectionTargetIds(under))
    else e.selectNone()
    this.parent!.transition('idle')
  }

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

class Translating extends StateNode {
  static override id = 'translating'
  private initial = new Map<string, ShapeRecord>()
  private originalIds: string[] = []
  private moverIds: string[] = []
  private initialBounds: BoxLike | null = null
  private excluded = new Set<string>()
  private isCloning = false
  private cloneIds: string[] = []
  /** The selection when the drag began (locked shapes stay selected but do not move). */
  private selectedBefore: string[] = []
  /** Bindings let go of because the arrow moves without its target. */
  private detached: { arrowId: string; terminal: 'start' | 'end'; toId: string; anchor: VecLike; isPrecise: boolean }[] = []
  private active = false
  /** Maps every moving record to the selected shape that carries it (a frame carries its children). */
  private rootOf = new Map<string, string>()

  override onEnter() {
    const e = this.editor
    e.history.begin('move')
    this.active = true
    this.isCloning = false
    this.cloneIds = []
    this.detached = []
    this.selectedBefore = e.getSelectedIds().slice()
    this.originalIds = e.getSelectedShapes().filter((s) => !s.locked).map((s) => s.id)
    this.setMovers(this.originalIds)
    e.setCursor('move')
    if (e.inputs.altKey) this.startCloning()
    else this.unbindDetachedArrows()
    this.update()
  }

  override onExit() {
    // Tool switched or readonly flipped mid-drag: close the step as it stands.
    if (this.active) this.finalize()
  }

  private setMovers(ids: string[]) {
    const e = this.editor
    this.moverIds = ids
    this.initial = new Map()
    for (const id of ids) {
      const s = e.getShape(id)
      if (!s) continue
      this.initial.set(id, s)
      for (const d of e.getDescendants(id)) this.initial.set(d.id, d)
    }
    this.excluded = new Set(this.initial.keys())
    this.rootOf = new Map()
    for (const id of ids) {
      this.rootOf.set(id, id)
      for (const d of e.getDescendants(id)) if (!this.rootOf.has(d.id)) this.rootOf.set(d.id, id)
    }
    this.initialBounds = e.getShapesPageBounds(ids.map((id) => e.getShape(id)!).filter(Boolean))
  }

  /** Arrows moved without their targets let go of them. */
  private unbindDetachedArrows() {
    const e = this.editor
    for (const s of this.initial.values()) {
      if (s.type !== 'arrow') continue
      const b = e.getArrowBindings(s.id)
      for (const t of ['start', 'end'] as const) {
        const binding = b[t]
        if (binding && !this.initial.has(binding.toId)) {
          this.detached.push({ arrowId: s.id, terminal: t, toId: binding.toId, anchor: binding.props.anchor, isPrecise: binding.props.isPrecise })
          e.unbindArrow(s.id, t)
        }
      }
    }
  }

  private startCloning() {
    const e = this.editor
    // Put originals back, then move copies (shapes a peer deleted meanwhile stay deleted).
    const back: ShapeRecord[] = []
    for (const s of this.initial.values()) {
      const live = e.getShape(s.id)
      if (live) back.push({ ...live, x: s.x, y: s.y })
    }
    e.store.put(back)
    // The originals stay where they were, still attached.
    for (const d of this.detached) e.bindArrow(d.arrowId, d.terminal, d.toId, d.anchor, d.isPrecise)
    this.detached = []
    const content = e.getContent(this.originalIds)
    if (!content) return
    e.putContent(content, { preservePosition: true, select: true })
    this.cloneIds = e.getSelectedIds().slice()
    this.isCloning = true
    this.setMovers(this.cloneIds)
    e.setCursor('copy')
  }

  private stopCloning() {
    const e = this.editor
    e.store.remove(this.cloneIds.flatMap((id) => [id, ...e.getDescendants(id).map((d) => d.id)]))
    this.cloneIds = []
    this.isCloning = false
    e.setSelectedIds(this.selectedBefore)
    this.setMovers(this.originalIds)
    this.unbindDetachedArrows()
    e.setCursor('move')
  }

  private update() {
    const e = this.editor
    const i = e.inputs
    if (i.altKey && !this.isCloning) this.startCloning()
    else if (!i.altKey && this.isCloning) this.stopCloning()
    let delta = Vec.sub(i.currentPage, i.originPage)
    if (i.shiftKey) delta = Math.abs(delta.x) > Math.abs(delta.y) ? { x: delta.x, y: 0 } : { x: 0, y: delta.y }
    let lines: ReturnType<typeof e.snaps.snapBox>['lines'] = []
    if (this.initialBounds && (shouldSnap(this) || e.state.gridSnap)) {
      const moved = Box.translate(this.initialBounds, delta)
      const r = e.snaps.snapBox(moved, this.excluded, { objects: shouldSnap(this), grid: e.state.gridSnap })
      delta = { x: delta.x + (i.shiftKey && delta.x === 0 ? 0 : r.offset.x), y: delta.y + (i.shiftKey && delta.y === 0 ? 0 : r.offset.y) }
      lines = r.lines
    }
    // Built on the live record, so a peer's edits mid-drag survive; deleted or newly locked shapes stay put.
    const out: ShapeRecord[] = []
    for (const s of this.initial.values()) {
      const live = e.getShape(s.id)
      const root = e.getShape(this.rootOf.get(s.id) ?? s.id)
      if (!live || !root || root.locked) continue
      out.push({ ...live, x: s.x + delta.x, y: s.y + delta.y })
    }
    e.putShapes(out)
    // Frame drop target feedback.
    let drop: string | null = null
    const firstMover = e.getShape(this.moverIds[0])
    if (firstMover && !e.getShapeUtil(firstMover).isContainer(firstMover)) {
      const f = e.getDropFrame(firstMover, this.excluded)
      drop = f?.id ?? null
    }
    e.updateState({ snapLines: lines, dropTargetId: drop })
  }

  override onPointerMove() {
    this.update()
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.cancel()
      this.editor.markHandled()
    }
  }

  override onTick(info: { elapsed?: number }) {
    this.editor.edgeScroll(info.elapsed ?? 16)
  }

  private finalize() {
    const e = this.editor
    this.active = false
    e.updateFrameMembership(this.moverIds)
    for (const id of this.moverIds) {
      const s = e.getShape(id)
      const init = this.initial.get(id)
      if (!s || !init) continue
      const patch = e.getShapeUtil(s).onTranslateEnd?.(init, s)
      if (patch) e.updateShapes([{ id, ...patch } as never])
    }
    e.updateState({ snapLines: [], dropTargetId: null })
    e.history.end()
  }

  private complete() {
    this.finalize()
    this.parent!.transition('idle')
  }

  private cancel() {
    const e = this.editor
    this.active = false
    e.updateState({ snapLines: [], dropTargetId: null })
    e.history.bail()
    e.setSelectedIds(this.selectedBefore)
    this.parent!.transition('idle')
  }

  override onPointerUp() {
    this.complete()
  }
  override onComplete() {
    this.complete()
  }
  override onInterrupt() {
    this.complete()
  }
  override onCancel() {
    this.cancel()
  }
}

// ---------------------------------------------------------------------------------------------

export interface ResizingInfo {
  handle: SelectionHandle
  isCreating: boolean
  creationToolId?: string
}

class Resizing extends StateNode {
  static override id = 'resizing'
  private snap: TransformSnapshot | null = null
  private info!: ResizingInfo
  private origin: VecLike = { x: 0, y: 0 }
  private active = false
  private aspectLocked = false

  override onEnter(info: ResizingInfo) {
    const e = this.editor
    this.info = info
    this.origin = e.inputs.originPage
    e.history.begin(info.isCreating ? 'create' : 'resize')
    this.snap = captureTransform(e, e.getSelectedShapes().filter((s) => !s.locked).map((s) => s.id))
    if (!this.snap) {
      e.history.end()
      this.parent!.transition('idle')
      return
    }
    this.active = true
    this.aspectLocked = Array.from(this.snap.shapes.values()).every((s) => e.getShapeUtil(s).isAspectRatioLocked(s, info.handle))
    // While creating, the dragged corner starts exactly under the pointer.
    if (info.isCreating) this.origin = Vec.rot(Box.handlePoint(this.snap.bounds, info.handle), this.snap.rotation)
    e.setCursor(e.cursorForHandle(info.handle, this.snap.rotation), this.snap.rotation)
    // A creation starts under the pointer; a plain press on a handle must not snap (or resize) anything.
    if (info.isCreating) this.update()
  }

  private update() {
    const e = this.editor
    const snap = this.snap
    if (!snap) return
    const i = e.inputs
    const uniform = this.aspectLocked || i.shiftKey
    let current = i.currentPage
    let lines: ReturnType<typeof e.snaps.snapPoint>['lines'] = []
    if (Math.abs(snap.rotation) < 1e-6 && (shouldSnap(this) || e.state.gridSnap)) {
      const H0 = Box.handlePoint(snap.bounds, this.info.handle)
      const H = Vec.add(H0, Vec.sub(i.currentPage, this.origin))
      const aff = handleAffects(this.info.handle)
      const r = e.snaps.snapPoint(H, snap.ids, { objects: shouldSnap(this), grid: e.state.gridSnap, axes: aff })
      current = Vec.add(this.origin, Vec.sub(r.point, H0))
      lines = r.lines
    }
    const res = computeResize(snap, this.info.handle, this.origin, current, { uniform, fromCenter: i.altKey })
    const records = resizeShapes(e, snap, {
      handle: this.info.handle,
      ...res,
      isUniform: uniform,
      isCreating: this.info.isCreating,
      fromCenter: i.altKey,
    })
    e.putShapes(stillEditable(e, records))
    e.updateState({ snapLines: lines })
  }

  override onPointerMove() {
    this.update()
  }

  override onTick(info: { elapsed?: number }) {
    this.editor.edgeScroll(info.elapsed ?? 16)
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.cancel()
      this.editor.markHandled()
    }
  }

  override onExit() {
    // Tool switched or readonly flipped mid-drag: close the step as it stands.
    if (this.active) this.finalize()
  }

  private finalize() {
    const e = this.editor
    this.active = false
    e.updateState({ snapLines: [] })
    const created = this.info.isCreating ? e.getSelectedShapes() : []
    // A new frame adopts the shapes drawn inside it.
    for (const s of created) {
      if (!e.getShapeUtil(s).isContainer(s)) continue
      const fb = e.getShapePageBounds(s)!
      const inside = e
        .getSortedChildren(s.pageId)
        .filter((c) => c.id !== s.id && !e.getShapeUtil(c).isContainer(c) && Box.contains(fb, e.getShapePageBounds(c)!))
      if (inside.length) e.reparentShapes(inside.map((c) => c.id), s.id)
    }
    if (this.info.isCreating) e.updateFrameMembership(created.filter((s) => !e.getShapeUtil(s).isContainer(s)).map((s) => s.id))
    e.history.end()
  }

  private complete() {
    const e = this.editor
    if (this.info.isCreating && e.getSelectedShapes().every((s) => isEmptyCreation(e, s))) this.cancel()
    else {
      this.finalize()
      this.parent!.transition('idle')
    }
    if (this.info.isCreating && e.state.toolLocked && this.info.creationToolId) e.setTool(this.info.creationToolId)
  }

  private cancel() {
    const e = this.editor
    this.active = false
    e.updateState({ snapLines: [] })
    e.history.bail()
    this.parent!.transition('idle')
  }

  override onPointerUp() {
    this.complete()
  }
  override onComplete() {
    this.complete()
  }
  override onInterrupt() {
    this.complete()
  }
  override onCancel() {
    this.cancel()
  }
}

// ---------------------------------------------------------------------------------------------

class Rotating extends StateNode {
  static override id = 'rotating'
  private snap: TransformSnapshot | null = null
  private startAngle = 0
  private active = false

  override onEnter() {
    const e = this.editor
    e.history.begin('rotate')
    this.snap = captureTransform(e, e.getSelectedShapes().filter((s) => !s.locked).map((s) => s.id))
    if (!this.snap) {
      e.history.end()
      this.parent!.transition('idle')
      return
    }
    this.active = true
    this.startAngle = Vec.angle(this.snap.center, e.inputs.originPage)
    e.setCursor('rotate', this.snap.rotation)
  }

  private update() {
    const e = this.editor
    const snap = this.snap
    if (!snap) return
    let delta = Vec.angle(snap.center, e.inputs.currentPage) - this.startAngle
    if (e.inputs.shiftKey) {
      const step = PI / 12
      const target = snapAngle(snap.rotation + delta, step)
      delta = target - snap.rotation
    }
    e.putShapes(stillEditable(e, rotateShapes(e, snap, delta)))
    e.setCursor('rotate', snap.rotation + delta)
  }

  override onPointerMove() {
    this.update()
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.cancel()
      this.editor.markHandled()
    }
  }

  override onExit() {
    // Tool switched or readonly flipped mid-drag: close the step as it stands.
    if (this.active) this.complete(false)
  }

  private complete(leave = true) {
    this.active = false
    this.editor.history.end()
    if (leave) this.parent!.transition('idle')
  }

  private cancel() {
    this.active = false
    this.editor.history.bail()
    this.parent!.transition('idle')
  }

  override onPointerUp() {
    this.complete()
  }
  override onInterrupt() {
    this.complete()
  }
  override onCancel() {
    this.cancel()
  }
}

// ---------------------------------------------------------------------------------------------

export interface DraggingHandleInfo {
  shapeId: string
  handle: ShapeHandle
  isCreating: boolean
  creationToolId?: string
}

class DraggingHandle extends StateNode {
  static override id = 'dragging_handle'
  private info!: DraggingHandleInfo
  private initial: ShapeRecord | undefined
  private handle!: ShapeHandle
  private active = false

  override onEnter(info: DraggingHandleInfo) {
    const e = this.editor
    this.info = info
    this.handle = info.handle
    // The creating tool only hands over on the move that crossed the drag threshold (a click starts a multi-point
    // path instead), so a creation never completes without a drag and needs no "was it a click" cleanup.
    e.history.begin(info.isCreating ? 'create' : 'edit points')
    this.initial = e.getShape(info.shapeId)
    if (!this.initial) {
      e.history.end()
      this.parent!.transition('idle')
      return
    }
    this.active = true
    e.setCursor('grabbing')
    if (info.isCreating) this.update()
  }

  private update() {
    const e = this.editor
    const initial = this.initial
    if (!initial) return
    const shape = e.getShape(initial.id)
    if (!shape || shape.locked) return
    const util = e.getShapeUtil(shape)
    let point = e.inputs.currentPage
    let lines: ReturnType<typeof e.snaps.snapPoint>['lines'] = []
    let bindingTarget: string | null = null
    const isArrowEnd = shape.type === 'arrow' && (this.handle.id === 'start' || this.handle.id === 'end')
    if (isArrowEnd && !e.inputs.accelKey) {
      const cand = getBindingCandidate(e, point, shape.id)
      if (cand) {
        bindingTarget = cand.target.id
        e.bindArrow(shape.id, this.handle.id as 'start' | 'end', cand.target.id, cand.anchor, cand.isPrecise)
        if (cand.isPrecise) {
          const b = e.getShapeGeometry(cand.target).bodyBounds
          point = e.localToPage(cand.target, { x: b.x + cand.anchor.x * b.w, y: b.y + cand.anchor.y * b.h })
        }
      } else e.unbindArrow(shape.id, this.handle.id as 'start' | 'end')
    } else if (isArrowEnd) e.unbindArrow(shape.id, this.handle.id as 'start' | 'end')
    if (!bindingTarget && this.handle.canSnap && (shouldSnap(this) || e.state.gridSnap)) {
      const r = e.snaps.snapPoint(point, [shape.id], { objects: shouldSnap(this), grid: e.state.gridSnap })
      point = r.point
      lines = r.lines
    }
    const local = e.pageToLocal(initial, point)
    const patch = util.onHandleDrag?.(shape, { handle: this.handle, point: local, initial, isShift: e.inputs.shiftKey, isCreating: this.info.isCreating })
    if (patch) {
      const next = { ...shape, ...patch, props: { ...shape.props, ...((patch as Partial<ShapeRecord>).props ?? {}) } } as ShapeRecord
      e.putShapes([next])
      // A dragged virtual midpoint becomes a real vertex.
      if (this.handle.type === 'virtual') {
        const idx = parseInt(this.handle.id.slice(1), 10)
        this.handle = { ...this.handle, id: `v${idx + 1}`, type: 'vertex', canSnap: true }
        this.initial = e.getShape(initial.id)
      }
    }
    e.updateState({ snapLines: lines, bindingTargetId: bindingTarget })
  }

  override onPointerMove() {
    this.update()
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.cancel()
      this.editor.markHandled()
    }
  }

  override onTick(info: { elapsed?: number }) {
    this.editor.edgeScroll(info.elapsed ?? 16)
  }

  override onExit() {
    // Tool switched or readonly flipped mid-drag: close the step as it stands.
    if (!this.active) return
    this.active = false
    this.editor.updateState({ snapLines: [], bindingTargetId: null })
    this.editor.history.end()
  }

  private complete() {
    const e = this.editor
    const shape = e.getShape(this.info.shapeId)
    if (this.info.isCreating && shape && isEmptyCreation(e, shape)) this.cancel()
    else {
      this.active = false
      e.updateState({ snapLines: [], bindingTargetId: null })
      if (shape) {
        const patch = e.getShapeUtil(shape).onHandleDragEnd?.(shape)
        if (patch) e.updateShapes([{ id: shape.id, ...patch } as never])
        // A line or arrow drawn inside a frame joins it, like every other creation.
        if (this.info.isCreating) e.updateFrameMembership([shape.id])
      }
      e.history.end()
      this.parent!.transition('idle')
    }
    if (this.info.isCreating && e.state.toolLocked && this.info.creationToolId) e.setTool(this.info.creationToolId)
  }

  private cancel() {
    const e = this.editor
    this.active = false
    e.updateState({ snapLines: [], bindingTargetId: null })
    e.history.bail()
    this.parent!.transition('idle')
  }

  override onPointerUp() {
    this.complete()
  }
  override onInterrupt() {
    this.complete()
  }
  override onCancel() {
    this.cancel()
  }
}

// ---------------------------------------------------------------------------------------------

class EditingShape extends StateNode {
  static override id = 'editing_shape'

  override onExit() {
    if (this.editor.state.editingId) this.editor.stopEditing()
  }

  override onPointerDown(info: PointerEventInfo) {
    const e = this.editor
    const id = e.state.editingId
    const shape = e.getShapeAtPoint(e.inputs.currentPage)
    if (shape && shape.id === id) return
    e.stopEditing()
    const idle = this.parent!.getChild<Idle>('idle')
    if (this.parent!.current?.id !== 'idle') this.parent!.transition('idle')
    idle?.onPointerDown(info)
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.editor.stopEditing()
      this.editor.markHandled()
    }
  }
}

// ---------------------------------------------------------------------------------------------

export class SelectTool extends StateNode {
  static override id = 'select'
  static override initial = 'idle'
  static override children = () => [Idle, PointingCanvas, Brushing, Lasso, PointingShape, PointingSelection, Translating, Resizing, Rotating, DraggingHandle, EditingShape]

  override onExit() {
    this.editor.updateState({ hoveredId: null, brush: null, lasso: null, snapLines: [] })
  }
}
