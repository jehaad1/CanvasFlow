import { createComponent, createContext, createEffect, createSignal, onCleanup, onMount, splitProps, useContext } from 'solid-js'
import type { Accessor, JSX } from 'solid-js'
import { insert } from 'solid-js/web'
import type { Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp } from 'canvasflow/dom'
import type { CanvasFlowUI } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import type { FlowHandle, FlowMountHandler, FlowOptions, MountUI } from '../bindings/shared'
import { createSelection, followOptions, HOST_STYLE, mountFlow, SELECTORS, shallowEqual } from '../bindings/shared'

export * from 'canvasflow'
export type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
export type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
export { shallowEqual }
export type { FlowHandle, FlowMountHandler, FlowOptions } from '../bindings/shared'

/** What `useCanvasFlow()` returns inside a canvas. */
export interface CanvasFlowContext {
  app: CanvasFlowApp
  editor: Editor
  ui: CanvasFlowUI | null
}

const Context = /* @__PURE__ */ createContext<CanvasFlowContext>()

export interface CanvasFlowProps extends FlowOptions {
  /** Called once the canvas is ready. Return a cleanup function if you need one. */
  onMount?: FlowMountHandler
  class?: string
  style?: JSX.CSSProperties | string
  /** Rendered inside the provider once the canvas is ready (hooks work there). Use for your own panels. */
  children?: JSX.Element
}

function create(mountUi: MountUI | null) {
  return function CanvasFlow(props: CanvasFlowProps): JSX.Element {
    // Nothing to draw on the server: the canvas appears when the page runs.
    if (typeof document === 'undefined') return null
    const host = document.createElement('div')
    host.setAttribute('data-canvasflow', '')
    host.style.cssText = HOST_STYLE
    createEffect(() => {
      // Start from the base every time, so a class or style that is dropped later is dropped from the element too.
      host.className = props.class ?? ''
      const style = props.style
      host.style.cssText = HOST_STYLE
      if (typeof style === 'string') host.style.cssText = `${HOST_STYLE};${style}`
      else if (style) for (const [key, value] of Object.entries(style)) host.style.setProperty(key, String(value))
    })
    let handle: FlowHandle | null = null
    let follow: ReturnType<typeof followOptions> | null = null
    onMount(() => {
      // Options are read once, when the canvas mounts (the way a ref is); `dir` and `readonly` follow changes below.
      // `splitProps` leaves `children` unread: it is only evaluated inside the provider, where the context exists.
      const [local, options] = splitProps(props, ['onMount', 'class', 'style', 'children'])
      const ready = local.onMount
      const flowOptions: FlowOptions = mountUi ? { ...options } : { ...options, ui: false }
      handle = mountFlow(host, mountUi, flowOptions)
      const mounted = handle
      follow = followOptions(mounted, { dir: options.dir, readonly: options.readonly })
      // Children go after the canvas, inside the provider: a marker after `.cf-root` keeps `insert` from touching the canvas.
      const context: CanvasFlowContext = { app: mounted.app, editor: mounted.editor, ui: mounted.ui }
      const marker = document.createComment('')
      host.appendChild(marker)
      insert(host, () => createComponent(Context.Provider, { value: context, get children() { return props.children } }), marker)
      // Registered before the app's handler runs, so a handler that throws still gets the canvas unmounted.
      let cleanup: unknown
      onCleanup(() => {
        if (typeof cleanup === 'function') cleanup()
        marker.remove()
        follow = null
        mounted.destroy()
      })
      cleanup = ready?.(mounted.editor, mounted.app, mounted.ui)
    })
    // `dir` and `readonly` follow later changes (an omitted one = its default).
    createEffect(() => {
      const next = { dir: props.dir, readonly: props.readonly }
      follow?.(next)
    })
    return host
  }
}

/**
 * Drop-in canvas with the default UI.
 *
 * ```tsx
 * <CanvasFlow persistenceKey="board" onMount={(editor) => editor.zoomToFit()} />
 * ```
 */
export const CanvasFlow = /* @__PURE__ */ create(mountUI)

/**
 * Headless canvas: never references `canvasflow/ui`, so bundlers drop the default toolbar, panels and their CSS.
 * Build your own chrome with the primitives.
 */
export const CanvasFlowCanvas = /* @__PURE__ */ create(null)

/** The canvas this component is inside. Throws outside a canvas. */
export function useCanvasFlow(): CanvasFlowContext {
  const context = useContext(Context)
  if (!context) throw new Error('[canvasflow] useEditor() must be used inside <CanvasFlow> (as a child, which mounts after the canvas is ready).')
  return context
}

/** The editor of the canvas this component is inside. */
export function useEditor(): Editor {
  return useCanvasFlow().editor
}

/**
 * A signal that follows any derived value of the editor. It changes only when the selector's result changes
 * (compared with `isEqual`, default `Object.is`) and stops with the owner.
 *
 * ```ts
 * const count = useValue((e) => e.getSelectedIds().length)
 * ```
 */
export function useValue<T>(selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Accessor<T> {
  const selection = createSelection(useEditor(), selector, isEqual)
  // The default equality: the selection hands back the same reference until the value changes, so dependents re-run only for a real change.
  const [value, setValue] = createSignal<T>(selection.get())
  onCleanup(selection.subscribe(() => setValue(() => selection.get())))
  return value
}

/** Listen to an editor event until the owner is disposed. */
export function useEditorEvent<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): void {
  onCleanup(useEditor().on(event, handler))
}

/** Convenience primitives. */
export const useSelectedIds = () => useValue(SELECTORS.selectedIds, shallowEqual)
export const useTool = () => useValue(SELECTORS.tool)
export const useCamera = () => useValue(SELECTORS.camera, shallowEqual)
export const useCanUndo = () => useValue(SELECTORS.canUndo)
export const useCanRedo = () => useValue(SELECTORS.canRedo)
export const useTheme = () => useValue(SELECTORS.theme)
export const useDirection = () => useValue(SELECTORS.direction)
