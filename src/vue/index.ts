import { defineComponent, h, inject, onBeforeUnmount, onMounted, onScopeDispose, provide, shallowRef, watch } from 'vue'
import type { InjectionKey, PropType, Ref, ShallowRef } from 'vue'
import type { Editor, EditorEvents } from 'canvasflow'
import type { CanvasFlowApp, CanvasFlowOptions } from 'canvasflow/dom'
import type { CanvasFlowUI, UIOptions } from 'canvasflow/ui'
import { mountUI } from 'canvasflow/ui'
import type { FlowHandle, FlowOptions, MountUI } from '../bindings/shared'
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

const CONTEXT: InjectionKey<ShallowRef<CanvasFlowContext | null>> = Symbol('canvasflow')

/**
 * The props of `<CanvasFlow>`. Everything `createCanvasFlow` takes that is not a plain value (plugins, shapes, tools,
 * storage, themes) goes in `options`; the common ones are props of their own. Options are read once, when the canvas
 * mounts; `dir` and `readonly` also follow later changes. To remount with different options, change the component's `key`.
 */
const props = {
  options: { type: Object as PropType<Omit<CanvasFlowOptions, 'editor'>>, default: undefined },
  /** Default UI. `false` = headless canvas; an object configures it. */
  ui: { type: [Boolean, Object] as PropType<boolean | UIOptions>, default: true },
  persistenceKey: { type: String, default: undefined },
  label: { type: String, default: undefined },
  dir: { type: String as PropType<'auto' | 'ltr' | 'rtl'>, default: undefined },
  readonly: { type: Boolean, default: undefined },
  followSystemTheme: { type: Boolean, default: undefined },
}

function createComponent(name: string, mountUi: MountUI | null) {
  return defineComponent({
    name,
    props,
    emits: {
      /** The canvas is ready. */
      mount: (_editor: Editor, _app: CanvasFlowApp, _ui: CanvasFlowUI | null) => true,
    },
    setup(p, { slots, emit, expose }) {
      const el = shallowRef<HTMLElement | null>(null)
      const context = shallowRef<CanvasFlowContext | null>(null)
      let handle: FlowHandle | null = null
      let follow: ReturnType<typeof followOptions> | null = null
      provide(CONTEXT, context)
      expose({ context })

      onMounted(() => {
        if (!el.value) return
        const options: FlowOptions = { ...p.options, ui: mountUi ? p.ui : false }
        for (const key of ['persistenceKey', 'label', 'dir', 'readonly', 'followSystemTheme'] as const) {
          if (p[key] !== undefined) (options as Record<string, unknown>)[key] = p[key]
        }
        handle = mountFlow(el.value, mountUi, options)
        follow = followOptions(handle, { dir: p.dir, readonly: p.readonly })
        context.value = { app: handle.app, editor: handle.editor, ui: handle.ui }
        emit('mount', handle.editor, handle.app, handle.ui)
      })
      onBeforeUnmount(() => {
        handle?.destroy()
        handle = null
        follow = null
        context.value = null
      })
      // These two can change while the canvas is up (an omitted one = its default).
      watch(
        () => [p.dir, p.readonly] as const,
        ([dir, readonly]) => follow?.({ dir, readonly }),
      )
      return () =>
        h('div', { ref: el, style: HOST_STYLE, 'data-canvasflow': '' }, context.value ? slots.default?.() : undefined)
    },
  })
}

/**
 * Drop-in canvas with the default UI.
 *
 * ```vue
 * <CanvasFlow persistence-key="board" @mount="(editor) => editor.zoomToFit()" />
 * ```
 */
export const CanvasFlow = /* @__PURE__ */ createComponent('CanvasFlow', mountUI)

/**
 * Headless canvas: never references `canvasflow/ui`, so bundlers drop the default toolbar, panels and their CSS.
 * Build your own chrome with the composables.
 */
export const CanvasFlowCanvas = /* @__PURE__ */ createComponent('CanvasFlowCanvas', null)

/** The canvas this component is inside. Call it in `setup()`; throws outside a canvas. */
export function useCanvasFlow(): CanvasFlowContext {
  const context = inject(CONTEXT, null)?.value
  if (!context) throw new Error('[canvasflow] useEditor() must be used inside <CanvasFlow> (as a child, which mounts after the canvas is ready).')
  return context
}

/** The editor of the canvas this component is inside. */
export function useEditor(): Editor {
  return useCanvasFlow().editor
}

/**
 * A ref that follows any derived value of the editor. It updates only when the selector's result changes
 * (compared with `isEqual`, default `Object.is`) and stops with the component.
 *
 * ```ts
 * const count = useValue((e) => e.getSelectedIds().length)
 * ```
 */
export function useValue<T>(selector: (editor: Editor) => T, isEqual: (a: T, b: T) => boolean = Object.is): Readonly<Ref<T>> {
  const editor = useEditor()
  const selection = createSelection(editor, selector, isEqual)
  const value = shallowRef(selection.get()) as ShallowRef<T>
  const off = selection.subscribe(() => {
    value.value = selection.get()
  })
  onScopeDispose(off)
  return value
}

/** Listen to an editor event for the component's lifetime. */
export function useEditorEvent<K extends keyof EditorEvents>(event: K, handler: (payload: EditorEvents[K]) => void): void {
  onScopeDispose(useEditor().on(event, handler))
}

/** Convenience composables. */
export const useSelectedIds = () => useValue(SELECTORS.selectedIds, shallowEqual)
export const useTool = () => useValue(SELECTORS.tool)
export const useCamera = () => useValue(SELECTORS.camera, shallowEqual)
export const useCanUndo = () => useValue(SELECTORS.canUndo)
export const useCanRedo = () => useValue(SELECTORS.canRedo)
export const useTheme = () => useValue(SELECTORS.theme)
export const useDirection = () => useValue(SELECTORS.direction)
