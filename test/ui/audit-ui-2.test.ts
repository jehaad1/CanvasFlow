// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((c) => c())
  document.body.innerHTML = ''
  localStorage.clear()
  vi.restoreAllMocks()
})

const tick = () => new Promise((r) => setTimeout(r, 30))

async function setup() {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app, { panels: { layers: true } })
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const editor = app.editor
  const a = editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 40, h: 40 } })
  const b = editor.createShape({ type: 'geo', x: 100, y: 0, props: { w: 40, h: 40 } })
  editor.selectNone()
  await tick()
  const row = (id: string) => ui.ctx.root.querySelector<HTMLElement>(`.cfu-layer[data-id="${id}"]`)!
  const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
  return { editor, ui, a, b, row, key }
}

describe('DU7 Delete in the layers panel follows the same rules as the Delete action', () => {
  it('leaves a locked layer alone', async () => {
    const { editor, a, row, key } = await setup()
    editor.toggleLock([a])
    await tick()
    row(a).focus()
    key(row(a), 'Delete')
    await tick()
    expect(editor.getShape(a)).toBeDefined()
  })

  it('offers Undo in a toast, like deleting from the canvas', async () => {
    const { editor, ui, b, row, key } = await setup()
    row(b).focus()
    key(row(b), 'Delete')
    await tick()
    expect(editor.getShape(b)).toBeUndefined()
    const toast = ui.ctx.root.querySelector('.cfu-toast')
    expect(toast?.textContent).toContain('Deleted')
    ;(toast!.querySelector('.cfu-toast-action') as HTMLElement).click()
    expect(editor.getShape(b)).toBeDefined()
  })
})
