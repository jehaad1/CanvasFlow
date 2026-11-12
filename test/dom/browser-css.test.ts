// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { CANVAS_CSS } from '../../src/dom/styles'

describe('canvas CSS for engines that disagree', () => {
  it('Firefox draws text the way it measures it: geometricPrecision is turned off there', () => {
    // Firefox lays SVG text out 3% narrower under `text-rendering: geometricPrecision` than the canvas and HTML text the engine
    // measured with (macOS system font), so selection boxes and alignment drifted. Other engines keep it: it keeps widths
    // independent of the zoom in Chromium and WebKit.
    expect(CANVAS_CSS).toContain('.cf-canvas{shape-rendering:geometricPrecision;text-rendering:geometricPrecision}')
    expect(CANVAS_CSS).toContain('@supports (-moz-appearance:none){.cf-canvas{text-rendering:auto}}')
    // The override comes after the base rule, or it would lose.
    expect(CANVAS_CSS.indexOf('@supports (-moz-appearance:none)')).toBeGreaterThan(CANVAS_CSS.indexOf('.cf-canvas{shape-rendering'))
  })
})

describe('optical size of drawn text', () => {
  it('is pinned to the size the text was measured at, on screen, in the text editor and in exported SVG', async () => {
    // A variable font with an `opsz` axis (the macOS system font) is drawn at the optical size of its rendered size in Firefox:
    // zoomed in, text came out 2.5% tighter than the canvas measured it at its own size, and the text editor wrapped likewise.
    const { createCanvasFlow } = await import('../../src/dom')
    const { exportToSvgString } = await import('../../src/core')
    const el = document.createElement('div')
    el.style.cssText = 'width:800px;height:600px'
    document.body.appendChild(el)
    const app = createCanvasFlow(el)
    try {
      const id = app.editor.createShape({ type: 'text', x: 0, y: 0, props: { text: 'Hello', fontSize: 24 } })
      app.editor.setCamera({ x: 0, y: 0, z: 2.5 }, { animate: false })
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      const t = app.root.querySelector<SVGTextElement>('.cf-canvas text')!
      expect(t.style.getPropertyValue('font-variation-settings')).toBe(`'opsz' 24`)
      app.editor.startEditing(id)
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      const ta = app.root.querySelector('textarea')!
      expect(ta.style.fontSize).toBe('60px')
      expect(ta.style.getPropertyValue('font-variation-settings')).toBe(`'opsz' 24`)
      expect(exportToSvgString(app.editor)?.svg).toContain(`style="font-variation-settings:'opsz' 24"`)
    } finally {
      app.destroy()
      el.remove()
    }
  })
})
