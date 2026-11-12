// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** happy-dom does not compute `direction` from `dir`: a browser inherits it through shadow hosts, so do the same here. */
const inheritDirection = () => {
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
    const style = real(el, pseudo)
    let dir = 'ltr'
    for (let n: Node | null = el; n; n = (n as Element).parentElement ?? (n.getRootNode() as ShadowRoot).host ?? null) {
      const d = (n as Element).getAttribute?.('dir')
      if (d) {
        dir = d
        break
      }
    }
    return new Proxy(style, { get: (t, k) => (k === 'direction' ? dir : Reflect.get(t, k)) })
  })
}

describe('DU5 direction follows a dir change on the host of a shadow root', () => {
  it('a canvas inside a shadow root hears a flip on the shadow host (or above it)', async () => {
    inheritDirection()
    const outer = document.createElement('div')
    document.body.appendChild(outer)
    const host = document.createElement('div')
    outer.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const box = document.createElement('div')
    shadow.appendChild(box)
    const app = createCanvasFlow(box)
    expect(app.editor.state.direction).toBe('ltr')
    host.setAttribute('dir', 'rtl')
    await new Promise((r) => setTimeout(r, 0))
    expect(app.editor.state.direction).toBe('rtl')
    host.setAttribute('dir', 'ltr')
    await new Promise((r) => setTimeout(r, 0))
    expect(app.editor.state.direction).toBe('ltr')
    host.removeAttribute('dir')
    outer.setAttribute('dir', 'rtl')
    await new Promise((r) => setTimeout(r, 0))
    expect(app.editor.state.direction).toBe('rtl')
    app.destroy()
  })
})
