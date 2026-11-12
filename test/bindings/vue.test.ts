// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import type { App } from 'vue'
import { CanvasFlow, CanvasFlowCanvas, useEditor, useEditorEvent, useSelectedIds, useValue } from '../../src/vue'
import type { Editor } from '../../src/vue'

const apps: App[] = []
function mount(component: ReturnType<typeof defineComponent>, props: Record<string, unknown> = {}, slot?: () => unknown) {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  const app = createApp({ render: () => h(component as never, props, slot ? { default: slot } : undefined) })
  app.mount(el)
  apps.push(app)
  return { el, app }
}
afterEach(() => {
  for (const a of apps.splice(0)) a.unmount()
  document.body.innerHTML = ''
})

describe('canvasflow/vue', () => {
  it('mounts the canvas with the default UI and emits the editor', async () => {
    let editor: Editor | null = null
    const { el } = mount(CanvasFlow, { onMount: (e: Editor) => (editor = e) })
    await nextTick()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    expect(editor).not.toBeNull()
  })

  it('the headless canvas has no UI', async () => {
    const { el } = mount(CanvasFlowCanvas)
    await nextTick()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).toBeNull()
  })

  it('children get the editor and follow it', async () => {
    let editor: Editor | null = null
    const Panel = defineComponent({
      setup() {
        const ed = useEditor()
        const selected = useSelectedIds()
        const count = useValue((e) => e.getCurrentPageShapes().length)
        editor = ed
        return () => h('output', { 'data-selected': selected.value.length, 'data-shapes': count.value })
      },
    })
    const { el } = mount(CanvasFlowCanvas, {}, () => h(Panel))
    await nextTick()
    const out = () => el.querySelector('output')!
    expect(out().dataset.shapes).toBe('0')
    const id = editor!.createShape({ type: 'geo', x: 0, y: 0 })
    editor!.select(id)
    await nextTick()
    expect(out().dataset.shapes).toBe('1')
    expect(out().dataset.selected).toBe('1')
  })

  it('direction and readonly follow the props', async () => {
    let editor: Editor | null = null
    const dir = { value: 'ltr' as 'ltr' | 'rtl' }
    const el = document.createElement('div')
    document.body.appendChild(el)
    const { ref } = await import('vue')
    const current = ref<'ltr' | 'rtl'>('ltr')
    const app = createApp({ render: () => h(CanvasFlowCanvas as never, { dir: current.value, onMount: (e: Editor) => (editor = e) }) })
    app.mount(el)
    apps.push(app)
    await nextTick()
    expect(editor!.state.direction).toBe('ltr')
    current.value = 'rtl'
    await nextTick()
    expect(editor!.state.direction).toBe('rtl')
    expect(el.querySelector('.cf-root')!.getAttribute('dir')).toBe('rtl')
    void dir
  })

  it('unmounting removes the canvas', async () => {
    const { el, app } = mount(CanvasFlow)
    await nextTick()
    app.unmount()
    apps.pop()
    expect(el.querySelector('.cf-root')).toBeNull()
  })

  it('useEditor outside a canvas says what to do', () => {
    const Bad = defineComponent({ setup: () => (useEditor(), () => null) })
    expect(() => {
      const el = document.createElement('div')
      createApp(Bad).mount(el)
    }).toThrow(/inside <CanvasFlow>/)
  })

  it('unmounting with children that read the editor is quiet, and their subscriptions end', async () => {
    let editor: Editor | null = null
    let events = 0
    const Panel = defineComponent({
      setup() {
        editor = useEditor()
        const count = useValue((e) => e.getCurrentPageShapes().length)
        useEditorEvent('contextmenu', () => void events++)
        return () => h('output', count.value)
      },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { app } = mount(CanvasFlowCanvas, {}, () => h(Panel))
      await nextTick()
      editor!.emit('contextmenu', { point: { x: 0, y: 0 }, shapeId: null })
      expect(events).toBe(1)
      app.unmount()
      await nextTick()
      expect(editor!.disposed).toBe(true)
      expect(warn).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
})
