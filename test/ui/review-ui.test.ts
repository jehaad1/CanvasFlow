// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'
import type { UIOptions } from '../../src/ui'

const hosts: HTMLElement[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  cleanups.splice(0).forEach((c) => c())
  hosts.splice(0).forEach((x) => x.remove())
  localStorage.clear()
})

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const tick = async () => {
  await new Promise((r) => setTimeout(r, 5))
  await frame()
  await frame()
}

function setup(options: UIOptions = {}) {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  hosts.push(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app, options)
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  return { app, ui, root, editor: app.editor }
}

describe('focus survives a panel that hides', () => {
  it('the style panel hiding under a focused Delete button hands focus to the canvas', async () => {
    const { app, root, editor } = setup()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 80, h: 80 } })
    editor.setSelectedIds([id])
    await tick()
    const del = root.querySelector<HTMLElement>('.cfu-style-panel [data-act="delete"]')!
    del.focus()
    expect(document.activeElement).toBe(del)
    // With the keyboard the button keeps focus (it is :focus-visible): the shape goes, the panel goes with it.
    del.click()
    await tick()
    expect(root.querySelector<HTMLElement>('.cfu-style-panel')!.hidden).toBe(true)
    expect(document.activeElement).toBe(app.root)
  })

  it('Alt+L closing the layers panel from inside its list hands focus to the canvas', async () => {
    const { app, root, editor, ui } = setup({ panels: { layers: true } })
    editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 80, h: 80 } })
    await tick()
    root.querySelector<HTMLElement>('.cfu-layer')!.focus()
    ui.ctx.setPanel('layers', false)
    await tick()
    expect(root.querySelector<HTMLElement>('.cfu-layers')!.hidden).toBe(true)
    expect(document.activeElement).toBe(app.root)
  })

  it('focus mode hiding the panels does not strand the keyboard in them', async () => {
    const { app, root, editor } = setup({ panels: { layers: true } })
    editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 80, h: 80 } })
    await tick()
    const row = root.querySelector<HTMLElement>('.cfu-layer')!
    row.focus()
    editor.updateState({ isFocusMode: true })
    await tick()
    expect(document.activeElement).toBe(app.root)
  })
})

describe('layers panel with a big board', () => {
  const big = async (n: number) => {
    const env = setup({ panels: { layers: true } })
    const ids = env.editor.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 50) * 60, y: Math.floor(i / 50) * 50, props: { w: 48, h: 36 } })))
    env.editor.selectNone()
    await tick()
    return { ...env, ids }
  }
  const rowsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.cfu-layer'))

  it('builds only the rows around the visible part of the list', async () => {
    const { root } = await big(3000)
    const rows = rowsOf(root)
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.length).toBeLessThan(150)
    // The spacers stand in for the rest: the list is as tall as 3000 rows.
    const [top, bottom] = Array.from(root.querySelectorAll<HTMLElement>('.cfu-layers-spacer'))
    expect(parseFloat(top!.style.height) + parseFloat(bottom!.style.height) + rows.length * 30).toBe(3000 * 30)
    // Rows tell assistive technology where they are in the whole list.
    expect(rows[0]!.getAttribute('aria-setsize')).toBe('3000')
    expect(rows[0]!.getAttribute('aria-posinset')).toBe('1')
  })

  it('selecting a shape far down builds its row and scrolls to it', async () => {
    const { root, editor, ids } = await big(3000)
    const list = root.querySelector<HTMLElement>('.cfu-layers-list')!
    editor.setSelectedIds([ids[10]!])
    await tick()
    // Top-first: shape 10 from the bottom is near the end of the list.
    expect(list.scrollTop).toBeGreaterThan(0)
    const row = root.querySelector<HTMLElement>(`.cfu-layer[data-id="${ids[10]}"]`)
    expect(row).toBeTruthy()
    expect(row!.classList.contains('cfu-selected')).toBe(true)
    expect(rowsOf(root).length).toBeLessThan(150)
  })

  it('a selection change does not rebuild thousands of rows', async () => {
    const { root, editor, ids } = await big(3000)
    const spy = vi.spyOn(document, 'createElement')
    editor.setSelectedIds([ids[2999]!])
    await tick()
    // A row is a handful of elements; thousands of rows would be tens of thousands of elements.
    expect(spy.mock.calls.length).toBeLessThan(2000)
    expect(root.querySelector('.cfu-layer.cfu-selected')).toBeTruthy()
  })

  it('a list that grows taller builds the rows it now shows, without a scroll', async () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    try {
      const { root } = await big(3000)
      const before = rowsOf(root).length
      const list = root.querySelector<HTMLElement>('.cfu-layers-list')!
      Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 6000 })
      callbacks.forEach((cb) => cb())
      expect(rowsOf(root).length).toBeGreaterThan(before + 100)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('End jumps to the last shape and Home back to the first', async () => {
    const { root, ids } = await big(3000)
    const first = rowsOf(root)[0]!
    first.focus()
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    expect((document.activeElement as HTMLElement).dataset.id).toBe(ids[0])
    ;(document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    expect((document.activeElement as HTMLElement).dataset.id).toBe(ids[2999])
  })
})

describe('stylesheet', () => {
  it('keyboard shortcut hints read left to right in a right-to-left layout (⌘⇧D, not D⇧⌘)', async () => {
    const { UI_CSS } = await import('../../src/ui/css')
    const rule = /\.cfu-kbd\{([^}]*)\}/.exec(UI_CSS)![1]!
    expect(rule).toContain('direction:ltr')
    expect(rule).toContain('unicode-bidi:isolate')
  })

  it('the pressed color of a control is the readable accent, and the accent text color is darker than the accent in the light theme', async () => {
    const { UI_CSS } = await import('../../src/ui/css')
    const { CANVAS_CSS } = await import('../../src/dom/styles')
    expect(UI_CSS).toMatch(/--cfu-pressed-fg:var\(--cf-accent-text/)
    expect(UI_CSS).toMatch(/mark\{[^}]*color:var\(--cf-accent-text/)
    expect(CANVAS_CSS).toMatch(/\.cf-root:not\(\[data-theme="dark"\]\)\{--cf-accent-text:color-mix\(in srgb,var\(--cf-accent\) \d+%,#000\)\}/)
  })

  it('selected, pressed and active rows keep an indicator in forced-colors (high contrast) mode', async () => {
    const { UI_CSS } = await import('../../src/ui/css')
    const block = UI_CSS.slice(UI_CSS.indexOf('@media (forced-colors:active)'))
    expect(block).toMatch(/\[aria-pressed="true"\][^{]*\{[^}]*background:Highlight/)
    expect(block).toContain('.cfu-layer.cfu-selected')
    expect(block).toMatch(/\.cfu-swatch[^{]*\{forced-color-adjust:none\}/)
  })

  it('the canvas focus ring is the opaque accent, not its 12% tint', async () => {
    const { CANVAS_CSS } = await import('../../src/dom/styles')
    expect(CANVAS_CSS).toMatch(/\.cf-root:focus-visible\{box-shadow:inset 0 0 0 2px var\(--cf-accent\)\}/)
  })
})

describe('layer buttons say which layer they belong to', () => {
  it('the eye, lock and twisty buttons name their shape', async () => {
    const { root, editor } = setup({ panels: { layers: true } })
    const id = editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 200 } })
    editor.renameShape(id, 'Header')
    editor.selectNone()
    await tick()
    const names = Array.from(root.querySelectorAll('.cfu-layer button')).map((b) => b.getAttribute('aria-label'))
    expect(names).toEqual(['Collapse Header', 'Hide Header', 'Lock Header'])
  })
})

describe('layers panel keyboard', () => {
  it('Shift+Enter on a layer adds it to the selection, plain Enter replaces it', async () => {
    const { root, editor } = setup({ panels: { layers: true } })
    const ids = [0, 1, 2].map((i) => editor.createShape({ type: 'geo', x: i * 200, y: 0 }))
    editor.setSelectedIds([ids[0]!])
    await tick()
    // Top-first: ids[2] is the first row.
    const row = (id: string) => root.querySelector<HTMLElement>(`.cfu-layer[data-id="${id}"]`)!
    const press = (el: HTMLElement, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
    press(row(ids[2]!), { shiftKey: true })
    await tick()
    expect(editor.getSelectedIds().sort()).toEqual([ids[0]!, ids[2]!].sort())
    press(row(ids[1]!), {})
    await tick()
    expect(editor.getSelectedIds()).toEqual([ids[1]])
  })
})

describe('layer badge', () => {
  it('the G of a grouped layer is announced as "In a group", not as a letter', async () => {
    const { root, editor } = setup({ panels: { layers: true } })
    const ids = [0, 1].map((i) => editor.createShape({ type: 'geo', x: i * 200, y: 0 }))
    editor.setSelectedIds(ids)
    editor.groupShapes()
    await tick()
    const badge = root.querySelector('.cfu-layer-badge')!
    expect(badge.getAttribute('role')).toBe('img')
    expect(badge.getAttribute('aria-label')).toBe('In a group')
  })
})

describe('buttons that open a popup say so from the start', () => {
  it('the menu, pages and zoom buttons start collapsed and follow the popup', async () => {
    const { root } = setup()
    await tick()
    const menu = root.querySelector<HTMLElement>('.cfu-menu-btn')!
    const pages = root.querySelector<HTMLElement>('.cfu-page-btn')!
    const zoom = root.querySelector<HTMLElement>('.cfu-zoom-pct')!
    for (const b of [menu, pages, zoom]) expect(b.getAttribute('aria-expanded')).toBe('false')
    menu.click()
    expect(menu.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('a dialog opened in the middle of a canvas gesture', () => {
  it('ends the gesture as it is instead of letting it run on behind the dialog', async () => {
    const { editor } = setup()
    const ptr = (name: 'pointer_down' | 'pointer_move', x: number, y: number) =>
      editor.dispatch({ type: 'pointer', name, point: { x, y, z: 0.5 }, pointerId: 1, button: 0, pointerType: 'mouse', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
    editor.createShape({ type: 'geo', x: 100, y: 100, props: { w: 50, h: 50 } })
    ptr('pointer_down', 400, 400)
    ptr('pointer_move', 300, 300)
    ptr('pointer_move', 50, 50)
    expect(editor.state.toolPath).toBe('select.brushing')
    // ⌘K with the button still held.
    editor.actions.run('open-palette', 'kbd')
    await tick()
    expect(document.querySelector('.cfu-backdrop')).not.toBeNull()
    expect(editor.inputs.isPointing).toBe(false)
    expect(editor.state.toolPath).toBe('select.idle')
  })
})
