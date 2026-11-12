import { createContext, h } from 'preact'
import type { ComponentChildren, JSX, ComponentChild } from 'preact'
import { useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import type { Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp } from 'canvasflow/dom'
import type { CanvasFlowUI } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import type { FlowMountHandler, FlowOptions, MountUI } from '../bindings/shared'
import { createSelection, followOptions, HOST_STYLE, mountFlow, runMountHandler, SELECTORS, shallowEqual } from '../bindings/shared'

export * from 'canvasflow'
export type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
export type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
export { shallowEqual }
export type { FlowHandle, FlowMountHandler, FlowOptions } from '../bindings/shared'

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

interface Ctx {
  app: CanvasFlowApp
  editor: Editor
  ui: CanvasFlowUI | null
}

const CanvasFlowContext = /* @__PURE__ */ createContext<Ctx | null>(null)

export interface CanvasFlowProps extends FlowOptions {
  /** Called once the canvas is ready. Return a cleanup function if you need one. */
  onMount?: FlowMountHandler
  class?: string
  style?: JSX.CSSProperties | string
  /** Rendered inside the provider once the canvas is ready (hooks work there). Use for your own panels. */
  children?: ComponentChildren
}

// The return type is written out: inferred, the declaration file spells out every CSS property of the host element (about 60 KB).
function useMountedCanvas(mountUi: MountUI | null, { onMount, class: className, style, children, ...options }: CanvasFlowProps): ComponentChild {
  const ref = useRef<HTMLDivElement>(null)
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const onMountRef = useRef(onMount)
  onMountRef.current = onMount
  // Options are read once (like a ref); change `key` to remount with new options. `dir` and `readonly` follow later changes (an omitted one = its default).
  const follow = useRef<ReturnType<typeof followOptions> | null>(null)
  const optionsRef = useRef(options)

  useIsoLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const handle = mountFlow(el, mountUi, mountUi ? optionsRef.current : { ...optionsRef.current, ui: false })
    follow.current = followOptions(handle, optionsRef.current)
    setCtx({ app: handle.app, editor: handle.editor, ui: handle.ui })
    const cleanup = runMountHandler(handle, onMountRef.current)
    return () => {
      cleanup?.()
      handle.destroy()
      follow.current = null
      setCtx(null)
    }
  }, [])
  useEffect(() => {
    if (ctx) follow.current?.({ dir: options.dir, readonly: options.readonly })
  }, [ctx, options.dir, options.readonly])

  return h(
    'div',
    { ref, class: className, style: typeof style === 'string' ? `${HOST_STYLE};${style}` : { position: 'relative', width: '100%', height: '100%', ...style }, 'data-canvasflow': '' },
    ctx ? h(CanvasFlowContext.Provider, { value: ctx }, children) : null,
  )
}

/**
 * Drop-in canvas with the default UI.
 *
 * ```tsx
 * <CanvasFlow persistenceKey="board" onMount={(editor) => editor.zoomToFit()} />
 * ```
 */
export function CanvasFlow(props: CanvasFlowProps): ComponentChild {
  return useMountedCanvas(mountUI, props)
}

/**
 * Headless canvas: never references `canvasflow/ui`, so bundlers drop the default toolbar, panels and their CSS.
 * Build your own chrome with the hooks.
 */
export function CanvasFlowCanvas(props: Omit<CanvasFlowProps, 'ui'>): ComponentChild {
  return useMountedCanvas(null, props)
}

/** The canvas this component is inside. Throws outside a canvas. */
export function useCanvasFlow(): Ctx {
  const c = useContext(CanvasFlowContext)
  if (!c) throw new Error('[canvasflow] useEditor() must be used inside <CanvasFlow> (as a child, which mounts after the canvas is ready).')
  return c
}

/** The editor of the canvas this component is inside. */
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
  const selectorRef = useRef(selector)
  selectorRef.current = selector
  const isEqualRef = useRef(isEqual)
  isEqualRef.current = isEqual
  const selection = useMemo(() => createSelection(editor, (e) => selectorRef.current(e), (a, b) => isEqualRef.current(a, b)), [editor])
  // Read during render, so a selector that closes over props follows them; the state only asks for a new render.
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const value = selection.get()
  const shown = useRef(value)
  shown.current = value
  useEffect(() => {
    const check = () => {
      if (!Object.is(selection.get(), shown.current)) rerender(0)
    }
    // A change between the render and this effect.
    check()
    return selection.subscribe(check)
  }, [selection])
  return value
}

/** Listen to an editor event for the component's lifetime. */
export function useEditorEvent<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): void {
  const editor = useEditor()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => editor.on(event, (p) => ref.current(p)), [editor, event])
}

/** Convenience hooks. */
export const useSelectedIds = () => useValue(SELECTORS.selectedIds, shallowEqual)
export const useTool = () => useValue(SELECTORS.tool)
export const useCamera = () => useValue(SELECTORS.camera, shallowEqual)
export const useCanUndo = () => useValue(SELECTORS.canUndo)
export const useCanRedo = () => useValue(SELECTORS.canRedo)
export const useTheme = () => useValue(SELECTORS.theme)
export const useDirection = () => useValue(SELECTORS.direction)
