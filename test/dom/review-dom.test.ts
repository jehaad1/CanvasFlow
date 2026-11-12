// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'

const hosts: HTMLElement[] = []
const host = (parent: ParentNode = document.body) => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  parent.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => {
  hosts.splice(0).forEach((h) => h.remove())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const ptr = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, composed: true, ...init })

describe('keyboard focus follows the pointer to the canvas', () => {
  it('a press on the canvas takes focus from the interface control that still holds it', () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'geo', x: 10, y: 10, props: { w: 100, h: 100 } })
    app.editor.setSelectedIds([id])
    // The tool button the user just clicked keeps focus in Chromium; its Arrow, Enter and Space keys belong to the button.
    const btn = document.createElement('button')
    btn.setAttribute('data-cf-ui', '')
    app.uiLayer.appendChild(btn)
    btn.focus()
    expect(document.activeElement).toBe(btn)
    app.root.dispatchEvent(ptr('pointerdown', 400, 400))
    app.root.dispatchEvent(ptr('pointerup', 400, 400))
    expect(document.activeElement).toBe(app.root)
    // So the arrows nudge again.
    app.editor.setSelectedIds([id])
    const x = app.editor.getShape(id)!.x
    app.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true, composed: true }))
    expect(app.editor.getShape(id)!.x).not.toBe(x)
    app.destroy()
  })

  it('a press on the canvas leaves the text being edited alone', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', x: 200, y: 200, props: { text: 'hi' } })
    app.editor.startEditing(id)
    await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    const ta = app.root.querySelector('textarea')!
    expect(document.activeElement).toBe(ta)
    const down = vi.spyOn(app.root, 'focus')
    ta.dispatchEvent(ptr('pointerdown', 210, 210))
    expect(down).not.toHaveBeenCalled()
    app.destroy()
  })
})

describe('wheel over the interface', () => {
  const over = (app: { uiLayer: HTMLElement }, init: WheelEventInit) => {
    const panel = document.createElement('div')
    panel.setAttribute('data-cf-ui', '')
    app.uiLayer.appendChild(panel)
    const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, deltaY: 40, ...init })
    // happy-dom's WheelEvent drops the modifier flags.
    for (const k of ['ctrlKey', 'shiftKey'] as const) Object.defineProperty(ev, k, { value: !!init[k] })
    panel.dispatchEvent(ev)
    return ev
  }

  it('a pinch or Ctrl+wheel over a panel does not zoom the whole page', () => {
    const app = createCanvasFlow(host())
    expect(over(app, { ctrlKey: true }).defaultPrevented).toBe(true)
    app.destroy()
  })

  it('a plain wheel over a panel is left to the panel (it may scroll)', () => {
    const app = createCanvasFlow(host())
    const z = app.editor.zoom
    expect(over(app, {}).defaultPrevented).toBe(false)
    expect(app.editor.zoom).toBe(z)
    app.destroy()
  })
})

describe('text and links dragged in from another page', () => {
  const drag = (target: EventTarget, type: string, data: Record<string, string>, files: File[] = []) => {
    const ev = new Event(type, { bubbles: true, cancelable: true, composed: true }) as Event & Record<string, unknown>
    ev.dataTransfer = { types: [...Object.keys(data), ...(files.length ? ['Files'] : [])], getData: (t: string) => data[t] ?? '', files, dropEffect: 'none' }
    ev.clientX = 300
    ev.clientY = 200
    target.dispatchEvent(ev)
    return ev
  }

  it('a dropped link is taken by the board instead of navigating the tab away', async () => {
    const app = createCanvasFlow(host())
    const data = { 'text/uri-list': 'https://example.com/page', 'text/plain': 'https://example.com/page' }
    expect(drag(app.root, 'dragenter', data).defaultPrevented).toBe(true)
    const over = drag(app.root, 'dragover', data)
    expect(over.defaultPrevented).toBe(true)
    expect((over.dataTransfer as { dropEffect: string }).dropEffect).toBe('copy')
    expect(drag(app.root, 'drop', data).defaultPrevented).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    const texts = app.editor.getCurrentPageShapes().filter((s) => s.type === 'text')
    expect(texts.map((s) => (s.props as { text: string }).text)).toEqual(['https://example.com/page'])
    app.destroy()
  })

  it('a read-only board refuses the drop but still keeps the browser from navigating', () => {
    const app = createCanvasFlow(host(), { readonly: true })
    const over = drag(app.root, 'dragover', { 'text/plain': 'hello' })
    expect(over.defaultPrevented).toBe(true)
    expect((over.dataTransfer as { dropEffect: string }).dropEffect).toBe('none')
    app.destroy()
  })

  it('text fields keep their own drag and drop', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', x: 200, y: 200, props: { text: 'hi' } })
    app.editor.startEditing(id)
    await new Promise((r) => requestAnimationFrame(() => r(undefined)))
    const ta = app.root.querySelector('textarea')!
    expect(drag(ta, 'dragover', { 'text/plain': 'hi' }).defaultPrevented).toBe(false)
    // The drop itself bubbles up to the board: it must leave it to the field (not cancel it, not add a second text shape).
    const before = app.editor.getCurrentPageShapes().length
    expect(drag(ta, 'drop', { 'text/plain': 'dropped words' }).defaultPrevented).toBe(false)
    await new Promise((r) => setTimeout(r, 10))
    expect(app.editor.getCurrentPageShapes().length).toBe(before)
    app.destroy()
  })

  it('files still show the drop hint and text does not', () => {
    const app = createCanvasFlow(host())
    drag(app.root, 'dragenter', { 'text/plain': 'x' })
    expect(app.root.dataset.draggingFile).toBeUndefined()
    drag(app.root, 'dragenter', {}, [new File(['x'], 'a.png', { type: 'image/png' })])
    expect(app.root.dataset.draggingFile).toBe('true')
    app.destroy()
  })
})

describe('PNG export embeds the pictures that live at a URL', () => {
  const svg = (href: string) => `<svg xmlns="http://www.w3.org/2000/svg"><image href="${href}" x="0" y="0" width="10" height="10"/></svg>`

  it('replaces a fetched picture with a data URL and leaves embedded ones alone', async () => {
    const { inlineImages } = await import('../../src/dom')
    const fetched: string[] = []
    vi.stubGlobal('fetch', async (u: string) => {
      fetched.push(u)
      return new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))
    })
    const out = await inlineImages(svg('https://cdn.example.com/a.png?x=1&amp;y=2') + svg('data:image/png;base64,AAAA'))
    // The attribute was XML-escaped: the request is for the real URL.
    expect(fetched).toEqual(['https://cdn.example.com/a.png?x=1&y=2'])
    expect(out).toContain('<image href="data:image/png;base64,')
    expect(out).not.toContain('cdn.example.com')
    expect(out).toContain('base64,AAAA')
  })

  it('keeps a picture it cannot read, and never fetches a script URL', async () => {
    const { inlineImages } = await import('../../src/dom')
    const fetchSpy = vi.fn(async () => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const out = await inlineImages(svg('https://cdn.example.com/b.png') + svg('javascript:alert(1)'))
    expect(out).toContain('https://cdn.example.com/b.png')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('never lets a server-chosen Content-Type into the markup', async () => {
    const { inlineImages } = await import('../../src/dom')
    vi.stubGlobal('fetch', async () => new Response(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png;x="y" onload="1"/><rect width="9' })))
    const out = await inlineImages(svg('https://evil.example.com/a.png'))
    expect(out).not.toContain('onload')
    expect(out).not.toContain('<rect')
    expect(out).toMatch(/^<svg[^>]*><image href="data:image\/png;base64,[A-Za-z0-9+/=]*" x="0"/)
  })

  it('does not wait forever for a picture that never arrives, and keeps the ones that did', async () => {
    const { inlineImages } = await import('../../src/dom')
    vi.stubGlobal('fetch', (u: string, init?: { signal?: AbortSignal }) =>
      u.includes('slow')
        ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
        : Promise.resolve(new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))),
    )
    const out = await inlineImages(svg('https://slow.example.com/a.png') + svg('https://fast.example.com/b.png'), { timeoutMs: 100 })
    expect(out).toContain('https://slow.example.com/a.png')
    expect(out).not.toContain('fast.example.com')
  })

  it('skips a picture whose declared size is over the limit without downloading it', async () => {
    const { inlineImages } = await import('../../src/dom')
    const blob = vi.fn()
    vi.stubGlobal('fetch', async () => ({ ok: true, headers: new Headers({ 'content-length': String(26 * 1024 * 1024) }), blob }))
    const s = svg('https://cdn.example.com/huge.png')
    expect(await inlineImages(s)).toBe(s)
    expect(blob).not.toHaveBeenCalled()
  })

  it('does nothing, and does not fetch, when every picture is embedded', async () => {
    const { inlineImages } = await import('../../src/dom')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const s = svg('data:image/png;base64,AAAA')
    expect(await inlineImages(s)).toBe(s)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
