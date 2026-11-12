import { signal } from '@angular/core'
import type { Signal } from '@angular/core'
import type { Camera, Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp } from 'canvasflow/dom'
import type { CanvasFlowUI } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import type { FlowMountHandler, FlowOptions, MountUI } from '../bindings/shared'
import { createSelection, HOST_STYLE, mountFlow, runMountHandler, SELECTORS, shallowEqual } from '../bindings/shared'

export * from 'canvasflow'
export type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
export type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
export { shallowEqual }
export type { FlowHandle, FlowMountHandler, FlowOptions } from '../bindings/shared'

/** Options are read once, when `mountCanvasFlow` runs; later changes go through `flow.app.setDirection(...)` and `flow.editor.setReadonly(...)`. */
export interface CanvasFlowRefOptions extends FlowOptions {
  /** Called once the canvas is ready. Return a cleanup function if you need one. */
  onMount?: FlowMountHandler
}

/** A mounted canvas, with Angular signals for its state. */
export interface CanvasFlowRef {
  readonly app: CanvasFlowApp
  readonly editor: Editor
  readonly ui: CanvasFlowUI | null
  /**
   * A signal that follows any derived value of the editor. It changes only when the selector's result changes
   * (compared with `isEqual`, default `Object.is`) and stops when the canvas is destroyed.
   *
   * ```ts
   * readonly count = this.flow.value((e) => e.getSelectedIds().length)
   * ```
   */
  value<T>(selector: (editor: Editor) => T, isEqual?: (a: T, b: T) => boolean): Signal<T>
  /** Listen to an editor event until the canvas is destroyed; returns a function that stops it sooner. */
  on<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): () => void
  /** Ready-made signals for the common values. */
  readonly selectedIds: Signal<string[]>
  readonly tool: Signal<string>
  readonly camera: Signal<Camera>
  readonly canUndo: Signal<boolean>
  readonly canRedo: Signal<boolean>
  readonly theme: Signal<'light' | 'dark'>
  readonly direction: Signal<'ltr' | 'rtl'>
  /** Unmount the canvas and every subscription made through this ref. Call it from `ngOnDestroy` (or `DestroyRef.onDestroy`). */
  destroy(): void
}

function create(el: HTMLElement, mountUi: MountUI | null, options: CanvasFlowRefOptions): CanvasFlowRef {
  const { onMount: ready, ...rest } = options
  // The host is the app's own element: fill in what it does not already size or position, never overwrite it.
  for (const decl of HOST_STYLE.split(';')) {
    const [prop, value] = decl.split(':')
    if (prop && value && !el.style.getPropertyValue(prop)) el.style.setProperty(prop, value)
  }
  el.setAttribute('data-canvasflow', '')
  const handle = mountFlow(el, mountUi, mountUi ? rest : { ...rest, ui: false })
  const stops = new Set<() => void>()
  // After destroy nothing may subscribe: the stops have run, so a late subscription would never be released.
  let destroyed = false
  const value = <T>(selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Signal<T> => {
    const selection = createSelection(handle.editor, selector, isEqual)
    const state = signal(selection.get())
    if (!destroyed) stops.add(selection.subscribe(() => state.set(selection.get())))
    return state.asReadonly()
  }
  const cleanup = runMountHandler(handle, ready)
  return {
    app: handle.app,
    editor: handle.editor,
    ui: handle.ui,
    value,
    on(event, handler) {
      if (destroyed) return () => {}
      const off = handle.editor.on(event, handler)
      stops.add(off)
      return () => {
        off()
        stops.delete(off)
      }
    },
    selectedIds: value(SELECTORS.selectedIds, shallowEqual),
    tool: value(SELECTORS.tool),
    camera: value(SELECTORS.camera, shallowEqual),
    canUndo: value(SELECTORS.canUndo),
    canRedo: value(SELECTORS.canRedo),
    theme: value(SELECTORS.theme),
    direction: value(SELECTORS.direction),
    destroy() {
      if (destroyed) return
      destroyed = true
      cleanup?.()
      for (const stop of stops) stop()
      stops.clear()
      handle.destroy()
    },
  }
}

/**
 * Mount a canvas with the default UI into an element and get its state as signals. Angular needs no wrapper component:
 * call it once the view exists, and destroy it with the component.
 *
 * ```ts
 * @Component({ selector: 'app-board', template: '<div #host class="board"></div>' })
 * export class Board implements AfterViewInit, OnDestroy {
 *   @ViewChild('host') host!: ElementRef<HTMLElement>
 *   flow!: CanvasFlowRef
 *   ngAfterViewInit() { this.flow = mountCanvasFlow(this.host.nativeElement, { persistenceKey: 'board' }) }
 *   ngOnDestroy() { this.flow.destroy() }
 * }
 * ```
 */
export function mountCanvasFlow(el: HTMLElement, options: CanvasFlowRefOptions = {}): CanvasFlowRef {
  return create(el, mountUI, options)
}

/** The same as {@link mountCanvasFlow} for a headless canvas: never references `canvasflow/ui`. */
export function mountCanvasFlowCanvas(el: HTMLElement, options: Omit<CanvasFlowRefOptions, 'ui'> = {}): CanvasFlowRef {
  return create(el, null, options)
}
