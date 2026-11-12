'use client'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Editor, EditorEvents, HtmlNode } from 'canvasflow'
import type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
import type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import { followOptions, mountFlow, runMountHandler, shallowEqual } from '../bindings/shared'

export * from 'canvasflow'
export type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
export type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
/** Shallow array/object/Set/Map/Date equality for useValue. */
export { shallowEqual }

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

interface Ctx {
  app: CanvasFlowApp
  editor: Editor
  ui: CanvasFlowUI | null
}

const CanvasFlowContext = createContext<Ctx | null>(null)

/**
 * Props are read once, when the canvas mounts (change `key` to remount with new ones), except `dir` and `readonly`,
 * which follow later changes; an omitted one means its default (`'auto'`, `false`).
 */
export interface CanvasFlowProps extends Omit<CanvasFlowOptions, 'editor'> {
  /** Default UI (toolbar, style panel, menus…). `false` = headless canvas; an object configures it. */
  ui?: boolean | UIOptions
  /** Called once the canvas is ready. Return a cleanup function if needed. */
  onMount?: (editor: Editor, app: CanvasFlowApp, ui: CanvasFlowUI | null) => void | (() => void)
  className?: string
  style?: CSSProperties
  /** Rendered inside the provider (hooks work there). Use for your own panels. */
  children?: ReactNode
}

type MountUI = (app: CanvasFlowApp, options: UIOptions) => CanvasFlowUI

function useCanvasFlowMount(mount: MountUI | null, { ui = true, onMount, className, style, children, ...options }: CanvasFlowProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const onMountRef = useRef(onMount)
  onMountRef.current = onMount
  // Options are read once (like a ref); change `key` to remount with new options. `dir` and `readonly` follow later changes (an omitted one = its default).
  const follow = useRef<ReturnType<typeof followOptions> | null>(null)
  const optsRef = useRef(options)
  const uiRef = useRef(ui)

  useIsoLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const handle = mountFlow(el, mount, { ...optsRef.current, ui: mount ? uiRef.current : false })
    follow.current = followOptions(handle, optsRef.current)
    setCtx({ app: handle.app, editor: handle.editor, ui: handle.ui })
    const cleanup = runMountHandler(handle, onMountRef.current)
    return () => {
      cleanup?.()
      handle.destroy()
      follow.current = null
      setCtx(null)
    }
  }, [])
  // These two can change while the canvas is up (a language switch, a view-only mode).
  useEffect(() => {
    if (ctx) follow.current?.({ dir: options.dir, readonly: options.readonly })
  }, [ctx, options.dir, options.readonly])

  return (
    <div ref={ref} className={className} style={{ position: 'relative', width: '100%', height: '100%', ...style }} data-canvasflow="">
      {ctx && <CanvasFlowContext.Provider value={ctx}>{children}</CanvasFlowContext.Provider>}
    </div>
  )
}

/**
 * Drop-in canvas with the default UI. Works in React DOM and Next.js (client component; SSR renders an empty box).
 *
 * ```tsx
 * <CanvasFlow persistenceKey="board" onMount={(editor) => editor.zoomToFit()} />
 * ```
 */
export function CanvasFlow(props: CanvasFlowProps) {
  return useCanvasFlowMount(mountUI, props)
}

/**
 * Headless canvas: same as `<CanvasFlow ui={false}>`, but never references `canvasflow/ui`,
 * so bundlers drop the default toolbar, panels and their CSS entirely. Build your own chrome with the hooks.
 */
export function CanvasFlowCanvas(props: Omit<CanvasFlowProps, 'ui'>) {
  return useCanvasFlowMount(null, props)
}

/** Provide an editor you created yourself (headless setups, tests). */
export function CanvasFlowProvider({ app, ui = null, children }: { app: CanvasFlowApp; ui?: CanvasFlowUI | null; children?: ReactNode }) {
  // One object per app, so consumers do not re-render every time the provider's parent does.
  const value = useMemo(() => ({ app, editor: app.editor, ui }), [app, ui])
  return <CanvasFlowContext.Provider value={value}>{children}</CanvasFlowContext.Provider>
}

export function useCanvasFlow(): Ctx {
  const c = useContext(CanvasFlowContext)
  if (!c) throw new Error('[canvasflow] useEditor() must be used inside <CanvasFlow> (as a child) or <CanvasFlowProvider>.')
  return c
}

export function useEditor(): Editor {
  return useCanvasFlow().editor
}

/**
 * Subscribe to any derived value. Re-renders only when the selector's result changes
 * (compared with `isEqual`, default `Object.is`).
 *
 * ```ts
 * const count = useValue((e) => e.getSelectedIds().length)
 * ```
 */
export function useValue<T>(selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const editor = useEditor()
  const selRef = useRef(selector)
  selRef.current = selector
  const cache = useRef<{ v: T } | null>(null)
  const get = () => {
    const next = selRef.current(editor)
    if (cache.current && isEqual(cache.current.v, next)) return cache.current.v
    cache.current = { v: next }
    return next
  }
  // A stable `subscribe`: a new function each render would make React unsubscribe and subscribe again every time.
  const subscribe = useCallback((cb: () => void) => editor.subscribe(cb), [editor])
  return useSyncExternalStore(subscribe, get, get)
}

/** Listen to an editor event for the component's lifetime. */
export function useEditorEvent<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void) {
  const editor = useEditor()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => editor.on(event, (p) => ref.current(p)), [editor, event])
}

/** Convenience hooks. */
export const useSelectedIds = () => useValue((e) => e.getSelectedIds(), shallowEqual)
export const useTool = () => useValue((e) => e.state.toolId)
export const useCamera = () => useValue((e) => e.camera, shallowEqual)
export const useCanUndo = () => useValue((e) => e.canUndo)
export const useCanRedo = () => useValue((e) => e.canRedo)
export const useTheme = () => useValue((e) => e.state.theme)
export const useDirection = () => useValue((e) => e.state.direction)

/**
 * Render React inside a custom shape: return this from your ShapeUtil's `render()`.
 * The element follows the shape (position, rotation, zoom) and unmounts when the shape does.
 */
export function reactNode(opts: { key: string; w: number; h: number; x?: number; y?: number; interactive?: boolean; element: ReactNode }): HtmlNode {
  return {
    type: 'html',
    key: opts.key,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    w: opts.w,
    h: opts.h,
    interactive: opts.interactive,
    mount: (container) => {
      const root = createRoot(container as HTMLElement)
      root.render(opts.element)
      return () => queueMicrotask(() => root.unmount())
    },
  }
}
