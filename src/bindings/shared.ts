import type { Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
import { createCanvasFlow } from 'canvasflow/dom'
import type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'

/**
 * What every framework binding shares: how a canvas is mounted into an element, and how an editor value is
 * turned into something a framework can subscribe to. The bindings themselves only translate these into the
 * framework's own vocabulary (components, signals, stores, hooks), so they stay small and behave alike.
 *
 * This module imports the package by name, like the bindings do, so a bundle never holds two copies of the engine.
 */

/**
 * Options of a mounted canvas: everything `createCanvasFlow` takes, plus the default UI.
 *
 * Mount-only: every option is read once, when the canvas mounts (`persistenceKey`, `storage`, `label`, `themes`,
 * `followSystemTheme`, `ui`, plugins, shapes, tools…). To change one, remount (React/Preact/Vue: change the `key`).
 * Followed after mount, in every binding, by {@link followOptions}: `dir` and `readonly`.
 */
export interface FlowOptions extends Omit<CanvasFlowOptions, 'editor'> {
  /** Default UI (toolbar, style panel, menus…). `false` = headless canvas; an object configures it. */
  ui?: boolean | UIOptions
}

/**
 * Called once the canvas is ready. Return a function to run it as a cleanup when the canvas goes away; any other return value
 * is ignored, so `onMount={(editor) => setEditor(editor)}` works as written.
 */
export type FlowMountHandler = (editor: Editor, app: CanvasFlowApp, ui: CanvasFlowUI | null) => unknown

/** A mounted canvas. */
export interface FlowHandle {
  readonly app: CanvasFlowApp
  readonly editor: Editor
  /** The default UI, or null for a headless canvas. */
  readonly ui: CanvasFlowUI | null
  /** Unmount the UI and the canvas. */
  destroy(): void
}

/** `mountUI` of `canvasflow/ui`, passed in so a headless binding never references it. */
export type MountUI = (app: CanvasFlowApp, options: UIOptions) => CanvasFlowUI

/** Mount a canvas (and the default UI, when `mountUi` is given and `ui` is not `false`) into `el`. */
export function mountFlow(el: HTMLElement, mountUi: MountUI | null, { ui = true, ...options }: FlowOptions = {}): FlowHandle {
  const app = createCanvasFlow(el, options)
  let mounted: CanvasFlowUI | null = null
  try {
    mounted = mountUi && ui !== false ? mountUi(app, ui === true ? {} : ui) : null
  } catch (error) {
    // Do not leave a canvas behind that nobody holds a handle to.
    app.destroy()
    throw error
  }
  return {
    app,
    editor: app.editor,
    ui: mounted,
    destroy() {
      mounted?.destroy()
      app.destroy()
    },
  }
}

/**
 * Run the app's ready handler for a mounted canvas and return its cleanup (when it returned a function). If the handler
 * throws, the canvas is destroyed first: the host never got a cleanup to run, so nothing else would ever unmount it.
 */
export function runMountHandler(handle: FlowHandle, ready: FlowMountHandler | undefined): (() => void) | undefined {
  let result: unknown
  try {
    result = ready?.(handle.editor, handle.app, handle.ui)
  } catch (error) {
    handle.destroy()
    throw error
  }
  return typeof result === 'function' ? (result as () => void) : undefined
}

/** The options a mounted canvas keeps following after mount. Every other option is read once, when the canvas mounts. */
export interface FollowedOptions {
  dir?: 'auto' | 'ltr' | 'rtl'
  readonly?: boolean
}

/**
 * The one rule every binding applies to `dir` and `readonly` after mount: the latest value wins, and an omitted
 * value means the default (`dir` = `'auto'`, `readonly` = `false`), exactly like the prop on a fresh mount. Only a
 * value that differs from the last applied one is written, so what the app set itself in `onMount` is not undone
 * by an unrelated re-render. Returns the function to call with the current values whenever the host re-renders.
 */
export function followOptions(target: { app: Pick<CanvasFlowApp, 'setDirection'>; editor: Pick<Editor, 'setReadonly'> }, initial: FollowedOptions): (next: FollowedOptions) => void {
  // An omitted value is its default, so `undefined` then an explicit default is no change (and never undoes an `onMount` setReadonly).
  let dir = initial.dir ?? 'auto'
  let readonly = initial.readonly ?? false
  return (next) => {
    const nextDir = next.dir ?? 'auto'
    if (nextDir !== dir) {
      dir = nextDir
      target.app.setDirection(dir)
    }
    const nextReadonly = next.readonly ?? false
    if (nextReadonly !== readonly) {
      readonly = nextReadonly
      target.editor.setReadonly(readonly)
    }
  }
}

/** The style of the element a canvas is mounted into: fill the parent, positioned for the overlays. */
export const HOST_STYLE = 'position:relative;width:100%;height:100%'

/** A derived editor value that frameworks can read and subscribe to. `get` returns the same reference until the value changes. */
export interface Selection<T> {
  get(): T
  subscribe(callback: () => void): () => void
}

/** Turn `selector` into a {@link Selection}: re-read on every change, compared with `isEqual` (default `Object.is`). */
export function createSelection<T>(editor: Editor, selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Selection<T> {
  let cache: { value: T } | null = null
  return {
    get() {
      const next = selector(editor)
      if (cache && isEqual(cache.value, next)) return cache.value
      cache = { value: next }
      return next
    },
    subscribe: (callback) => editor.subscribe(callback),
  }
}

/** Subscribe to one editor event; returns the unsubscribe function. */
export function onEditorEvent<K extends keyof EditorEvents>(editor: Editor, event: K, handler: (payload: EditorEvents[K]) => void): () => void {
  return editor.on(event, handler)
}

export { SELECTORS, shallowEqual } from '../react-native/selectors'
