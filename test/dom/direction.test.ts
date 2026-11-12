// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const hosts: HTMLElement[] = []
const host = (dir?: string) => {
  const el = document.createElement('div')
  if (dir) el.setAttribute('dir', dir)
  el.style.cssText = 'width:900px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => hosts.splice(0).forEach((h) => h.remove()))

describe('layout direction', () => {
  it('follows the page by default', () => {
    const app = createCanvasFlow(host('rtl'))
    expect(app.direction).toBe('auto')
    expect(app.editor.state.direction).toBe('rtl')
    app.destroy()
    const ltr = createCanvasFlow(host())
    expect(ltr.editor.state.direction).toBe('ltr')
    ltr.destroy()
  })

  it('forces a direction and can change it later', () => {
    const app = createCanvasFlow(host(), { dir: 'rtl' })
    expect(app.root.getAttribute('dir')).toBe('rtl')
    expect(app.editor.state.direction).toBe('rtl')
    app.setDirection('ltr')
    expect(app.root.getAttribute('dir')).toBe('ltr')
    expect(app.editor.state.direction).toBe('ltr')
    app.setDirection('auto')
    expect(app.root.hasAttribute('dir')).toBe(false)
    app.destroy()
  })

  it('mirrors the interface and tells it which way it reads', async () => {
    const app = createCanvasFlow(host(), { dir: 'rtl' })
    const ui = mountUI(app)
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    const root = app.root.querySelector<HTMLElement>('.cfu-root')!
    expect(root.dataset.dir).toBe('rtl')
    // Undo and redo point along the reading direction, so they are marked to flip.
    expect(root.querySelector('.cfu-mirror')).not.toBeNull()
    app.setDirection('ltr')
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    expect(root.dataset.dir).toBe('ltr')
    ui.destroy()
    app.destroy()
  })

  it('the text editor carries the text direction', async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
    const app = createCanvasFlow(host())
    const e = app.editor
    const id = e.createShape({ type: 'text', x: 100, y: 100, props: { align: 'middle' } })
    e.startEditing(id)
    await frame()
    const wrap = app.root.querySelector<HTMLElement>('.cf-text-editor')!
    const ta = wrap.querySelector('textarea')!
    ta.value = 'مرحبا'
    ta.dispatchEvent(new Event('input'))
    await frame()
    expect(wrap.getAttribute('dir')).toBe('rtl')
    expect(ta.getAttribute('dir')).toBe('rtl')
    ta.value = 'hello'
    ta.dispatchEvent(new Event('input'))
    await frame()
    expect(wrap.getAttribute('dir')).toBe('ltr')
    app.destroy()
  })
})

describe('<canvas-flow>', () => {
  it('follows its own dir, and runs extensions set after it connects', async () => {
    const { defineCanvasFlowElement } = await import('../../src/dom')
    defineCanvasFlowElement('canvas-flow-test')
    const el = document.createElement('canvas-flow-test') as HTMLElement & { app: { editor: { state: { direction: string } } } | null; extensions: ((app: unknown) => void)[] }
    el.setAttribute('dir', 'rtl')
    el.style.cssText = 'width:600px;height:400px'
    document.body.appendChild(el)
    expect(el.app?.editor.state.direction).toBe('rtl')
    let ran = 0
    el.extensions = [() => void ran++]
    expect(ran).toBe(1)
    el.remove()
  })
})
