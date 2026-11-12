// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'

afterEach(() => {
  document.body.innerHTML = ''
})

const ptr = (el: Element, type: string, x: number, y: number, pointerId = 1) => {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
  Object.defineProperty(ev, 'pointerId', { value: pointerId })
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
  el.dispatchEvent(ev)
}

describe('DU8 the hover outline goes when the pointer leaves the canvas', () => {
  it('clears hoveredId on pointerleave', async () => {
    const el = document.createElement('div')
    el.style.cssText = 'width:800px;height:600px'
    document.body.appendChild(el)
    const app = createCanvasFlow(el)
    const id = app.editor.createShape({ type: 'geo', x: 100, y: 100, props: { w: 100, h: 100, fill: 'solid' } })
    app.editor.selectNone()
    ptr(app.root, 'pointermove', 150, 150)
    expect(app.editor.state.hoveredId).toBe(id)
    ptr(app.root, 'pointerleave', 150, 150)
    expect(app.editor.state.hoveredId).toBeNull()
    app.destroy()
  })
})
