// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow, defineCanvasFlowElement, openDocumentFile, PatternRegistry, svgEl } from '../../src/dom'

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

const hosts: HTMLElement[] = []
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => {
  hosts.splice(0).forEach((h) => h.remove())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('failure containment', () => {
  it('one shape whose render throws does not blank the shapes after it or the overlay', async () => {
    const app = createCanvasFlow(host())
    const e = app.editor
    const bad = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 50, h: 50 } })
    const good = e.createShape({ type: 'geo', x: 100, y: 0, props: { w: 50, h: 50 } })
    const real = e.getRenderNode.bind(e)
    vi.spyOn(e, 'getRenderNode').mockImplementation((s, o) => {
      if (s.id === bad) throw new Error('boom')
      return real(s, o)
    })
    app.renderer.invalidate()
    app.addOverlayLayer(() => '<circle class="mark" r="3"/>')
    expect(() => app.renderer.render()).not.toThrow()
    expect(app.renderer.getShapeElement(good)?.firstChild).toBeTruthy()
    app.destroy()
  })

  it('an overlay layer that throws does not take the selection outline with it', () => {
    const app = createCanvasFlow(host())
    const e = app.editor
    const id = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 50, h: 50 } })
    e.setSelectedIds([id])
    app.addOverlayLayer(() => {
      throw new Error('boom')
    })
    expect(() => app.overlay.render()).not.toThrow()
    expect(app.overlay.svg.querySelector('.cf-ind-selected')).toBeTruthy()
    app.destroy()
  })

  it('destroy unsubscribes overlay layers that were never removed by hand', () => {
    const app = createCanvasFlow(host())
    let live = 0
    app.addOverlayLayer(Object.assign(() => '', { subscribe: () => (live++, () => void live--) }))
    expect(live).toBe(1)
    app.destroy()
    expect(live).toBe(0)
  })
})

describe('<canvas-flow>', () => {
  it('keeps options.readonly when no readonly attribute is present', () => {
    defineCanvasFlowElement('cf-final-b-ro')
    const el = document.createElement('cf-final-b-ro') as HTMLElement & { options: object; editor: { isReadonly: boolean } | null }
    el.options = { readonly: true }
    document.body.appendChild(el)
    hosts.push(el)
    expect(el.editor!.isReadonly).toBe(true)
  })

  it('assigning extensions twice cleans up the first run instead of stacking UI', () => {
    defineCanvasFlowElement('cf-final-b-ext')
    const el = document.createElement('cf-final-b-ext') as HTMLElement & { extensions: ((a: unknown) => () => void)[] }
    document.body.appendChild(el)
    hosts.push(el)
    let live = 0
    const ext = () => {
      live++
      return () => void live--
    }
    el.extensions = [ext]
    el.extensions = [ext]
    expect(live).toBe(1)
  })
})

describe('openDocumentFile', () => {
  it('does not throw when the file cannot be read', async () => {
    const app = createCanvasFlow(host())
    const toasts: string[] = []
    app.editor.on('toast', (t) => void toasts.push(t.message))
    const orig = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = orig(tag)
      if (tag === 'input') {
        const bad = { name: 'x.canvasflow', size: 3, text: () => Promise.reject(new Error('gone')) }
        Object.defineProperty(el, 'files', { value: [bad] })
        el.click = () => setTimeout(() => el.dispatchEvent(new Event('change')), 0)
      }
      return el
    }) as never)
    await expect(openDocumentFile(app.editor, document)).resolves.toBe(false)
    await tick()
    expect(toasts.join()).toMatch(/x\.canvasflow/)
    app.destroy()
  })
})

describe('pattern registry', () => {
  it('shares one pattern between paints that draw the same thing', () => {
    const defs = svgEl(document, 'defs')
    const reg = new PatternRegistry(defs, 'cf-b')
    reg.url({ pattern: 'dots', color: 'red', gap: NaN } as never)
    reg.url({ pattern: 'dots', color: 'red', gap: -4 } as never)
    reg.url({ pattern: 'dots', color: 'red', gap: 'x' } as never)
    reg.url({ pattern: 'dots', color: 'red' } as never)
    reg.url({ pattern: 'dots', color: 'red', gap: 9000 } as never)
    reg.url({ pattern: 'dots', color: 'red', gap: 5000 } as never)
    expect(defs.children.length).toBe(2)
  })
})
