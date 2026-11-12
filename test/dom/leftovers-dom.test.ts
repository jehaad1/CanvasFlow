// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow, pickFiles } from '../../src/dom'

const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)))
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
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const key = (target: EventTarget, k: string, init: KeyboardEventInit & { keyCode?: number } = {}) => {
  const { keyCode, ...rest } = init
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true, ...rest })
  if (keyCode !== undefined) Object.defineProperty(ev, 'keyCode', { value: keyCode })
  target.dispatchEvent(ev)
  return ev
}

describe('7. Tab never traps keyboard users', () => {
  const setup = (n: number) => {
    const app = createCanvasFlow(host())
    const ids = Array.from({ length: n }, (_, i) => app.editor.createShape({ type: 'geo', x: i * 150, y: 0, props: { w: 100, h: 100 } }))
    app.editor.selectNone()
    app.root.focus()
    return { app, ids }
  }

  it('leaves the canvas at once when the page has no shapes', () => {
    const { app } = setup(0)
    expect(key(app.root, 'Tab').defaultPrevented).toBe(false)
    expect(key(app.root, 'Tab', { shiftKey: true }).defaultPrevented).toBe(false)
    app.destroy()
  })

  it('walks the shapes, then lets Tab leave from the last one (and Shift+Tab from the first)', () => {
    const { app, ids } = setup(3)
    const e = app.editor
    // No selection: Tab enters the walk at the first shape.
    expect(key(app.root, 'Tab').defaultPrevented).toBe(true)
    expect(e.getSelectedIds()).toEqual([ids[0]])
    // Shift+Tab on the first shape leaves backward and keeps the selection.
    expect(key(app.root, 'Tab', { shiftKey: true }).defaultPrevented).toBe(false)
    expect(e.getSelectedIds()).toEqual([ids[0]])
    expect(key(app.root, 'Tab').defaultPrevented).toBe(true)
    expect(key(app.root, 'Tab').defaultPrevented).toBe(true)
    expect(e.getSelectedIds()).toEqual([ids[2]])
    // On the last shape Tab goes on to the next control instead of wrapping around.
    expect(key(app.root, 'Tab').defaultPrevented).toBe(false)
    expect(e.getSelectedIds()).toEqual([ids[2]])
    // Shift+Tab walks back again.
    expect(key(app.root, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(e.getSelectedIds()).toEqual([ids[1]])
    app.destroy()
  })

  it('does not swallow Ctrl+Tab or Alt+Tab', () => {
    const { app } = setup(2)
    expect(key(app.root, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(key(app.root, 'Tab', { altKey: true }).defaultPrevented).toBe(false)
    app.destroy()
  })
})

describe('8. text editor measures only when something changed', () => {
  it('forces layout (scrollHeight) on text, zoom or size changes, not on every paint', async () => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', x: 50, y: 50, props: { text: 'hello' } })
    app.editor.startEditing(id)
    await frame()
    const ta = app.root.querySelector('textarea')!
    let reads = 0
    Object.defineProperty(ta, 'scrollHeight', { get: () => (reads++, 40), configurable: true })
    for (let i = 0; i < 5; i++) {
      app.invalidate()
      await frame()
      await frame()
    }
    expect(reads).toBe(0)
    // Typing changes the text: one measurement.
    ta.value = 'hello world'
    ta.dispatchEvent(new Event('input'))
    await frame()
    await frame()
    expect(reads).toBe(1)
    // Zooming changes the size on screen: measured again.
    app.editor.zoomIn?.()
    app.editor.setCamera({ ...app.editor.camera, z: app.editor.camera.z * 2 })
    await frame()
    await frame()
    expect(reads).toBe(2)
    // Panning only moves the box.
    app.editor.setCamera({ ...app.editor.camera, x: app.editor.camera.x + 30 })
    await frame()
    await frame()
    expect(reads).toBe(2)
    app.destroy()
  })
})

describe('9. keyCode 229 does not swallow Ctrl/Cmd+Enter', () => {
  const edit = async (type: 'text' | 'frame') => {
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type, props: type === 'frame' ? { w: 300, h: 200 } : { text: 'a' } })
    app.editor.startEditing(id)
    await frame()
    return { app, id, ta: app.root.querySelector('textarea')! }
  }

  it('Escape with keyCode 229 stays with the input method (Safari cancelling a composition)', async () => {
    const { app, ta } = await edit('text')
    key(ta, 'Escape', { keyCode: 229 })
    expect(app.editor.state.editingId).not.toBeNull()
    app.destroy()
  })

  it('Escape and Ctrl+Enter during a live composition never leave the editor', async () => {
    const { app, ta } = await edit('text')
    key(ta, 'Escape', { isComposing: true })
    key(ta, 'Enter', { isComposing: true, ctrlKey: true })
    expect(app.editor.state.editingId).not.toBeNull()
    ta.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    key(ta, 'Escape')
    expect(app.editor.state.editingId).not.toBeNull()
    app.destroy()
  })

  it('Ctrl+Enter and Cmd+Enter with keyCode 229 commit', async () => {
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      const { app, ta } = await edit('text')
      key(ta, 'Enter', { keyCode: 229, ...mod })
      expect(app.editor.state.editingId).toBeNull()
      app.destroy()
    }
  })

  it('a plain Enter with keyCode 229 (Safari confirming a composition) still does not commit a frame label', async () => {
    const { app, id, ta } = await edit('frame')
    key(ta, 'Enter', { keyCode: 229 })
    expect(app.editor.state.editingId).toBe(id)
    app.destroy()
  })

  it('other 229 keys stay with the input method', async () => {
    const { app, id, ta } = await edit('text')
    const ev = key(ta, 'Tab', { keyCode: 229 })
    expect(ev.defaultPrevented).toBe(false)
    expect(app.editor.state.editingId).toBe(id)
    app.destroy()
  })

  it('Escape while a composition is open belongs to the composition', async () => {
    const { app, id, ta } = await edit('text')
    ta.dispatchEvent(new Event('compositionstart'))
    key(ta, 'Escape', { keyCode: 229 })
    expect(app.editor.state.editingId).toBe(id)
    app.destroy()
  })

  it('a composition whose compositionend never came does not outlive focus (Escape works again)', async () => {
    const { app, id, ta } = await edit('text')
    ta.dispatchEvent(new Event('compositionstart'))
    // Switching windows keeps the edit (no commit) but ends any composition.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    ta.dispatchEvent(new Event('blur'))
    expect(app.editor.state.editingId).toBe(id)
    key(ta, 'Escape')
    expect(app.editor.state.editingId).toBeNull()
    app.destroy()
  })
})

describe('6. pickFiles without the input cancel event', () => {
  const stubClick = () => {
    let input: HTMLInputElement | undefined
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      input = this
    })
    return { get input() { return input! }, click }
  }

  it('resolves [] when the window regains focus and no file arrives, and cleans up', async () => {
    vi.useFakeTimers()
    const s = stubClick()
    const p = pickFiles('image/*')
    expect(document.querySelector('input[type=file]')).not.toBeNull()
    Object.defineProperty(s.input, 'oncancel', { value: undefined }) // a browser without the cancel event
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1100)
    await expect(p).resolves.toEqual([])
    expect(document.querySelector('input[type=file]')).toBeNull()
    expect(s.input.isConnected).toBe(false)
  })

  it('a change that follows the focus event wins over the fallback', async () => {
    vi.useFakeTimers()
    const s = stubClick()
    const p = pickFiles('image/*')
    Object.defineProperty(s.input, 'oncancel', { value: undefined })
    window.dispatchEvent(new Event('focus'))
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    Object.defineProperty(s.input, 'files', { value: [file] })
    await vi.advanceTimersByTimeAsync(300)
    s.input.dispatchEvent(new Event('change'))
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toEqual([file])
  })

  it('a slow picker still delivers its file after the window regains focus, even where cancel is native', async () => {
    vi.useFakeTimers()
    const s = stubClick()
    const p = pickFiles('image/*')
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(5000)
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    Object.defineProperty(s.input, 'files', { value: [file] })
    s.input.dispatchEvent(new Event('change'))
    await expect(p).resolves.toEqual([file])
  })

  it('the native cancel event still resolves at once, and the focus listener is gone afterwards', async () => {
    vi.useFakeTimers()
    const s = stubClick()
    const removed = vi.spyOn(window, 'removeEventListener')
    const p = pickFiles('image/*')
    s.input.dispatchEvent(new Event('cancel'))
    await expect(p).resolves.toEqual([])
    expect(removed).toHaveBeenCalledWith('focus', expect.any(Function))
    // A late focus must not settle anything twice or throw.
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(1500)
  })
})

/**
 * happy-dom does not retarget events at shadow boundaries, so a browser's behavior is simulated: the event travels
 * from the real element (so `composedPath()[0]` names it) but reports the shadow host as `target`, which is what a
 * window or document listener sees in a browser.
 */
const retargeted = (type: string, from: Element, host: Element, init: KeyboardEventInit = {}) => {
  const ev = type === 'keydown' ? new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }) : new Event(type, { bubbles: true, cancelable: true, composed: true })
  Object.defineProperty(ev, 'target', { get: () => host })
  from.dispatchEvent(ev)
  return ev
}

describe('10. a canvas inside a shadow root', () => {
  const setup = () => {
    const outer = host()
    const shadow = outer.attachShadow({ mode: 'open' })
    const inner = host(shadow)
    const app = createCanvasFlow(inner)
    const id = app.editor.createShape({ type: 'geo', x: 10, y: 10, props: { w: 100, h: 100 } })
    app.editor.setSelectedIds([id])
    return { app, id, shadow }
  }

  it('arrow keys pressed on a UI control inside the shadow root do not nudge the selection', () => {
    const { app, id } = setup()
    const btn = document.createElement('button')
    btn.setAttribute('data-cf-ui', '')
    app.root.appendChild(btn)
    btn.focus()
    const before = app.editor.getShape(id)!.x
    retargeted('keydown', btn, (app.root.getRootNode() as ShadowRoot).host, { key: 'ArrowRight', code: 'ArrowRight' })
    expect(app.editor.getShape(id)!.x).toBe(before)
    // The same key from the canvas itself does move it.
    app.root.focus()
    key(app.root, 'ArrowRight')
    expect(app.editor.getShape(id)!.x).not.toBe(before)
    app.destroy()
  })

  it('copy from an input inside the shadow root is left to the input', () => {
    const { app } = setup()
    const input = document.createElement('input')
    app.root.appendChild(input)
    input.focus()
    const copy = vi.spyOn(app.editor, 'copy')
    retargeted('copy', input, (app.root.getRootNode() as ShadowRoot).host)
    expect(copy).not.toHaveBeenCalled()
    app.destroy()
  })

  it('closing the text editor hands focus back to the canvas', async () => {
    const { app } = setup()
    const id = app.editor.createShape({ type: 'text', x: 200, y: 200, props: { text: 'hi' } })
    app.editor.startEditing(id)
    await frame()
    const ta = app.root.querySelector('textarea')!
    expect((app.root.getRootNode() as ShadowRoot).activeElement).toBe(ta)
    app.editor.stopEditing()
    await frame()
    expect((app.root.getRootNode() as ShadowRoot).activeElement).toBe(app.root)
    app.destroy()
  })
})

describe('storage adapters tell other tabs', () => {
  it('localStorageAdapter.subscribe hears storage events for its key only', async () => {
    const { localStorageAdapter } = await import('../../src/dom/persistence')
    const store = window.localStorage
    const a = localStorageAdapter(store)
    let hits = 0
    const off = a.subscribe!('doc', () => hits++)
    window.dispatchEvent(new StorageEvent('storage', { key: 'doc', storageArea: store }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'other', storageArea: store }))
    off()
    window.dispatchEvent(new StorageEvent('storage', { key: 'doc', storageArea: store }))
    expect(hits).toBe(1)
  })
})
