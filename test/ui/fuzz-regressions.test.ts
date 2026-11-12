// @vitest-environment happy-dom
// Minimal reproductions of what the seeded UI fuzzer (fuzz-ui.test.ts) found.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { mountUI, openDialog, h } from '../../src/ui'
import type { CanvasFlowUI } from '../../src/ui'

const hosts: HTMLElement[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((c) => c())
  hosts.splice(0).forEach((x) => x.remove())
  localStorage.clear()
})

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const tick = async () => {
  await new Promise((r) => setTimeout(r, 5))
  await frame()
  await frame()
}

function setup(options: Parameters<typeof mountUI>[1] = {}) {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  hosts.push(el)
  const app: CanvasFlowApp = createCanvasFlow(el)
  const ui: CanvasFlowUI = mountUI(app, options)
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  return { app, ui, root, editor: app.editor }
}

const key = (target: Element, k: string, init: KeyboardEventInit & { keyCode?: number } = {}) => {
  const { keyCode, ...rest } = init
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true, ...rest })
  if (keyCode !== undefined) Object.defineProperty(ev, 'keyCode', { value: keyCode })
  target.dispatchEvent(ev)
  return ev
}
const ptr = (type: string, x: number, y: number, o: { id?: number; kind?: string; button?: number } = {}) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: o.id ?? 1, pointerType: o.kind ?? 'mouse', button: o.button ?? 0, isPrimary: true })

describe('Escape reaches the canvas from the interface', () => {
  it('a focused toolbar button does not swallow Escape: the tool and the selection still peel', async () => {
    const { root, editor } = setup()
    await tick()
    const id = editor.createShape({ type: 'geo', x: 10, y: 10 })
    editor.setSelectedIds([id])
    editor.setTool('frame')
    const button = root.querySelector<HTMLElement>('.cfu-tools button')!
    button.focus()
    key(button, 'Escape')
    expect(editor.state.toolId).toBe('select')
    key(button, 'Escape')
    expect(editor.getSelectedIds()).toEqual([])
  })

  it('Escape on a focused slider is not kept by the slider', async () => {
    const { root, editor } = setup()
    const id = editor.createShape({ type: 'geo', x: 10, y: 10 })
    editor.setSelectedIds([id])
    await tick()
    const slider = root.querySelector<HTMLInputElement>('input[type=range]')!
    slider.focus()
    key(slider, 'Escape')
    expect(editor.getSelectedIds()).toEqual([])
  })

  it('a text field still keeps its own Escape', async () => {
    const { root, editor } = setup()
    const id = editor.createShape({ type: 'geo', x: 10, y: 10 })
    editor.setSelectedIds([id])
    const field = h('input', { type: 'text', 'aria-label': 'x' })
    root.appendChild(field)
    field.focus()
    key(field, 'Escape')
    expect(editor.getSelectedIds()).toEqual([id])
  })

  it('closes a modal dialog even when focus sits outside it', async () => {
    const { root, editor } = setup()
    await tick()
    openDialog(root, 'Hello', h('p', {}, 'text'))
    expect(root.querySelector('.cfu-backdrop')).not.toBeNull()
    ;(document.activeElement as HTMLElement | null)?.blur()
    editor.setTool('rectangle')
    key(document.body, 'Escape')
    expect(root.querySelector('.cfu-backdrop')).toBeNull()
    // That Escape was the dialog's alone.
    expect(editor.state.toolId).toBe('rectangle')
  })

  it('with several dialogs open, Escape closes the newest first', async () => {
    const { root } = setup()
    await tick()
    openDialog(root, 'First', h('p', {}, 'a'))
    openDialog(root, 'Second', h('p', {}, 'b'))
    ;(document.activeElement as HTMLElement | null)?.blur()
    key(document.body, 'Escape')
    expect(Array.from(root.querySelectorAll('.cfu-dialog h2')).map((x) => x.textContent)).toEqual(['First'])
  })

  it('Escape drops a gesture whose release never arrived', async () => {
    const { app, editor } = setup()
    await tick()
    app.root.dispatchEvent(ptr('pointerdown', 20, 20, { id: 7, kind: 'touch' }))
    app.root.dispatchEvent(ptr('pointerdown', 60, 60, { id: 8, kind: 'touch' }))
    app.root.dispatchEvent(ptr('pointerup', 60, 60, { id: 8, kind: 'touch' }))
    expect(editor.inputs.isPinching || editor.inputs.isPointing || editor.inputs.isPanning).toBe(true)
    key(app.root, 'Escape')
    expect(editor.inputs.isPinching || editor.inputs.isPointing || editor.inputs.isPanning).toBe(false)
  })
})

describe('pointers that belong to the interface', () => {
  it('the press that dismisses a dialog backdrop does not also draw on the canvas', async () => {
    const { app, root, editor } = setup()
    await tick()
    openDialog(root, 'Hello', h('p', {}, 'text'))
    editor.setTool('rectangle')
    const before = editor.getCurrentPageShapes().length
    const backdrop = root.querySelector<HTMLElement>('.cfu-backdrop')!
    backdrop.dispatchEvent(ptr('pointerdown', 300, 300))
    // The backdrop is gone by the time the event reaches the canvas: the path fixed at dispatch still says "interface".
    expect(root.querySelector('.cfu-backdrop')).toBeNull()
    expect(editor.inputs.isPointing).toBe(false)
    app.root.dispatchEvent(ptr('pointermove', 400, 400))
    app.root.dispatchEvent(ptr('pointerup', 400, 400))
    expect(editor.getCurrentPageShapes().length).toBe(before)
  })

  it('the back and forward buttons never start a canvas gesture', async () => {
    const { app, editor } = setup()
    await tick()
    app.root.dispatchEvent(ptr('pointerdown', 50, 50, { button: 3 }))
    expect(editor.inputs.isPointing).toBe(false)
    app.root.dispatchEvent(ptr('pointerdown', 50, 50, { id: 2, button: 4 }))
    expect(editor.inputs.isPointing).toBe(false)
  })
})

describe('input methods in rename fields', () => {
  it('the Enter that confirms an IME candidate does not commit a layer rename', async () => {
    const { root, editor } = setup({ panels: { layers: true } })
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    root.querySelector<HTMLElement>('.cfu-layer')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = root.querySelector<HTMLInputElement>('.cfu-layer-input')!
    input.value = 'あ'
    key(input, 'Enter', { keyCode: 229 })
    key(input, 'Enter', { isComposing: true })
    await tick()
    expect(root.querySelector('.cfu-layer-input')).toBe(input)
    expect(editor.getShapeName(id)).not.toBe('あ')
    key(input, 'Enter')
    await tick()
    expect(root.querySelector('.cfu-layer-input')).toBeNull()
    expect(editor.getShapeName(id)).toBe('あ')
  })

  it('the Escape that drops an IME candidate does not cancel a page rename', async () => {
    const { root, editor } = setup()
    editor.createPage('Second')
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = root.querySelector<HTMLInputElement>('.cfu-pages input')!
    key(input, 'Escape', { keyCode: 229 })
    key(input, 'Escape', { isComposing: true })
    expect(root.querySelector('.cfu-pages input')).toBe(input)
    key(input, 'Escape')
    expect(root.querySelector('.cfu-pages input')).toBeNull()
  })
})

describe('destroy while a file dialog is open', () => {
  it('leaves no picker node and no window listener behind, and the pick resolves empty', async () => {
    const { app, ui } = setup()
    await tick()
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const pick = app.insertImages()
    expect(document.querySelector('input[type=file]')).not.toBeNull()
    ui.destroy()
    app.destroy()
    expect(document.querySelector('input[type=file]')).toBeNull()
    const focusAdds = add.mock.calls.filter(([t]) => t === 'focus').length
    const focusRemoves = remove.mock.calls.filter(([t]) => t === 'focus').length
    add.mockRestore()
    remove.mockRestore()
    expect(focusRemoves).toBeGreaterThanOrEqual(focusAdds)
    await expect(pick).resolves.toEqual([])
  })

  it('a pick requested after destroy resolves at once', async () => {
    const { app, ui } = setup()
    ui.destroy()
    app.destroy()
    await expect(app.insertImages()).resolves.toEqual([])
    expect(document.querySelector('input[type=file]')).toBeNull()
  })
})
