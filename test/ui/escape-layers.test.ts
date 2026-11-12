// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const hosts: HTMLElement[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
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

async function setup(n = 3) {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  hosts.push(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app, { panels: { layers: true } })
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  const editor = app.editor
  editor.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: i * 100, y: 0, props: { w: 80, h: 60 } })))
  editor.selectNone()
  await tick()
  const rows = () => Array.from(root.querySelectorAll<HTMLElement>('.cfu-layer'))
  const inputs = () => Array.from(root.querySelectorAll<HTMLInputElement>('.cfu-layer-input'))
  const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true }))
  return { app, root, editor, ui, rows, inputs, key }
}

describe('layers panel: one rename field at a time', () => {
  it('ends the open rename (saving it) when another row starts one, so Escape peels exactly one field', async () => {
    const { editor, rows, inputs, key } = await setup()
    const [a, b] = rows()
    const idA = a!.dataset.id!
    a!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(inputs()).toHaveLength(1)
    inputs()[0]!.value = 'First'
    // A real pointer would blur the field first; a scripted double-click (or assistive technology) does not.
    b!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(inputs()).toHaveLength(1)
    expect(editor.getShapeName(idA)).toBe('First')
    expect(a!.querySelector('.cfu-layer-name')?.textContent).toBe('First')
    expect(document.activeElement).toBe(inputs()[0])
    expect(inputs()[0]!.closest('.cfu-layer')).toBe(b)
    key(inputs()[0]!, 'Escape')
    await tick()
    expect(inputs()).toHaveLength(0)
  })

  it('a double-click inside the open field does not open a second one', async () => {
    const { rows, inputs } = await setup()
    const a = rows()[0]!
    a.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    inputs()[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(inputs()).toHaveLength(1)
    expect(a.querySelectorAll('input')).toHaveLength(1)
  })
})

describe('dialogs: Escape and the text editor', () => {
  it('Escape closes the dialog and leaves a text edit that began behind it running', async () => {
    const { app, root, editor } = await setup()
    app.focus()
    editor.actions.run('show-shortcuts')
    await tick()
    expect(root.querySelector('.cfu-backdrop')).toBeTruthy()
    const shape = editor.getCurrentPageShapes()[0]!
    editor.setSelectedIds([shape.id])
    editor.startEditing(shape.id)
    await tick()
    const ta = root.ownerDocument.querySelector<HTMLTextAreaElement>('.cf-text-editor textarea')!
    expect(editor.state.editingId).toBe(shape.id)
    ta.focus()
    expect(document.activeElement).toBe(ta)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await tick()
    expect(root.querySelector('.cfu-backdrop')).toBeNull()
    expect(editor.state.editingId).toBe(shape.id)
    expect(document.activeElement).toBe(ta)
  })

  it('still returns focus to the opener when focus is in the dialog or nowhere', async () => {
    const { app, root, editor } = await setup()
    app.focus()
    const opener = document.activeElement as HTMLElement
    editor.actions.run('show-shortcuts')
    await tick()
    expect(root.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(opener)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await tick()
    expect(root.querySelector('.cfu-backdrop')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})
