// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mountCanvasFlow, mountCanvasFlowCanvas } from '../../src/angular'

function host() {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  return el
}
afterEach(() => {
  document.body.innerHTML = ''
})

describe('canvasflow/angular', () => {
  it('mounts the canvas and exposes signals', () => {
    const el = host()
    let ready = 0
    const flow = mountCanvasFlow(el, { onMount: () => void ready++ })
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    expect(ready).toBe(1)
    expect(flow.tool()).toBe('select')
    expect(flow.canUndo()).toBe(false)
    const count = flow.value((e) => e.getCurrentPageShapes().length)
    expect(count()).toBe(0)
    const id = flow.editor.createShape({ type: 'geo', x: 0, y: 0 })
    flow.editor.select(id)
    expect(count()).toBe(1)
    expect(flow.selectedIds()).toEqual([id])
    expect(flow.canUndo()).toBe(true)
    flow.destroy()
    expect(el.querySelector('.cf-root')).toBeNull()
    // Destroyed: the signal keeps its last value and no longer follows.
    flow.editor.createShape({ type: 'geo', x: 10, y: 10 })
    expect(count()).toBe(1)
  })

  it('the headless canvas has no UI', () => {
    const el = host()
    const flow = mountCanvasFlowCanvas(el, { dir: 'rtl' })
    expect(el.querySelector('.cfu-root')).toBeNull()
    expect(flow.direction()).toBe('rtl')
    flow.app.setDirection('ltr')
    expect(flow.direction()).toBe('ltr')
    flow.destroy()
  })

  it('events stop with the ref', () => {
    const flow = mountCanvasFlowCanvas(host())
    const tools: string[] = []
    flow.on('tool', (t) => tools.push(t.id))
    flow.editor.setTool('hand')
    flow.destroy()
    expect(tools).toEqual(['hand'])
  })
})
