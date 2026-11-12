// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow, defineCanvasFlowElement, indexedDBAdapter, insertDataTransfer, insertImageFiles, insertText, isSafeUrl, PatternRegistry, svgEl } from '../../src/dom'

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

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

/** A DataTransfer stand-in for paste and drop. */
const transfer = (data: Record<string, string>, files: File[] = []) => ({ getData: (t: string) => data[t] ?? '', files, types: Object.keys(data) }) as unknown as DataTransfer

describe('app lifecycle', () => {
  it('destroy twice is harmless and a destroyed app never schedules another frame', () => {
    const app = createCanvasFlow(host())
    app.destroy()
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    app.invalidate()
    expect(raf).not.toHaveBeenCalled()
    expect(() => app.destroy()).not.toThrow()
  })

  it('a text editor left mid-blur does not touch the editor after destroy', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', props: { text: 'hi' } })
    app.editor.startEditing(id)
    await frame()
    const ta = app.root.querySelector('textarea')!
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ta.dispatchEvent(new Event('blur'))
    const stop = vi.spyOn(app.editor, 'stopEditing')
    app.destroy()
    stop.mockClear()
    await tick(20)
    expect(stop).not.toHaveBeenCalled()
  })
})

describe('overlay layers', () => {
  it('removing a layer twice unsubscribes it once', () => {
    const app = createCanvasFlow(host())
    let calls = 0
    const layer = Object.assign(() => '', { subscribe: () => () => void calls++ })
    const off = app.addOverlayLayer(layer)
    off()
    off()
    expect(calls).toBe(1)
    app.destroy()
  })
})

describe('rendering', () => {
  it('re-renders shapes whose label direction depends on the document direction', async () => {
    const app = createCanvasFlow(host(), { dir: 'ltr' })
    const id = app.editor.createShape({ type: 'geo', props: { w: 200, h: 100, text: '123', align: 'start', dir: 'auto' } })
    await frame()
    const dirOf = () => app.root.querySelector(`[data-shape-id="${id}"] text`)?.getAttribute('direction')
    expect(dirOf()).toBe('ltr')
    app.setDirection('rtl')
    await frame()
    expect(dirOf()).toBe('rtl')
    app.destroy()
  })

  it('never lets a document break out of an overlay attribute', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'geo', props: { w: 100, h: 100 } })
    const shape = app.editor.getShape(id)!
    vi.spyOn(app.editor.getShapeUtil(shape), 'getIndicatorPath').mockReturnValue('M0,0" onload="window.__pwn=1" x="')
    app.editor.updateState({ dropTargetId: id })
    await frame()
    expect(app.overlay.svg.querySelector('path')).not.toBeNull()
    expect(app.overlay.svg.querySelector('[onload]')).toBeNull()
    app.destroy()
  })

  it('treats a pattern gap as a number, never as markup', () => {
    const defs = svgEl(document, 'defs')
    const patterns = new PatternRegistry(defs, 'x')
    patterns.url({ pattern: 'dots', color: 'red', gap: '8" onload="window.__pwn=1' as never })
    expect(defs.querySelector('[onload]')).toBeNull()
    expect(defs.querySelector('pattern')?.getAttribute('width')).toBe('8')
  })

  it('does not hand a javascript: image source to the browser', async () => {
    const app = createCanvasFlow(host())
    const assetId = app.editor.createAsset({ type: 'image', props: { src: 'javascript:window.__pwn=1', w: 10, h: 10, mimeType: 'image/png', name: 'x' } })
    const id = app.editor.createShape({ type: 'image', props: { assetId, w: 10, h: 10 } })
    await frame()
    const img = app.root.querySelector(`[data-shape-id="${id}"] image`)
    expect(img?.getAttribute('href') ?? '').not.toMatch(/javascript:/i)
    app.destroy()
  })

  it('does not mount an iframe pointing at a javascript: URL', async () => {
    const app = createCanvasFlow(host())
    app.editor.createShape({ type: 'embed', props: { url: 'javascript:window.__pwn=1', w: 200, h: 100 } })
    await frame()
    const srcs = Array.from(app.renderer.html.querySelectorAll('iframe')).map((f) => f.getAttribute('src') ?? '')
    expect(srcs.some((s) => /^\s*javascript:/i.test(s))).toBe(false)
    app.destroy()
  })
})

describe('isSafeUrl', () => {
  it('allows the web and relative paths, and refuses script-bearing schemes however they are spelled', () => {
    for (const ok of ['https://a.test/x', 'http://a.test', '/img/a.png', 'a.png', '#frag']) expect(isSafeUrl(ok)).toBe(true)
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<script>', 'vbscript:x']) expect(isSafeUrl(bad)).toBe(false)
    expect(isSafeUrl('data:image/png;base64,AAAA')).toBe(false)
    expect(isSafeUrl('data:image/png;base64,AAAA', true)).toBe(true)
    expect(isSafeUrl('blob:https://a.test/1', true)).toBe(true)
    expect(isSafeUrl('data:text/html,x', true)).toBe(false)
  })
})

describe('text editor', () => {
  it('does not commit a frame label on the Enter that confirms an IME composition (Safari fires it after compositionend)', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'frame', props: { w: 400, h: 300 } })
    app.editor.startEditing(id)
    await frame()
    const ta = app.root.querySelector('textarea')!
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(enter, 'keyCode', { value: 229 })
    ta.dispatchEvent(enter)
    expect(app.editor.state.editingId).toBe(id)
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(app.editor.state.editingId).toBeNull()
    app.destroy()
  })

  it('keeps text still being composed when focus leaves the editor', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', props: { text: 'a' } })
    app.editor.startEditing(id)
    await frame()
    const ta = app.root.querySelector('textarea')!
    ta.dispatchEvent(new Event('compositionstart'))
    ta.value = 'abc'
    app.root.focus()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ta.dispatchEvent(new Event('blur'))
    await tick(20)
    expect(app.editor.state.editingId).toBeNull()
    expect((app.editor.getShape(id)!.props as { text: string }).text).toBe('abc')
    app.destroy()
  })
})

describe('keyboard', () => {
  it('works for a canvas mounted inside a shadow root', async () => {
    const outer = host()
    const shadow = outer.attachShadow({ mode: 'open' })
    const inner = host(shadow)
    const app = createCanvasFlow(inner)
    app.root.focus()
    app.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true, composed: true, cancelable: true }))
    expect(app.editor.state.toolId).not.toBe('select')
    app.destroy()
  })

  it('injects the canvas styles into the shadow root that hosts it', () => {
    const outer = host()
    const shadow = outer.attachShadow({ mode: 'open' })
    const app = createCanvasFlow(host(shadow))
    expect(shadow.getElementById('canvasflow-canvas-css')).not.toBeNull()
    app.destroy()
  })
})

describe('paste and drop', () => {
  it('reads pasted HTML as text without parsing it into the live document', async () => {
    const app = createCanvasFlow(host())
    const setter = vi.spyOn(Element.prototype, 'innerHTML', 'set')
    const ids = await insertDataTransfer(app.editor, transfer({ 'text/html': '<img src=x onerror="window.__pwn=1">hello <b>world</b>' }))
    expect(setter).not.toHaveBeenCalled()
    expect((globalThis as { __pwn?: number }).__pwn).toBeUndefined()
    expect((app.editor.getShape(ids[0]!)!.props as { text: string }).text).toBe('hello world')
    app.destroy()
  })

  it('refuses huge image files with a toast', async () => {
    const app = createCanvasFlow(host())
    const toasts: string[] = []
    app.editor.on('toast', (t) => toasts.push(t.message))
    const big = new File(['x'], 'big.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: 200 * 1024 * 1024 })
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    expect(await insertImageFiles(app.editor, [big])).toEqual([])
    expect(read).not.toHaveBeenCalled()
    expect(toasts.length).toBe(1)
    app.destroy()
  })

  it('tells the user when a dropped document is not a CanvasFlow file', async () => {
    const app = createCanvasFlow(host())
    const toasts: string[] = []
    app.editor.on('toast', (t) => toasts.push(t.message))
    await insertDataTransfer(app.editor, transfer({}, [new File(['nope'], 'a.json', { type: 'application/json' })]))
    expect(toasts.length).toBe(1)
    app.destroy()
  })

  it('only embeds links whose host is on the embed list', async () => {
    const app = createCanvasFlow(host())
    const [evil] = await insertText(app.editor, 'https://evil.example/?x=youtube.com/watch')
    expect(app.editor.getShape(evil!)!.type).toBe('text')
    const [ok] = await insertText(app.editor, 'https://www.youtube.com/watch?v=abc')
    expect(app.editor.getShape(ok!)!.type).toBe('embed')
    app.destroy()
  })

  it('stops the browser from opening a file dropped on a read-only canvas', () => {
    const app = createCanvasFlow(host(), { readonly: true })
    const over = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'], dropEffect: 'copy' } })
    app.root.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)
    expect((over as unknown as { dataTransfer: { dropEffect: string } }).dataTransfer.dropEffect).toBe('none')
    app.destroy()
  })
})

describe('custom element', () => {
  it('keeps its document when the element is moved within the page', async () => {
    defineCanvasFlowElement('cf-review-move')
    const el = document.createElement('cf-review-move') as HTMLElement & { app: { editor: { createShape(s: unknown): string }; destroy(): void } | null }
    const a = host()
    const b = host()
    a.appendChild(el)
    const app = el.app!
    expect(app).not.toBeNull()
    b.appendChild(el)
    await Promise.resolve()
    expect(el.app).toBe(app)
    el.remove()
    await Promise.resolve()
    expect(el.app).toBeNull()
  })
})

describe('storage', () => {
  it('survives a browser where touching localStorage throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError')
      },
    })
    try {
      const memory = { get: () => null, set: () => {}, remove: () => {} }
      expect(() => createCanvasFlow(host(), { persistenceKey: 'k', storage: memory }).destroy()).not.toThrow()
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  it('rejects instead of hanging when an IndexedDB transaction aborts', async () => {
    const fake = {
      open: () => {
        const req: Record<string, unknown> = {}
        queueMicrotask(() => {
          req.result = {
            transaction: () => {
              const t: Record<string, unknown> = { objectStore: () => ({ get: () => ({}), put: () => ({}) }) }
              queueMicrotask(() => (t.onabort as () => void)?.())
              return t
            },
          }
          ;(req.onsuccess as () => void)()
        })
        return req
      },
    }
    vi.stubGlobal('indexedDB', fake)
    const adapter = indexedDBAdapter('x')
    const settled = Promise.resolve(adapter.get('k')).then(
      () => 'resolved',
      () => 'rejected',
    )
    const result = await Promise.race([settled, tick(100).then(() => 'hung')])
    expect(result).toBe('rejected')
  })

  describe('indexedDB crash-recovery copy', () => {
    beforeEach(() => {
      const m = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, String(v)),
        removeItem: (k: string) => void m.delete(k),
      })
    })
    // A small in-memory IndexedDB: one store, requests resolve inside the transaction.
    const fakeIndexedDB = () => {
      const data = new Map<string, unknown>()
      const db = {
        onversionchange: null,
        close: () => {},
        transaction: () => {
          const t: Record<string, unknown> = {}
          const req = (run: () => unknown) => {
            const r: Record<string, unknown> = {}
            setTimeout(() => {
              r.result = run()
              ;(t.oncomplete as () => void)?.()
            }, 5)
            return r
          }
          t.objectStore = () => ({
            get: (k: string) => req(() => data.get(k)),
            put: (v: unknown, k: string) => req(() => void data.set(k, v)),
            delete: (k: string) => req(() => void data.delete(k)),
          })
          return t
        },
      }
      return {
        data,
        open: () => {
          const r: Record<string, unknown> = { result: db }
          queueMicrotask(() => (r.onsuccess as () => void)())
          return r
        },
      }
    }

    it('a finished save clears an older recovery copy, so another tab cannot write it back', async () => {
      const fake = fakeIndexedDB()
      vi.stubGlobal('indexedDB', fake)
      localStorage.setItem('k:pending', JSON.stringify({ at: Date.now() - 1000, text: 'old' }))
      const adapter = indexedDBAdapter('stale')
      await adapter.set('k', 'new')
      expect(localStorage.getItem('k:pending')).toBeNull()
      expect(await adapter.get('k')).toBe('new')
    })

    it('a recovery copy written while a save is in flight (a newer edit) survives it', async () => {
      const fake = fakeIndexedDB()
      vi.stubGlobal('indexedDB', fake)
      const adapter = indexedDBAdapter('inflight')
      const saving = adapter.set('k', 'v1')
      await tick(3)
      adapter.setSync!('k', 'v2')
      await saving
      expect(await adapter.get('k')).toBe('v2')
      expect(localStorage.getItem('k:pending')).toBeNull()
    })

    it('a bare-text recovery copy from an older version is still promoted', async () => {
      vi.stubGlobal('indexedDB', fakeIndexedDB())
      localStorage.setItem('k2:pending', 'legacy text')
      expect(await indexedDBAdapter('legacy').get('k2')).toBe('legacy text')
      expect(localStorage.getItem('k2:pending')).toBeNull()
    })
  })

  it('the SVG renderer blanks an image whose source is a script URL', async () => {
    const { buildNode } = await import('../../src/dom/svg-dom')
    const defs = svgEl(document, 'defs')
    const ctx = { doc: document, patterns: new PatternRegistry(defs, 'p'), uid: () => 'u', defs }
    const bad = buildNode({ type: 'image', href: 'javascript:alert(1)', x: 0, y: 0, w: 5, h: 5 }, ctx)!
    expect(bad.getAttribute('href') ?? '').toBe('')
    const good = buildNode({ type: 'image', href: 'https://example.com/a.png', x: 0, y: 0, w: 5, h: 5 }, ctx)!
    expect(good.getAttribute('href')).toBe('https://example.com/a.png')
  })
})
