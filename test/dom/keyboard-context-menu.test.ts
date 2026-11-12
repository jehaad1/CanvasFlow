// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'

const hosts: HTMLElement[] = []
afterEach(() => hosts.splice(0).forEach((h) => h.remove()))

function setup() {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  const app = createCanvasFlow(el)
  app.editor.setViewport(800, 600)
  app.root.focus()
  const seen: { point: { x: number; y: number }; shapeId: string | null }[] = []
  app.editor.on('contextmenu', (p) => seen.push({ point: { x: p.point.x, y: p.point.y }, shapeId: p.shapeId }))
  return { app, seen }
}

const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init })
  target.dispatchEvent(ev)
  return ev
}

describe('keyboard-opened context menu', () => {
  it('Shift+F10 opens it at the center of the selection, and swallows the browser menu event that follows', () => {
    const { app, seen } = setup()
    const e = app.editor
    const id = e.createShape({ type: 'geo', x: 100, y: 100, props: { w: 200, h: 100 } })
    e.setSelectedIds([id])
    const want = e.pageToScreen({ x: 200, y: 150 })

    const ev = press(app.root, 'F10', { shiftKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(seen).toEqual([{ point: { x: want.x, y: want.y }, shapeId: id }])

    // The browser then raises its own `contextmenu` with its own coordinates (here the corner): it must not open a second menu there.
    const native = new MouseEvent('contextmenu', { clientX: 0, clientY: 0, bubbles: true, cancelable: true })
    app.root.dispatchEvent(native)
    expect(native.defaultPrevented).toBe(true)
    expect(seen).toHaveLength(1)

    // A later right click is the pointer's again.
    const click = new MouseEvent('contextmenu', { clientX: 10, clientY: 20, bubbles: true, cancelable: true })
    app.root.dispatchEvent(click)
    expect(seen).toHaveLength(2)
    expect(seen[1]!.point.x).toBeCloseTo(10 - app.root.getBoundingClientRect().left)
    app.destroy()
  })

  it('the ContextMenu key opens it at the center of the canvas when nothing is selected', () => {
    const { app, seen } = setup()
    app.editor.selectNone()
    app.editor.setViewport(800, 600)
    press(app.root, 'ContextMenu')
    expect(seen).toEqual([{ point: { x: 400, y: 300 }, shapeId: null }])
    app.destroy()
  })

  it('keeps a selection that is out of view reachable: the menu point is clamped into the viewport', () => {
    const { app, seen } = setup()
    const e = app.editor
    e.setViewport(800, 600)
    const id = e.createShape({ type: 'geo', x: 5000, y: -4000, props: { w: 100, h: 100 } })
    e.setSelectedIds([id])
    press(app.root, 'F10', { shiftKey: true })
    expect(seen[0]!.point.x).toBeLessThanOrEqual(792)
    expect(seen[0]!.point.y).toBeGreaterThanOrEqual(8)
    app.destroy()
  })

  it('leaves the browser menu alone for a control of the interface, and a plain F10', () => {
    const { app, seen } = setup()
    const button = document.createElement('button')
    button.setAttribute('data-cf-ui', '')
    app.root.appendChild(button)
    expect(press(button, 'F10', { shiftKey: true }).defaultPrevented).toBe(false)
    expect(press(app.root, 'F10').defaultPrevented).toBe(false)
    expect(seen).toHaveLength(0)
    app.destroy()
  })
})
