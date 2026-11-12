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

/**
 * Svelte's store contract, written out so this entry needs nothing from `svelte` itself: anything with
 * `subscribe` works with the `$store` syntax in Svelte 3, 4 and 5.
 */
export interface Readable<T> {
  subscribe(run: (value: T) => void): () => void
}

/** Options of the action: the canvas options, the default UI, and a ready callback. */
export interface FlowActionOptions extends FlowOptions {
  /** Called once the canvas is ready. Return a cleanup function if you need one. */
  onMount?: FlowMountHandler
}

/** A canvas bound to a Svelte element: the action that mounts it, and stores that follow it. */
export interface Flow {
  /** `<div use:flow.action={{ persistenceKey: 'board' }} />` mounts the canvas into the element and removes it with the element. A flow owns one canvas: mounting it into a second element while the first is mounted throws. */
  action(node: HTMLElement, options?: FlowActionOptions): { update(options?: FlowActionOptions): void; destroy(): void }
  /** The editor, or null until the canvas has mounted (and after it has been removed). */
  editor: Readable<Editor | null>
  app: Readable<CanvasFlowApp | null>
  ui: Readable<CanvasFlowUI | null>
  /**
   * A store that follows any derived value of the editor (`undefined` until the canvas has mounted). It updates only when
   * the selector's result changes (compared with `isEqual`, default `Object.is`).
   *
   * ```ts
   * const count = flow.value((e) => e.getSelectedIds().length)   // {$count}
   * ```
   */
  value<T>(selector: (editor: Editor) => T, isEqual?: (a: T, b: T) => boolean): Readable<T | undefined>
  /** Listen to an editor event for as long as the canvas is mounted; returns a function that stops it sooner. */
  on<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): () => void
}

/** A tiny writable store (the `svelte/store` contract), so nothing is imported. */
function writable<T>(initial: T) {
  let value = initial
  const subscribers = new Set<(value: T) => void>()
  return {
    set(next: T) {
      if (Object.is(next, value)) return
      value = next
      for (const run of [...subscribers]) run(value)
    },
    get: () => value,
    subscribe(run: (value: T) => void) {
      subscribers.add(run)
      run(value)
      return () => void subscribers.delete(run)
    },
  }
}

function create(mountUi: MountUI | null): Flow {
  const handle = writable<FlowHandle | null>(null)
  const editor = writable<Editor | null>(null)
  const app = writable<CanvasFlowApp | null>(null)
  const ui = writable<CanvasFlowUI | null>(null)
  const listeners = new Set<{ event: keyof EditorEvents; handler: (payload: never) => void; off: (() => void) | null }>()
  // The stores describe one canvas, so a flow has one mount at a time; a second node would overwrite them.
  let mountedNode: HTMLElement | null = null

  const attach = (entry: { event: keyof EditorEvents; handler: (payload: never) => void; off: (() => void) | null }, target: Editor) => {
    entry.off = target.on(entry.event, entry.handler as never)
  }

  return {
    action(node, options = {}) {
      if (mountedNode) {
        throw new Error('canvasflow/svelte: this flow is already mounted. A flow owns one canvas: call createFlow() once per element.')
      }
      node.style.cssText = HOST_STYLE
      node.setAttribute('data-canvasflow', '')
      const { onMount: ready, ...rest } = options
      const mounted = mountFlow(node, mountUi, mountUi ? rest : { ...rest, ui: false })
      mountedNode = node
      handle.set(mounted)
      editor.set(mounted.editor)
      app.set(mounted.app)
      ui.set(mounted.ui)
      for (const entry of listeners) attach(entry, mounted.editor)
      const follow = followOptions(mounted, { dir: rest.dir, readonly: rest.readonly })
      let cleanup: (() => void) | undefined
      try {
        cleanup = runMountHandler(mounted, ready)
      } catch (error) {
        // Svelte never gets an action back, so nothing would call `destroy`: undo what was published.
        for (const entry of listeners) {
          entry.off?.()
          entry.off = null
        }
        editor.set(null)
        app.set(null)
        ui.set(null)
        handle.set(null)
        mountedNode = null
        throw error
      }
      return {
        // Options are read once, when the canvas mounts. A Svelte action's `update` receives the complete new options, so an
        // omitted `dir` or `readonly` means its default (`'auto'`, `false`): the same rule as the props of every other binding.
        update(next = {}) {
          follow({ dir: next.dir, readonly: next.readonly })
        },
        destroy() {
          // Once only: a repeated call must not clear the stores of a canvas that was mounted since.
          if (mountedNode !== node) return
          mountedNode = null
          cleanup?.()
          for (const entry of listeners) {
            entry.off?.()
            entry.off = null
          }
          editor.set(null)
          app.set(null)
          ui.set(null)
          handle.set(null)
          mounted.destroy()
        },
      }
    },
    editor,
    app,
    ui,
    value<T>(selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Readable<T | undefined> {
      return {
        subscribe(run) {
          let stop: (() => void) | null = null
          const follow = (current: Editor | null) => {
            stop?.()
            stop = null
            if (!current) return run(undefined)
            const selection = createSelection(current, selector, isEqual)
            let last = selection.get()
            run(last)
            // The selection hands back the same reference until the value changes: a store only announces real changes.
            stop = selection.subscribe(() => {
              const next = selection.get()
              if (Object.is(next, last)) return
              last = next
              run(next)
            })
          }
          const unsubscribe = editor.subscribe(follow)
          return () => {
            unsubscribe()
            stop?.()
          }
        },
      }
    },
    on(event, handler) {
      const entry = { event, handler: handler as (payload: never) => void, off: null as (() => void) | null }
      listeners.add(entry)
      const current = editor.get()
      if (current) attach(entry, current)
      return () => {
        entry.off?.()
        listeners.delete(entry)
      }
    },
  }
}

/**
 * Create a canvas for a Svelte component: an action that mounts it with the default UI, and stores that follow its editor.
 *
 * ```svelte
 * <script>
 *   import { createFlow } from 'canvasflow/svelte'
 *   const flow = createFlow()
 *   const count = flow.value((e) => e.getSelectedIds().length)
 * </script>
 *
 * <div use:flow.action={{ persistenceKey: 'board' }}></div>
 * <p>{$count ?? 0} selected</p>
 * ```
 */
export function createFlow(): Flow {
  return create(mountUI)
}

/** The same as {@link createFlow} for a headless canvas: never references `canvasflow/ui`. */
export function createFlowCanvas(): Flow {
  return create(null)
}

/** Ready-made stores for the common values: `selectedIds`, `tool`, `camera`, `canUndo`, `canRedo`, `theme`, `direction`. */
export function flowStores(flow: Flow) {
  return {
    selectedIds: flow.value(SELECTORS.selectedIds, shallowEqual),
    tool: flow.value(SELECTORS.tool),
    camera: flow.value(SELECTORS.camera, shallowEqual),
    canUndo: flow.value(SELECTORS.canUndo),
    canRedo: flow.value(SELECTORS.canRedo),
    theme: flow.value(SELECTORS.theme),
    direction: flow.value(SELECTORS.direction),
  }
}
