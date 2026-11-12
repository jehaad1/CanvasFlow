// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'

/** Frames only run when the test says so: in a browser a 0 ms timer beats the next animation frame. */
let pending: FrameRequestCallback[] = []
const flush = () => {
  const run = pending
  pending = []
  for (const cb of run) cb(0)
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

const hosts: HTMLElement[] = []
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
beforeEach(() => {
  pending = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => pending.push(cb))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})
afterEach(() => {
  hosts.splice(0).forEach((h) => h.remove())
  vi.restoreAllMocks()
})

const edit = async (props: Record<string, unknown> = { w: 200, h: 100, text: '' }, type = 'geo') => {
  const app = createCanvasFlow(host())
  const id = app.editor.createShape({ type, x: 100, y: 100, props })
  app.editor.startEditing(id)
  flush()
  const ta = app.root.querySelector('textarea') as HTMLTextAreaElement
  return { app, id, ta }
}
const type = (ta: HTMLTextAreaElement, value: string) => {
  ta.value = value
  ta.dispatchEvent(new Event('input', { bubbles: true }))
}
const textOf = (app: { editor: { getShape(id: string): { props: unknown } | undefined } }, id: string) => (app.editor.getShape(id)!.props as { text: string }).text

describe('the editor closing before the textarea hears about it', () => {
  it('a blur that arrives after the editor stopped editing (click on the canvas) adds no undo step', async () => {
    const { app, id, ta } = await edit()
    type(ta, 'hello')
    expect(textOf(app, id)).toBe('hello')
    // The click reaches the canvas first: the editor stops editing, then the browser moves focus and the textarea blurs.
    app.editor.stopEditing()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ta.blur()
    await tick(20)
    // One undo reverts the whole edit; a second step created by the late blur would leave the text in place.
    app.editor.undo()
    expect(textOf(app, id)).toBe('')
    app.destroy()
  })

  it('a late blur does not write back text the editor already trimmed or removed', async () => {
    const { app, id, ta } = await edit()
    type(ta, 'hello   ')
    app.editor.stopEditing()
    expect(textOf(app, id)).toBe('hello')
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ta.blur()
    await tick(20)
    expect(textOf(app, id)).toBe('hello')
    app.destroy()
  })

  it('a late blur on an empty text shape the editor deleted does not bring it back', async () => {
    const { app, id, ta } = await edit({ text: '' }, 'text')
    app.editor.stopEditing()
    expect(app.editor.getShape(id)).toBeUndefined()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    ta.blur()
    await tick(20)
    expect(app.editor.getShape(id)).toBeUndefined()
    app.destroy()
  })
})

describe('Tab inside the textarea', () => {
  const tab = (ta: HTMLTextAreaElement) => {
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    ta.dispatchEvent(ev)
    return ev
  }

  it('inserts through the browser so the textarea keeps its own undo history', async () => {
    const { app, id, ta } = await edit()
    type(ta, 'ab')
    ta.setSelectionRange(1, 1)
    const exec = vi.fn((_cmd: string, _ui?: boolean, text?: string) => {
      ta.value = 'a' + text + 'b'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })
    ;(document as unknown as { execCommand: unknown }).execCommand = exec
    const ev = tab(ta)
    expect(ev.defaultPrevented).toBe(true)
    expect(exec).toHaveBeenCalledWith('insertText', false, '  ')
    expect(textOf(app, id)).toBe('a  b')
    delete (document as unknown as { execCommand?: unknown }).execCommand
    app.destroy()
  })

  it('falls back to writing the value where execCommand is unavailable', async () => {
    const { app, id, ta } = await edit()
    type(ta, 'ab')
    ta.setSelectionRange(1, 1)
    ;(document as unknown as { execCommand: unknown }).execCommand = () => false
    tab(ta)
    expect(textOf(app, id)).toBe('a  b')
    expect(ta.selectionStart).toBe(3)
    delete (document as unknown as { execCommand?: unknown }).execCommand
    app.destroy()
  })
})

describe('the textarea follows the shape it edits', () => {
  const wrapOf = (app: { root: HTMLElement }) => app.root.querySelector('.cf-text-editor') as HTMLElement

  it('moves with the shape, scales with the zoom and closes when the shape is deleted', async () => {
    const { app, id, ta } = await edit()
    const before = wrapOf(app).style.transform
    app.editor.updateShape({ id, x: 300 })
    flush()
    const moved = wrapOf(app).style.transform
    expect(moved).not.toBe(before)
    const size = ta.style.fontSize
    app.editor.setCamera({ z: 2 })
    flush()
    expect(ta.style.fontSize).not.toBe(size)
    app.editor.deleteShapes([id])
    flush()
    expect(wrapOf(app).hidden).toBe(true)
    expect(app.editor.state.editingId).toBeNull()
    app.destroy()
  })

  it('a pending blur from a closed editor does not commit the next shape that opens', async () => {
    const { app, id, ta } = await edit()
    const other = app.editor.createShape({ type: 'geo', x: 500, y: 100, props: { w: 100, h: 100, text: 'x' } })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    app.editor.stopEditing()
    flush()
    expect(wrapOf(app).hidden).toBe(true)
    app.editor.startEditing(other)
    flush()
    expect(app.editor.state.editingId).toBe(other)
    await tick(20)
    expect(app.editor.state.editingId).toBe(other)
    void id
    void ta
    app.destroy()
  })
})

describe('opening the editor', () => {
  it('focuses the textarea in the same turn as startEditing, before any frame is painted', () => {
    // Real-browser bug: focus ran on the next frame, so the soft keyboard never opened on iOS Safari (focus must happen inside the
    // gesture) and the first keys typed after a click went to the canvas shortcuts.
    const app = createCanvasFlow(host())
    const id = app.editor.createShape({ type: 'text', x: 100, y: 100, props: { text: '', autoSize: true } })
    app.editor.startEditing(id)
    expect(pending.length).toBeGreaterThan(0)
    const ta = app.root.querySelector('textarea') as HTMLTextAreaElement
    expect(ta.parentElement!.hidden).toBe(false)
    expect(document.activeElement).toBe(ta)
    app.destroy()
  })
})
