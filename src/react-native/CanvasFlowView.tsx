import { createContext, forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { AccessibilityInfo, Appearance, Platform, StyleSheet, TextInput, View } from 'react-native'
import type { GestureResponderEvent, LayoutChangeEvent, PointerEvent as NativePointerEvent, StyleProp, ViewStyle } from 'react-native'
import Svg, { Defs, G } from 'react-native-svg'
import type { Editor, EditorEvents, EditorOptions, PointerType, ShapeRecord, TextEditInfo, TextMeasurer, Theme } from 'canvasflow'
import { Box, createEditor, darkTheme, getOverlayNodes, lightTheme, Mat, physicalAlign, resolveColor } from 'canvasflow'
import { SELECTORS, shallowEqual } from './selectors'
import type { NativePaintContext } from './SvgNode'
import { renderNode } from './SvgNode'

export const NATIVE_FONTS: Record<string, string> = /* @__PURE__ */ Platform.select({
  ios: { hand: 'Bradley Hand', sans: 'System', serif: 'Georgia', mono: 'Menlo' },
  android: { hand: 'casual', sans: 'sans-serif', serif: 'serif', mono: 'monospace' },
  default: { hand: 'cursive', sans: 'sans-serif', serif: 'serif', mono: 'monospace' },
}) as Record<string, string>

const EditorContext = createContext<Editor | null>(null)

export function useEditor(): Editor {
  const e = useContext(EditorContext)
  if (!e) throw new Error('[canvasflow] useEditor() must be used inside <CanvasFlowView>.')
  return e
}

/** Subscribe to a derived value (re-renders only when it changes). */
export function useValue<T>(selector: (e: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const editor = useEditor()
  const sel = useRef(selector)
  sel.current = selector
  const cache = useRef<{ v: T } | null>(null)
  const get = () => {
    const v = sel.current(editor)
    if (cache.current && isEqual(cache.current.v, v)) return cache.current.v
    cache.current = { v }
    return v
  }
  // A stable `subscribe`: a new function each render would make React unsubscribe and subscribe again every time.
  const subscribe = useCallback((cb: () => void) => editor.subscribe(cb), [editor])
  return useSyncExternalStore(subscribe, get, get)
}

/** Listen to an editor event for the component's lifetime. */
export function useEditorEvent<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): void {
  const editor = useEditor()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => editor.on(event, (p) => ref.current(p)), [editor, event])
}

/** Convenience hooks, the same as in the other bindings. */
export const useSelectedIds = () => useValue(SELECTORS.selectedIds, shallowEqual)
export const useTool = () => useValue(SELECTORS.tool)
export const useCamera = () => useValue(SELECTORS.camera, shallowEqual)
export const useCanUndo = () => useValue(SELECTORS.canUndo)
export const useCanRedo = () => useValue(SELECTORS.canRedo)
export const useTheme = () => useValue(SELECTORS.theme)
export const useDirection = () => useValue(SELECTORS.direction)

export { shallowEqual }

/**
 * The editor is made once from the editor options (change `key` to rebuild it). Followed after mount: `editor`
 * (replaces the owned one), `readonly` (omitted = writable), `themes`, `fonts`, `pointerType`, `followSystemTheme`.
 */
export interface CanvasFlowViewProps extends EditorOptions {
  /** Use an existing editor (e.g. created by your app for sync/persistence). */
  editor?: Editor
  style?: StyleProp<ViewStyle>
  themes?: { light?: Theme; dark?: Theme }
  /** Font family per font token (defaults to platform fonts). */
  fonts?: Record<string, string>
  measurer?: TextMeasurer
  /**
   * Follow the system color scheme (`Appearance`), now and when it changes, until the user picks a theme with the "dark mode" action
   * (default true, like the web). `false` starts light. A theme set in `initialState` wins at start.
   */
  followSystemTheme?: boolean
  /**
   * Forces the type of every contact: `touch` or `pen` (Apple Pencil / stylus-first apps). Omitted (the default), the type comes
   * from each contact: with pointer events a Pencil is a `pen` and a finger a `touch` (see `inputEvents`); on the responder path
   * (which carries no type) every contact is a `touch`. Given, it wins on both paths, as it always did.
   */
  pointerType?: PointerType
  /**
   * Which of React Native's two input systems feeds the editor; never both for one contact.
   * - `'responder'` (default): responder events only, as before pointer events existed (every contact is a touch unless `pointerType`
   *   says otherwise). The default until the pointer path has been verified on devices.
   * - `'auto'`: responder events until the first pointer event arrives, pointer events from then on.
   * - `'pointer'`: pointer events only (a Pencil is a pen, a finger a finger, palm rejection). The responder events are ignored.
   */
  inputEvents?: 'auto' | 'pointer' | 'responder'
  onReady?: (editor: Editor) => void | (() => void)
  /** Native UI rendered above the canvas (toolbars, sheets…); hooks work inside. */
  children?: ReactNode
}

/** One contact on the pointer path. `type` is what the editor was told, `at` when it was last heard from. */
interface TrackedPointer {
  x: number
  y: number
  type: PointerType
  at: number
}

/**
 * A pen with no event for this long is taken as lost (its up never came): the next contact may take over, so a lost release cannot
 * reject every finger forever. A Pencil held still still reports force changes, so a live stroke is far younger than this.
 */
const PEN_STALE_MS = 5000

export interface CanvasFlowViewHandle {
  editor: Editor
}

const mods = (n: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => ({ shiftKey: !!n.shiftKey, altKey: !!n.altKey, ctrlKey: !!n.ctrlKey, metaKey: !!n.metaKey })

/**
 * Editors made while rendering, not yet taken by a mounted view, by the props that made them. A development Strict Mode renders a
 * component twice and calls `useMemo` twice; each call would make an editor of its own and the one React throws away would never
 * be disposed. Both calls share the props object, so the second finds the first's editor.
 */
const rendered = /* @__PURE__ */ new WeakMap<object, Editor>()

/**
 * The mounted view that owns each editor it made. One element object can be placed twice in a tree (`{el}{el}`): both renders find
 * the same props object, so the second would take the first's editor. The view that finds its editor owned by another asks for a
 * fresh one instead.
 */
const owners = /* @__PURE__ */ new WeakMap<Editor, object>()

const ShapeView = /* @__PURE__ */ memo(function ShapeView({ shape, editing, ctx, editor }: { shape: ShapeRecord; editing: boolean; direction: string; ctx: NativePaintContext; editor: Editor }) {
  const node = editor.getRenderNode(shape, { isEditing: editing })
  const m = editor.getShapePageTransform(shape)
  return (
    <G transform={`matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`} opacity={shape.opacity}>
      {renderNode(node, ctx, shape.id)}
    </G>
  )
})

/**
 * CanvasFlow for React Native: renders with react-native-svg, multi-touch pinch/pan, long-press
 * context events, native TextInput editing. Same editor, shapes, tools and sync as the web.
 */
export const CanvasFlowView = forwardRef<CanvasFlowViewHandle, CanvasFlowViewProps>(function CanvasFlowView(props, ref) {
  const { editor: external, style, themes, fonts, measurer, pointerType: forcedType, inputEvents = 'responder', followSystemTheme, onReady, children, ...options } = props
  // The responder path has no contact type: it is a finger unless the prop says otherwise (unchanged).
  const pointerType: PointerType = forcedType ?? 'touch'
  const [again, askAgain] = useReducer((n: number) => n + 1, 0)
  const self = useRef<object>({})
  const editor = useMemo(() => {
    if (external) return external
    const made = rendered.get(props)
    if (made && !made.disposed) return made
    const scheme = followSystemTheme !== false ? Appearance.getColorScheme() : null
    const created = createEditor({ measurer, ...options, initialState: { theme: scheme === 'dark' ? 'dark' : 'light', ...options.initialState } })
    rendered.set(props, created)
    return created
  }, [external, again])
  useImperativeHandle(ref, () => ({ editor }), [editor])
  const [, force] = useReducer((n: number) => n + 1, 0)
  const origin = useRef({ x: 0, y: 0 })
  const viewRef = useRef<{ measureInWindow(cb: (x: number, y: number) => void): void } | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  // Touch → editor pointer events (each finger is its own pointer; the core handles pinch).
  const active = useRef(new Map<string, { x: number; y: number }>())
  // A finger we stop tracking is canceled in the editor too, or the core would keep it pressed (stuck pinch or drag).
  const drop = (id: string) => {
    const point = active.current.get(id)
    active.current.delete(id)
    if (point) editor.dispatch({ type: 'pointer', name: 'pointer_cancel', point: { ...point, z: 0.5 }, pointerId: Number(id) + 1, button: 0, pointerType, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }
  // The pointer path's own contacts, by the pointerId React Native reports, and the touches it turned away (palm rejection).
  const pointers = useRef(new Map<number, TrackedPointer>())
  const rejected = useRef(new Set<number>())
  // Auto mode: set by the first pointer event, for good. Until then the responder events feed the editor.
  const sawPointer = useRef(false)
  const dropPointer = (id: number) => {
    const p = pointers.current.get(id)
    pointers.current.delete(id)
    if (p) editor.dispatch({ type: 'pointer', name: 'pointer_cancel', point: { x: p.x, y: p.y, z: 0.5 }, pointerId: id, button: 0, pointerType: p.type, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
  }
  // Every contact of either path is let go: the editor must not keep a finger pressed that this view no longer tracks.
  const releaseAll = () => {
    for (const id of Array.from(active.current.keys())) drop(id)
    for (const id of Array.from(pointers.current.keys())) dropPointer(id)
    rejected.current.clear()
  }

  // Strict Mode runs an effect, cleans it up and runs it again on the same editor: disposing at once would hand the second run a dead editor.
  const pendingDispose = useRef<{ editor: Editor; cancelled: boolean } | null>(null)
  useEffect(() => {
    // Only a re-run on the same editor rescues it; a replaced editor still gets disposed.
    if (pendingDispose.current?.editor === editor) pendingDispose.current.cancelled = true
    pendingDispose.current = null
    // Mounted: from here on the view owns this editor, and a later render of the same element makes its own.
    if (rendered.get(props) === editor) rendered.delete(props)
    if (!external) {
      // Another mounted view already owns it (the same element twice in one tree): make this one its own.
      const owner = owners.get(editor)
      if (owner && owner !== self.current) return void askAgain()
      owners.set(editor, self.current)
    }
    let frame: ReturnType<typeof requestAnimationFrame> | null = null
    const off = editor.subscribe(() => {
      if (frame === null) frame = requestAnimationFrame(() => ((frame = null), force()))
    })
    const cleanup = onReady?.(editor)
    return () => {
      off()
      if (frame !== null) cancelAnimationFrame(frame)
      // Unmounted (or handed another editor) mid-gesture: the editor may live on (an external one), so it must not keep a finger pressed.
      releaseAll()
      if (typeof cleanup === 'function') cleanup()
      if (!external) {
        if (owners.get(editor) === self.current) owners.delete(editor)
        const pending = { editor, cancelled: false }
        pendingDispose.current = pending
        void Promise.resolve().then(() => pending.cancelled || editor.dispose())
      }
    }
  }, [editor])
  // Switching the input system while a contact is down would leave it pressed: the old path's contacts end here.
  useEffect(() => releaseAll, [inputEvents])
  // The editor needs the size of the view: a replaced editor was never told, and no new layout comes for it.
  useEffect(() => {
    if (size.w > 0) editor.setViewport(size.w, size.h)
  }, [editor, size])
  // The system's reduced-motion setting, like `prefers-reduced-motion` on the web (the camera stops animating).
  useEffect(() => {
    let live = true
    const apply = (reduce: boolean) => live && !editor.disposed && editor.updateState({ reduceMotion: reduce })
    AccessibilityInfo.isReduceMotionEnabled().then(apply, () => {})
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', apply)
    return () => {
      live = false
      sub.remove()
    }
  }, [editor])
  // The system color scheme, like `prefers-color-scheme` on the web: followed until the user picks a theme themselves.
  const follow = useRef(followSystemTheme !== false)
  follow.current = followSystemTheme !== false
  useEffect(() => {
    let picked = false
    const offAction = editor.on('action', ({ id }) => {
      if (id === 'toggle-dark-mode') picked = true
    })
    const sub = Appearance.addChangeListener(({ colorScheme }) => {
      if (!picked && follow.current && !editor.disposed) editor.setTheme(colorScheme === 'dark' ? 'dark' : 'light')
    })
    return () => {
      offAction()
      sub.remove()
    }
  }, [editor])
  // `readonly` can change while the view is up (the editor itself is made once).
  useEffect(() => {
    // Omitted means writable, like the web bindings; an external editor's mode belongs to its owner.
    if (!external) editor.setReadonly(options.readonly ?? false)
  }, [editor, external, options.readonly])

  const theme = (editor.state.theme === 'dark' ? themes?.dark ?? darkTheme : themes?.light ?? lightTheme) as Theme
  const fontMap = { ...NATIVE_FONTS, ...fonts }
  // Shapes are memoized on `ctx`, so a changed theme or `fonts` prop must produce a new context (compared by content: an inline `fonts` object is a new identity each render).
  const fontKey = JSON.stringify(fontMap)
  const ctxRef = useRef<{ ctx: NativePaintContext; fontKey: string } | null>(null)
  if (!ctxRef.current || ctxRef.current.ctx.theme !== theme || ctxRef.current.fontKey !== fontKey) {
    let n = 0
    ctxRef.current = { ctx: { theme, font: (f) => fontMap[f] ?? f, patterns: new Map(), uid: () => `c${++n}` }, fontKey }
  }
  const ctx = ctxRef.current.ctx

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setSize({ w: width, h: height })
    editor.setViewport(width, height)
    measureOrigin()
  }
  // The window position changes without a layout (parent ScrollView scroll, screen transition), so it is measured again on every grant.
  const measureOrigin = () => viewRef.current?.measureInWindow?.((x: number, y: number) => (origin.current = { x, y }))
  // A pointer event's position in the canvas view: offsetX/Y are relative to the target (the surface), so they cannot go stale;
  // clientX/Y (window coordinates) minus the measured origin is the fallback.
  const localPoint = (n: NativePointerEvent['nativeEvent']): { x: number; y: number } | null => {
    if (Number.isFinite(n.offsetX) && Number.isFinite(n.offsetY)) return { x: n.offsetX, y: n.offsetY }
    if (Number.isFinite(n.clientX) && Number.isFinite(n.clientY)) return { x: n.clientX - origin.current.x, y: n.clientY - origin.current.y }
    return null
  }

  // One physical contact reaches the editor through one system. In `auto` the responder path serves until the first pointer event.
  const usePointerPath = () => (inputEvents === 'responder' ? false : inputEvents === 'pointer' || sawPointer.current)

  const dispatch = (name: 'pointer_down' | 'pointer_move' | 'pointer_up' | 'pointer_cancel', e: GestureResponderEvent, grant = false) => {
    // The responder system keeps claiming the touch (so a parent ScrollView cannot steal it), but its events feed nothing once pointer events do.
    if (usePointerPath()) return
    // Grant opens a new responder session: whatever was tracked before it is over.
    if (grant) {
      for (const id of Array.from(active.current.keys())) drop(id)
      measureOrigin()
    }
    const touches = name === 'pointer_move' ? e.nativeEvent.touches : e.nativeEvent.changedTouches
    // A finger the system no longer reports (its up was lost) must not block the next one that reuses its identifier.
    const present = new Set<string>()
    for (const t of e.nativeEvent.touches) present.add(String(t.identifier))
    for (const t of e.nativeEvent.changedTouches) present.add(String(t.identifier))
    for (const id of Array.from(active.current.keys())) if (!present.has(id)) drop(id)
    for (const t of touches) {
      const id = String(t.identifier)
      // Grant and Start both report the first finger, Release and End both its lifting: each finger goes down and up once.
      if (name === 'pointer_down') {
        if (active.current.has(id)) continue
      } else if (!active.current.has(id)) continue
      // locationX/Y are relative to the canvas view itself, so they cannot go stale; pageX/Y minus the measured origin is the fallback.
      const loc = t as unknown as { locationX?: number; locationY?: number }
      const local = Number.isFinite(loc.locationX) && Number.isFinite(loc.locationY)
      const x = local ? loc.locationX! : t.pageX - origin.current.x
      const y = local ? loc.locationY! : t.pageY - origin.current.y
      if (name === 'pointer_up' || name === 'pointer_cancel') active.current.delete(id)
      else active.current.set(id, { x, y })
      const force = (t as unknown as { force?: number }).force
      editor.dispatch({
        type: 'pointer',
        name,
        point: { x, y, z: pointerType === 'pen' && force ? Math.min(1, force) : 0.5 },
        pointerId: Number(t.identifier) + 1,
        button: 0,
        pointerType,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      })
    }
    // A cancel ends the whole session, also for a finger it did not list: the editor must not keep it pressed.
    if (name === 'pointer_cancel') for (const id of Array.from(active.current.keys())) drop(id)
  }

  /**
   * The pointer-event path (W3C pointer events on View, `onPointerDown/Move/Up/Cancel`). Assumed from React Native's documented API
   * (checked against the 0.88 typings, not on a device): `nativeEvent.pointerType` is 'touch' | 'pen' | 'mouse', `pointerId` is
   * stable for a contact from its down to its up/cancel, `pressure` is 0..1, and `offsetX/Y` are relative to the event target (the
   * drawing surface: its only child, the Svg, is `pointerEvents="none"`). Everything else mirrors the web InputManager, and the
   * rules the core already applies (pen mode on the first pen event, fingers pan in pen mode, two fingers pinch) are left to it.
   */
  const onPointer = (name: 'pointer_down' | 'pointer_move' | 'pointer_up' | 'pointer_cancel', e: NativePointerEvent) => {
    if (inputEvents === 'responder') return
    const n = e.nativeEvent
    const id = n.pointerId
    if (!Number.isFinite(id)) return
    // The first pointer event settles auto mode. A responder contact that raced ahead of it (the responder grant may land before the
    // pointer down of the same contact) is canceled, and the pointer path takes the contact from its own down: never both.
    if (!sawPointer.current) {
      sawPointer.current = true
      for (const k of Array.from(active.current.keys())) drop(k)
    }
    const tracked = pointers.current.get(id)
    // A contact keeps the type it went down with; a new one is what the device says (or what the prop forces).
    const type: PointerType = tracked?.type ?? forcedType ?? (n.pointerType === 'pen' ? 'pen' : n.pointerType === 'mouse' ? 'mouse' : 'touch')
    const p = localPoint(n) ?? tracked
    const send = (z?: number) =>
      editor.dispatch({ type: 'pointer', name, point: { x: p!.x, y: p!.y, z }, pointerId: id, button: type === 'mouse' && Number.isFinite(n.button) ? n.button : 0, pointerType: type, ...mods(n) })

    if (name === 'pointer_up' || name === 'pointer_cancel') {
      if (rejected.current.delete(id) || !tracked) return
      pointers.current.delete(id)
      return void send(undefined)
    }
    if (!p) return
    // The web sends the pen's pressure (0 counts as unreported); everything else is 0.5.
    const z = type === 'pen' && n.pressure > 0 ? Math.min(1, n.pressure) : 0.5

    if (name === 'pointer_move') {
      if (rejected.current.has(id)) return
      if (tracked) {
        tracked.x = p.x
        tracked.y = p.y
        tracked.at = Date.now()
      } else if (type === 'touch' || pointers.current.size > 0) {
        // Only a mouse or a hovering pen moves the hover (a pen, by being seen, turns pen mode on, like the web), and not while a contact
        // is down: the core pans with the latest move it is given, whoever's it is.
        return
      }
      return void send(z)
    }

    // pointer_down. If its up was lost, this id starts over.
    measureOrigin()
    if (tracked) dropPointer(id)
    rejected.current.delete(id)
    const now = Date.now()
    for (const [k, v] of Array.from(pointers.current)) {
      // A pen gone quiet is lost, not down.
      if (v.type === 'pen' && now - v.at > PEN_STALE_MS) dropPointer(k)
      // The pen lands: whatever the hand rested on the glass before it (a palm that already pans or pinches) is over, and stays ignored.
      else if (type === 'pen' && v.type === 'touch') (dropPointer(k), rejected.current.add(k))
    }
    // Palm rejection: a touch that starts while a pen is down is ignored from its down to its up.
    if (type === 'touch' && Array.from(pointers.current.values()).some((v) => v.type === 'pen')) return void rejected.current.add(id)
    pointers.current.set(id, { x: p.x, y: p.y, type, at: now })
    // Like the web's setPointerCapture: a drag that leaves the view keeps reporting. Assumed present on the host instance (typed
    // on ReactNativeElement); older hosts lack it, so it is optional and never allowed to throw.
    try {
      ;(e.currentTarget as unknown as { setPointerCapture?: (id: number) => void } | null)?.setPointerCapture?.(id)
    } catch {
      // No capture: moves arrive while the contact is over the view, as they would without it.
    }
    send(z)
  }

  const editingId = editor.state.editingId
  // The same shapes keep the same elements, so a camera move re-renders one group and none of the shapes in it.
  const shapes = editor.getDrawnShapes(Box.expand(editor.getViewportPageBounds(), 300 / editor.zoom))
  const drawn = useRef<{ shapes: ShapeRecord[]; with: unknown[]; views: ReactNode[] } | null>(null)
  // Labels with no direction of their own follow the document's: a flip draws them again though no record changed.
  const { direction } = editor.state
  const drawnWith = [editor, ctx, editingId, direction]
  const was = drawn.current
  if (!was || was.shapes.length !== shapes.length || was.with.some((v, i) => v !== drawnWith[i]) || was.shapes.some((s, i) => s !== shapes[i])) {
    drawn.current = { shapes, with: drawnWith, views: shapes.map((s) => <ShapeView key={s.id} shape={s} editing={s.id === editingId} direction={direction} ctx={ctx} editor={editor} />) }
  }
  const cam = editor.camera
  const overlay = getOverlayNodes(editor, { coarse: true })
  const bg = resolveColor(theme, editor.getCurrentPage().background || 'background')

  return (
    <EditorContext.Provider value={editor}>
      <View ref={viewRef as never} style={[styles.root, { backgroundColor: bg }, style]} onLayout={onLayout}>
        {/* The label sits on the drawing surface, not on the root: an accessible parent hides its children (the text input, the app's toolbars) from VoiceOver and TalkBack. */}
        <View
          accessible
          accessibilityLabel="Canvas"
          style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={(e) => dispatch('pointer_down', e, true)}
          onResponderStart={(e) => dispatch('pointer_down', e)}
          onResponderMove={(e) => dispatch('pointer_move', e)}
          onResponderEnd={(e) => dispatch('pointer_up', e)}
          onResponderRelease={(e) => dispatch('pointer_up', e)}
          onResponderTerminate={(e) => dispatch('pointer_cancel', e)}
          onPointerDown={inputEvents === 'responder' ? undefined : (e) => onPointer('pointer_down', e)}
          onPointerMove={inputEvents === 'responder' ? undefined : (e) => onPointer('pointer_move', e)}
          onPointerUp={inputEvents === 'responder' ? undefined : (e) => onPointer('pointer_up', e)}
          onPointerCancel={inputEvents === 'responder' ? undefined : (e) => onPointer('pointer_cancel', e)}
        >
          {size.w > 0 && (
            <Svg width={size.w} height={size.h} pointerEvents="none">
              <G transform={`scale(${cam.z}) translate(${cam.x} ${cam.y})`}>
                {drawn.current!.views}
              </G>
              {overlay.map((n, i) => renderNode(n, ctx, `o${i}`))}
              <Defs>{[...ctx.patterns.values()]}</Defs>
            </Svg>
          )}
        </View>
        <NativeTextEditor editor={editor} theme={theme} fonts={fontMap} />
        {children}
      </View>
    </EditorContext.Provider>
  )
})

/** Native TextInput placed over the shape being edited (IME, autocorrect, dictation all work). */
function NativeTextEditor({ editor, theme, fonts }: { editor: Editor; theme: Theme; fonts: Record<string, string> }) {
  const id = editor.state.editingId
  const shape = id ? editor.getShape(id) : undefined
  const util = shape ? editor.getShapeUtil(shape) : undefined
  const info = shape && util?.getTextEditInfo?.(shape)
  if (!shape || !info) return null
  // Keyed by the shape: each edit starts from that shape's own text, never from the one edited before it.
  return <TextEditorInput key={shape.id} editor={editor} theme={theme} fonts={fonts} shape={shape} info={info} text={util?.getText ? util.getText(shape) : ''} />
}

function TextEditorInput({ editor, theme, fonts, shape, info, text }: { editor: Editor; theme: Theme; fonts: Record<string, string>; shape: ShapeRecord; info: TextEditInfo; text: string }) {
  const [value, setValue] = useState(text)
  const dir = editor.resolveDirection(info.dir, value)
  const z = editor.zoom
  const cam = editor.camera
  const m = Mat.compose(Mat.scale(z), Mat.translate(cam.x, cam.y), editor.getShapePageTransform(shape), Mat.translate(info.box.x, info.box.y))
  return (
    <TextInput
      autoFocus
      multiline
      value={value}
      onChangeText={(t) => {
        setValue(t)
        editor.updateShapeText(shape.id, t)
      }}
      onBlur={() => editor.stopEditing()}
      placeholder={info.placeholder}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: Math.max(info.box.w * z, 40),
        minHeight: info.box.h * z,
        padding: 0,
        // `m.e`/`m.f` is where the box's top-left lands, so the turn is about that corner (a view turns about its center by default).
        transformOrigin: 'top left',
        transform: [{ translateX: m.e }, { translateY: m.f }, { rotate: `${Math.atan2(m.b, m.a)}rad` }],
        fontFamily: fonts[info.style.font] ?? info.style.font,
        fontSize: info.style.fontSize * z,
        lineHeight: info.style.fontSize * info.style.lineHeight * z,
        color: resolveColor(theme, info.color),
        // Start and end are logical: the drawn label lands them on the physical side of its direction, and so must the input.
        textAlign: physicalAlign(info.align, dir),
        writingDirection: dir,
        textAlignVertical: 'top',
      }}
    />
  )
}

const styles = /* @__PURE__ */ StyleSheet.create({
  root: { flex: 1, overflow: 'hidden' },
})
