import type { Editor, PointerType, VecLike } from '../core/index'

export interface InputManagerOptions {
  /** Elements inside the root that should keep native events (UI panels, editors). */
  isIgnoredTarget?: (target: EventTarget | null) => boolean
}

const isEditableTarget = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  if (!el || !el.tagName) return false
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
}

/** Inputs that take no typed text: a slider, a checkbox, a swatch. Escape on them is not theirs to keep. */
const NON_TEXT_INPUT = /^(range|checkbox|radio|color|button|submit|reset|image|file)$/
const takesNoText = (t: EventTarget | null) => (t as HTMLInputElement | null)?.tagName === 'INPUT' && NON_TEXT_INPUT.test((t as HTMLInputElement).type)

const IGNORED = '[data-cf-ui], .cf-text-editor, .cf-html-shape.cf-interactive'

/** Where an event really started, even when a shadow root retargeted it to its host. */
const originOf = (e: Event): EventTarget | null => e.composedPath?.()[0] ?? e.target

/**
 * Normalizes DOM pointer, wheel, gesture and keyboard events into editor events. Works with mouse,
 * trackpad, touch and pen; keeps pointer capture during drags; never steals keys from inputs.
 */
export class InputManager {
  private rect: DOMRect
  private disposers: (() => void)[] = []
  private lastPointerInside = false
  private gestureScale = 1
  /** Pointer events that started on the interface (decided before their target could be removed). */
  private uiEvents = new WeakSet<Event>()
  /** When a key opened the context menu: the browser's own `contextmenu` that follows it is swallowed, not shown a second time. */
  private keyMenuAt = -Infinity

  constructor(
    private editor: Editor,
    private root: HTMLElement,
    private opts: InputManagerOptions = {},
  ) {
    this.rect = root.getBoundingClientRect()
    const win = root.ownerDocument.defaultView ?? window
    const on = <K extends string>(target: EventTarget, type: K, fn: (e: never) => void, options?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, options)
      this.disposers.push(() => target.removeEventListener(type, fn as EventListener, options))
    }

    const claim = (e: Event) => {
      if (this.ignored(e.target)) this.uiEvents.add(e)
    }
    on(root, 'pointerdown', claim, { capture: true })
    on(root, 'pointerup', claim, { capture: true })
    on(root, 'pointerdown', this.onPointerDown)
    on(root, 'pointermove', this.onPointerMove)
    on(root, 'pointerup', this.onPointerUp)
    on(root, 'pointercancel', this.onPointerCancel)
    on(root, 'pointerleave', () => {
      this.lastPointerInside = false
      // The outline of the shape under the pointer would stay drawn until the pointer came back.
      if (this.editor.state.hoveredId && !this.editor.inputs.isPointing) this.editor.updateState({ hoveredId: null })
    })
    on(root, 'pointerenter', () => (this.lastPointerInside = true))
    on(root, 'lostpointercapture', this.onLostCapture)
    on(root, 'wheel', this.onWheel, { passive: false })
    on(root, 'contextmenu', this.onContextMenu)
    // Safari trackpad pinch.
    on(root, 'gesturestart', this.onGestureStart, { passive: false })
    on(root, 'gesturechange', this.onGestureChange, { passive: false })
    on(root, 'gestureend', this.onGestureEnd, { passive: false })
    // iOS: stop the page from zooming on double tap inside the canvas.
    on(root, 'touchstart', (e: TouchEvent) => {
      if (!this.ignored(e.target) && e.touches.length > 1) e.preventDefault()
    }, { passive: false })
    on(win, 'keydown', this.onKeyDown)
    on(win, 'keyup', this.onKeyUp)
    on(win, 'blur', this.onBlur)
    on(win, 'resize', this.updateRect)
    on(win, 'scroll', this.updateRect, { passive: true, capture: true })
  }

  updateRect = () => {
    this.rect = this.root.getBoundingClientRect()
    this.editor.setViewport(this.rect.width, this.rect.height)
  }

  /**
   * Whether the UI owns this event. A press can remove its own target on the way here (the backdrop that dismisses a dialog), and a
   * detached node has no ancestors to look at: so for pointer presses and releases the answer is taken in the capture phase,
   * before any listener of the target runs, and remembered for the event (`e`).
   */
  private ignored(target: EventTarget | null, e?: Event): boolean {
    if (e && this.uiEvents.has(e)) return true
    if (this.opts.isIgnoredTarget?.(target)) return true
    const el = target as HTMLElement | null
    return !!el?.closest?.(IGNORED)
  }

  private point(e: { clientX: number; clientY: number }, pressure?: number): VecLike {
    return { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top, z: pressure }
  }

  private pointerType(e: PointerEvent): PointerType {
    return e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse'
  }

  private pressure(e: PointerEvent) {
    return e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5
  }

  private mods(e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    return { shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.ignored(e.target, e)) return
    this.updateRect()
    this.lastPointerInside = true
    // Keep keyboard focus on the canvas (without scrolling the page). A control of the interface that still holds focus (the tool
    // button just clicked) would keep the arrows, Enter and Space away from the canvas, so a press on the canvas takes focus
    // from it too. Only an editor the canvas is showing (text, a shape's own page) keeps it.
    const active = this.activeElement()
    if (active !== this.root && !(this.editor.state.editingId && active?.closest?.('.cf-text-editor,.cf-html-shape'))) this.root.focus({ preventScroll: true })
    try {
      this.root.setPointerCapture(e.pointerId)
    } catch {
      // Synthetic events can't be captured.
    }
    const handled = this.editor.dispatch({
      type: 'pointer',
      name: 'pointer_down',
      point: this.point(e, this.pressure(e)),
      pointerId: e.pointerId,
      button: e.button,
      pointerType: this.pointerType(e),
      ...this.mods(e),
    })
    if (handled || e.button === 1) e.preventDefault()
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.ignored(e.target, e) && !this.root.hasPointerCapture?.(e.pointerId)) {
      // Moving from a shape onto UI chrome must not leave the hover outline behind.
      if (this.editor.state.hoveredId && !this.editor.inputs.isPointing) this.editor.updateState({ hoveredId: null })
      return
    }
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
    this.editor.dispatch({
      type: 'pointer',
      name: 'pointer_move',
      point: this.point(e, this.pressure(e)),
      pointerId: e.pointerId,
      button: e.button,
      pointerType: this.pointerType(e),
      coalesced: coalesced.length > 1 ? coalesced.map((c) => this.point(c, this.pressure(c))) : undefined,
      ...this.mods(e),
    })
  }

  private onPointerUp = (e: PointerEvent) => {
    try {
      if (this.root.hasPointerCapture?.(e.pointerId)) this.root.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    if (this.ignored(e.target, e) && !this.editor.inputs.isPointing && !this.editor.inputs.isPanning && !this.editor.inputs.isPinching) return
    this.editor.dispatch({
      type: 'pointer',
      name: 'pointer_up',
      point: this.point(e),
      pointerId: e.pointerId,
      button: e.button,
      pointerType: this.pointerType(e),
      ...this.mods(e),
    })
  }

  private onPointerCancel = (e: PointerEvent) => {
    this.editor.dispatch({ type: 'pointer', name: 'pointer_cancel', point: this.point(e), pointerId: e.pointerId, button: e.button, pointerType: this.pointerType(e), ...this.mods(e) })
  }

  private onLostCapture = (e: PointerEvent) => {
    // Capture lost without a pointerup (e.g. a native dialog opened): finish cleanly.
    if (this.editor.inputs.isPointing && this.editor.inputs.pointerId === e.pointerId) {
      this.editor.dispatch({ type: 'pointer', name: 'pointer_up', point: this.point(e), pointerId: e.pointerId, button: 0, pointerType: this.pointerType(e), ...this.mods(e) })
    }
  }

  private onWheel = (e: WheelEvent) => {
    if (this.ignored(e.target, e)) {
      // Let scrollable UI panels scroll. A pinch (Ctrl + wheel) over a panel is not theirs: unhandled, the browser would zoom the
      // whole page, interface and all.
      if (e.ctrlKey) e.preventDefault()
      return
    }
    e.preventDefault()
    this.updateRect()
    const mult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.rect.height : 1
    this.editor.dispatch({
      type: 'wheel',
      name: 'wheel',
      point: this.point(e),
      delta: { x: e.deltaX * mult, y: e.deltaY * mult },
      ...this.mods(e),
    })
  }

  private onGestureStart = (e: Event) => {
    e.preventDefault()
    const ge = e as unknown as { clientX: number; clientY: number; scale: number }
    this.gestureScale = 1
    this.editor.dispatch({ type: 'pinch', name: 'pinch_start', point: this.point(ge), scale: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }

  private onGestureChange = (e: Event) => {
    e.preventDefault()
    const ge = e as unknown as { clientX: number; clientY: number; scale: number }
    this.gestureScale = ge.scale
    this.editor.dispatch({ type: 'pinch', name: 'pinch', point: this.point(ge), scale: ge.scale, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }

  private onGestureEnd = (e: Event) => {
    e.preventDefault()
    const ge = e as unknown as { clientX: number; clientY: number }
    this.editor.dispatch({ type: 'pinch', name: 'pinch_end', point: this.point(ge), scale: this.gestureScale, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }

  private onContextMenu = (e: MouseEvent) => {
    if (this.ignored(e.target, e)) return
    e.preventDefault()
    // Opened with the keyboard: `onKeyDown` already showed the menu at the selection. The browser's coordinates for such an event are
    // its own (the corner of the page, or wherever the pointer last was).
    if (e.timeStamp - this.keyMenuAt < 1000) {
      this.keyMenuAt = -Infinity
      return
    }
    const p = this.point(e)
    const shape = this.editor.getShapeAtPoint(this.editor.screenToPage(p), { includeLocked: true })
    this.editor.emit('contextmenu', { point: p, shapeId: shape?.id ?? null })
  }

  /** Shift+F10 and the ContextMenu key. */
  private isMenuKey(e: KeyboardEvent): boolean {
    if (e.key === 'ContextMenu') return !e.altKey && !e.ctrlKey && !e.metaKey
    return e.key === 'F10' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
  }

  /** Where a keyboard-opened context menu belongs: at the selection (clamped into view), or the center of the canvas when nothing is selected. */
  private keyboardMenuPoint(): { point: VecLike; shapeId: string | null } {
    const ed = this.editor
    const { w, h } = ed.state.viewport
    const ids = ed.getSelectedIds()
    const b = ed.getSelectionPageBounds()
    if (!ids.length || !b) return { point: { x: w / 2, y: h / 2 }, shapeId: null }
    const c = ed.pageToScreen({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
    const clamp = (v: number, max: number) => Math.min(Math.max(v, 8), Math.max(8, max - 8))
    return { point: { x: clamp(c.x, w), y: clamp(c.y, h) }, shapeId: ids[0]! }
  }

  /** The focused element in the root's own tree: inside a shadow root `document.activeElement` is only the shadow host. */
  private activeElement(): Element | null {
    const tree = this.root.getRootNode?.() as (Node & { activeElement?: Element | null }) | undefined
    return tree?.activeElement !== undefined ? tree.activeElement : this.root.ownerDocument.activeElement
  }

  /** Keys belong to the canvas when focus is inside it (or nowhere and the pointer is over it). */
  private ownsKeyboard(e: KeyboardEvent): boolean {
    const doc = this.root.ownerDocument
    const active = this.activeElement()
    const origin = originOf(e)
    // Escape after dragging a slider still peels the canvas's layer; every other key stays with the control.
    const escapeFromControl = e.key === 'Escape' && takesNoText(origin) && (!active || takesNoText(active) || !isEditableTarget(active))
    if (!escapeFromControl && (isEditableTarget(origin) || isEditableTarget(active))) return false
    if (this.ignored(origin) && (origin as HTMLElement)?.closest?.('[data-cf-keys="native"]')) return false
    if (active && this.root.contains(active)) return true
    // Nothing focused: the page body, or (in a shadow root) the shadow host itself.
    const page = doc.activeElement
    return (!page || page === doc.body || page === (this.root.getRootNode() as Partial<ShadowRoot>).host) && this.lastPointerInside
  }

  /**
   * Tab walks the shapes of the page (Shift+Tab walks back), but the canvas must never be a keyboard trap: when the
   * walk has nothing left to do, Tab goes on to the next control in the page like it would anywhere else.
   *  - an empty page has nothing to walk, so Tab leaves at once;
   *  - on the last shape Tab leaves forward, on the first shape Shift+Tab leaves backward (no wrapping around);
   *  - with no selection (or a group/multi selection) Tab enters the walk at its first (Shift+Tab: last) shape.
   */
  private tabLeavesCanvas(shift: boolean): boolean {
    const ed = this.editor
    const shapes = ed.getCurrentPageShapes().filter((s) => !s.hidden && s.parentId === s.pageId)
    if (!shapes.length) return true
    const only = ed.getOnlySelectedShape()
    const at = only ? shapes.findIndex((s) => s.id === only.id) : -1
    if (at < 0) return false
    return shift ? at === 0 : at === shapes.length - 1
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return
    if (!this.ownsKeyboard(e)) return
    // Menus/dialogs inside the UI handle their own arrows (and stop their own Escape before it gets here); an Escape that reaches
    // us from a toolbar button still peels the canvas's layer (tool, selection), or it would do nothing once focus sits on chrome.
    if (this.ignored(originOf(e)) && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Tab'].includes(e.key)) return
    if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey && this.tabLeavesCanvas(e.shiftKey)) return
    // The context menu opens at the selection, like in native apps (the browser would put it at its own coordinates). Focus on a
    // control of the interface keeps the browser's menu for that control.
    if (this.isMenuKey(e) && !this.ignored(originOf(e))) {
      e.preventDefault()
      if (!e.repeat) this.editor.emit('contextmenu', this.keyboardMenuPoint())
      this.keyMenuAt = e.timeStamp
      return
    }
    const handled = this.editor.dispatch({ type: 'keyboard', name: e.repeat ? 'key_repeat' : 'key_down', key: e.key, code: e.code, ...this.mods(e) })
    // Tab only stays in the canvas when the editor actually used it.
    if (handled || e.key === ' ') e.preventDefault()
  }

  private onKeyUp = (e: KeyboardEvent) => {
    // Windows raises the browser's own `contextmenu` on release: keep swallowing it until then.
    if ((e.key === 'ContextMenu' || e.key === 'F10') && e.timeStamp - this.keyMenuAt < 10_000) this.keyMenuAt = e.timeStamp
    if (isEditableTarget(originOf(e))) return
    this.editor.dispatch({ type: 'keyboard', name: 'key_up', key: e.key, code: e.code, ...this.mods(e) })
  }

  private onBlur = () => {
    this.editor.interrupt()
  }

  get isPointerInside() {
    return this.lastPointerInside
  }

  dispose() {
    for (const d of this.disposers.splice(0)) d()
  }
}
