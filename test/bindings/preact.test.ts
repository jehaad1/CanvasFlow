// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { CanvasFlow, CanvasFlowCanvas, useEditor, useSelectedIds, useValue } from '../../src/preact'
import type { Editor } from '../../src/preact'

const hosts: HTMLElement[] = []
function host() {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => {
  for (const el of hosts.splice(0)) render(null, el)
  document.body.innerHTML = ''
})

describe('canvasflow/preact', () => {
  it('mounts the canvas with the default UI and hands over the editor', async () => {
    const el = host()
    let editor: Editor | null = null
    await act(() => render(h(CanvasFlow, { onMount: (e) => void (editor = e) }), el))
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    expect(editor).not.toBeNull()
  })

  it('the headless canvas has no UI', async () => {
    const el = host()
    await act(() => render(h(CanvasFlowCanvas, {}), el))
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).toBeNull()
  })

  it('hooks follow the editor', async () => {
    const el = host()
    let editor: Editor | null = null
    function Panel() {
      const ed = useEditor()
      const selected = useSelectedIds()
      const shapes = useValue((e) => e.getCurrentPageShapes().length)
      editor = ed
      return h('output', { 'data-selected': selected.length, 'data-shapes': shapes })
    }
    await act(() => render(h(CanvasFlowCanvas, {}, h(Panel, {})), el))
    const out = () => el.querySelector('output')!
    expect(out().dataset.shapes).toBe('0')
    await act(() => {
      const id = editor!.createShape({ type: 'geo', x: 0, y: 0 })
      editor!.select(id)
    })
    expect(out().dataset.shapes).toBe('1')
    expect(out().dataset.selected).toBe('1')
  })

  it('direction follows the prop', async () => {
    const el = host()
    let editor: Editor | null = null
    const view = (dir: 'ltr' | 'rtl') => h(CanvasFlowCanvas, { dir, onMount: (e) => void (editor = e) })
    await act(() => render(view('ltr'), el))
    expect(editor!.state.direction).toBe('ltr')
    await act(() => render(view('rtl'), el))
    expect(editor!.state.direction).toBe('rtl')
  })

  it('unmounting removes the canvas', async () => {
    const el = host()
    await act(() => render(h(CanvasFlow, {}), el))
    await act(() => render(null, el))
    expect(el.querySelector('.cf-root')).toBeNull()
  })
})
