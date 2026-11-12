// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createComponent, createEffect, createRoot } from 'solid-js'
import { CanvasFlow, CanvasFlowCanvas, useEditor, useSelectedIds, useValue } from '../../src/solid'
import type { Editor } from '../../src/solid'

const disposers: (() => void)[] = []
function mount(view: () => Node | null) {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  const dispose = createRoot((d) => {
    const node = view()
    if (node) el.appendChild(node)
    return d
  })
  disposers.push(dispose)
  return { el, dispose }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => {
  for (const d of disposers.splice(0)) d()
  document.body.innerHTML = ''
})

describe('canvasflow/solid', () => {
  it('mounts the canvas with the default UI and hands over the editor', async () => {
    let editor: Editor | null = null
    const { el } = mount(() => createComponent(CanvasFlow, { onMount: (e) => void (editor = e) }) as Node)
    await tick()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    expect(editor).not.toBeNull()
  })

  it('the headless canvas has no UI', async () => {
    const { el } = mount(() => createComponent(CanvasFlowCanvas, {}) as Node)
    await tick()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).toBeNull()
  })

  it('children get the editor and follow it', async () => {
    let editor: Editor | null = null
    function Panel() {
      editor = useEditor()
      const selected = useSelectedIds()
      const shapes = useValue((e) => e.getCurrentPageShapes().length)
      const out = document.createElement('output')
      const paint = () => {
        out.dataset.shapes = String(shapes())
        out.dataset.selected = String(selected().length)
      }
      paint()
      // A reactive read: re-run when either changes.
      import('solid-js').then(({ createEffect }) => createEffect(paint))
      return out
    }
    const { el } = mount(() => createComponent(CanvasFlowCanvas, { get children() { return createComponent(Panel, {}) } }) as Node)
    await tick()
    await tick()
    const out = () => el.querySelector('output')!
    expect(out().dataset.shapes).toBe('0')
    const id = editor!.createShape({ type: 'geo', x: 0, y: 0 })
    editor!.select(id)
    await tick()
    expect(out().dataset.shapes).toBe('1')
    expect(out().dataset.selected).toBe('1')
  })

  it('disposing removes the canvas', async () => {
    const { el, dispose } = mount(() => createComponent(CanvasFlow, {}) as Node)
    await tick()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    dispose()
    expect(el.querySelector('.cf-root')).toBeNull()
  })

  it('a value that did not change does not re-run what reads it', async () => {
    let editor: Editor | null = null
    let runs = 0
    function Panel() {
      editor = useEditor()
      const shapes = useValue((e) => e.getCurrentPageShapes().length)
      createEffect(() => {
        shapes()
        runs++
      })
      return document.createElement('i')
    }
    mount(() => createComponent(CanvasFlowCanvas, { get children() { return createComponent(Panel, {}) } }) as Node)
    await tick()
    await tick()
    const before = runs
    // Editor changes that leave the selected value alone.
    editor!.updateState({ theme: 'dark' })
    editor!.zoomIn()
    await tick()
    expect(runs).toBe(before)
    editor!.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    expect(runs).toBe(before + 1)
  })
})
