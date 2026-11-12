import { onCleanup, onMount, useEffect, useExternalStore, useSignal } from '@shadow-js/core'
import type { Accessor } from '@shadow-js/core'
import type { Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp } from 'canvasflow/dom'
import type { CanvasFlowUI } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import type { FlowHandle, FlowMountHandler, FlowOptions, MountUI } from '../bindings/shared'
import { createSelection, followOptions, HOST_STYLE, mountFlow, runMountHandler, SELECTORS, shallowEqual } from '../bindings/shared'

export * from 'canvasflow'
export type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
export type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
export { shallowEqual }
export type { FlowHandle, FlowMountHandler, FlowOptions } from '../bindings/shared'

export interface CanvasFlowProps extends FlowOptions {
  /** Called once the canvas is ready. Return a cleanup function if you need one. */
  onMount?: FlowMountHandler
  class?: string
  style?: string
}

/** The editor of a canvas as a signal: `undefined` until the canvas has mounted. */
export type EditorSource = Accessor<Editor | null | undefined>

function create(mountUi: MountUI | null) {
  return function CanvasFlow(props: CanvasFlowProps): HTMLElement {
    // ShadowJS components return real DOM: the host element is the component's result, and the canvas mounts into it.
    const host = document.createElement('div')
    host.setAttribute('data-canvasflow', '')
    const hostStyle = () => (props.style === undefined ? HOST_STYLE : `${HOST_STYLE};${props.style}`)
    let appliedStyle = hostStyle()
    let appliedClass = props.class
    host.style.cssText = appliedStyle
    if (appliedClass !== undefined) host.className = appliedClass
    onMount(() => {
      // `class` and `style` follow later changes (a dropped one is dropped from the element too); only a change is written.
      useEffect(() => {
        const css = hostStyle()
        if (css !== appliedStyle) host.style.cssText = appliedStyle = css
        if (props.class !== appliedClass) host.className = props.class ?? ''
        appliedClass = props.class
      })
      // Options are read once, when the canvas mounts (the way a ref is); `dir` and `readonly` follow later changes below.
      const { onMount: ready, class: _class, style: _style, ...options } = props
      const handle: FlowHandle = mountFlow(host, mountUi, mountUi ? options : { ...options, ui: false })
      // An omitted `dir` or `readonly` means its default, the same rule as every other binding.
      const follow = followOptions(handle, { dir: props.dir, readonly: props.readonly })
      useEffect(() => {
        follow({ dir: props.dir, readonly: props.readonly })
      })
      const cleanup = runMountHandler(handle, ready)
      return () => {
        cleanup?.()
        handle.destroy()
      }
    })
    return host
  }
}

/**
 * Drop-in canvas with the default UI. Pass `onMount` to get the editor.
 *
 * ```tsx
 * const [editor, setEditor] = useSignal<Editor | null>(null);
 * <CanvasFlow persistenceKey="board" onMount={(e) => setEditor(e)} />
 * ```
 */
export const CanvasFlow = /* @__PURE__ */ create(mountUI)

/** Headless canvas: never references `canvasflow/ui`, so bundlers drop the default toolbar, panels and their CSS. */
export const CanvasFlowCanvas = /* @__PURE__ */ create(null)

/**
 * A signal that follows any derived value of an editor. `editor` is the signal you set from `onMount`; the value is
 * `undefined` until it is set. It changes only when the selector's result changes (compared with `isEqual`, default `Object.is`).
 *
 * ```ts
 * const count = useValue(editor, (e) => e.getSelectedIds().length)
 * ```
 */
export function useValue<T>(editor: EditorSource, selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Accessor<T | undefined> {
  const [selection, setSelection] = useSignal<ReturnType<typeof createSelection<T>> | undefined>(undefined)
  useEffect(() => {
    const current = editor()
    if (current) setSelection(() => createSelection(current, selector, isEqual))
    else setSelection(undefined)
  })
  const value = useExternalStore<T | undefined>(
    (notify) => {
      const current = selection()
      return current ? current.subscribe(notify) : () => {}
    },
    () => selection()?.get(),
  )
  return value
}

/** Listen to an editor event for the owner's lifetime. */
export function useEditorEvent<K extends keyof EditorEvents>(editor: EditorSource, event: K, handler: (payload: EditorEvents[K]) => void): void {
  useEffect(() => {
    const current = editor()
    if (!current) return
    const off = current.on(event, handler)
    onCleanup(off)
  })
}

/** Convenience signals for the common values. */
export const useSelectedIds = (editor: EditorSource) => useValue(editor, SELECTORS.selectedIds, shallowEqual)
export const useTool = (editor: EditorSource) => useValue(editor, SELECTORS.tool)
export const useCamera = (editor: EditorSource) => useValue(editor, SELECTORS.camera, shallowEqual)
export const useCanUndo = (editor: EditorSource) => useValue(editor, SELECTORS.canUndo)
export const useCanRedo = (editor: EditorSource) => useValue(editor, SELECTORS.canRedo)
export const useTheme = (editor: EditorSource) => useValue(editor, SELECTORS.theme)
export const useDirection = (editor: EditorSource) => useValue(editor, SELECTORS.direction)
