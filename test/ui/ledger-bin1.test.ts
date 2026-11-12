// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const hosts: HTMLElement[] = []
afterEach(() => {
  hosts.splice(0).forEach((h) => h.remove())
  vi.restoreAllMocks()
})
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const tick = async () => {
  await new Promise((r) => setTimeout(r, 5))
  await frame()
  await frame()
}

describe('ledger bin1: minimap', () => {
  it('redraws when only the viewport height changes', async () => {
    const strokes = vi.fn()
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k) => (k === 'strokeRect' ? strokes : k in t ? t[k as string] : () => {}),
      set: (t, k, v) => ((t[k as string] = v), true),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    const el = document.createElement('div')
    el.style.cssText = 'width:1000px;height:700px'
    document.body.appendChild(el)
    hosts.push(el)
    const app = createCanvasFlow(el)
    const ui = mountUI(app, { panels: { minimap: true } })
    app.editor.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    const before = strokes.mock.calls.length
    expect(before).toBeGreaterThan(0)
    app.editor.setViewport(app.editor.state.viewport.w, app.editor.state.viewport.h + 300)
    await tick()
    expect(strokes.mock.calls.length).toBeGreaterThan(before)
    ui.destroy()
    app.destroy()
  })
})
