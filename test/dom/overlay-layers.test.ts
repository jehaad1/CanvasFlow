// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { OverlayLayer } from '../../src/dom'

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))

describe('overlay layers', () => {
  it('a layer that subscribes is redrawn when it asks, and unsubscribed when removed', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'width:600px;height:400px'
    document.body.appendChild(host)
    const app = createCanvasFlow(host)
    let label = 'one'
    let invalidate: (() => void) | null = null
    let unsubscribed = false
    const layer: OverlayLayer = Object.assign(() => `<text class="probe">${label}</text>`, {
      subscribe: (fn: () => void) => {
        invalidate = fn
        return () => (unsubscribed = true)
      },
    })
    const off = app.addOverlayLayer(layer, 10)
    await frame()
    expect(app.overlay.svg.querySelector('.probe')?.textContent).toBe('one')

    // Nothing in the editor changed: only the layer's own request redraws it.
    label = 'two'
    invalidate!()
    await frame()
    expect(app.overlay.svg.querySelector('.probe')?.textContent).toBe('two')

    off()
    expect(unsubscribed).toBe(true)
    await frame()
    expect(app.overlay.svg.querySelector('.probe')).toBeNull()
    app.destroy()
    host.remove()
  })
})
