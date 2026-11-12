// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { fuzzyScore, icon, mountUI, openCommandPalette, openDialog, openPopover, h } from '../../src/ui'
import type { CanvasFlowUI, UIOptions } from '../../src/ui'

const hosts: HTMLElement[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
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

function setup(options: UIOptions = {}, appOptions: Parameters<typeof createCanvasFlow>[1] = {}) {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  hosts.push(el)
  const app: CanvasFlowApp = createCanvasFlow(el, appOptions)
  const ui: CanvasFlowUI = mountUI(app, options)
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  return { app, ui, root, editor: app.editor }
}

const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init })
  target.dispatchEvent(ev)
  return ev
}
const popovers = (root: HTMLElement) => Array.from(root.querySelectorAll('.cfu-popover'))
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const menuItem = (root: ParentNode, text: string) => Array.from(root.querySelectorAll<HTMLElement>('.cfu-menu-item')).find((b) => b.textContent?.includes(text))!

describe('popovers and menus', () => {
  it('Escape closes one layer at a time (submenu first, then the menu)', async () => {
    const { root } = setup()
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    expect(popovers(root)).toHaveLength(1)
    menuItem(root, 'Export image').click()
    await tick()
    expect(popovers(root)).toHaveLength(2)
    press(document.activeElement ?? document.body, 'Escape')
    expect(popovers(root)).toHaveLength(1)
    press(document.activeElement ?? document.body, 'Escape')
    expect(popovers(root)).toHaveLength(0)
  })

  it('choosing an entry of a submenu closes the whole stack', async () => {
    const { root } = setup()
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    menuItem(root, 'Layout direction').click()
    await tick()
    menuItem(root, 'Left to right').click()
    expect(popovers(root)).toHaveLength(0)
  })

  it('the back arrow closes a submenu and leaves the parent open', async () => {
    const { root } = setup()
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    menuItem(root, 'Layout direction').click()
    await tick()
    const sub = popovers(root)[1]!
    press(sub.querySelector('.cfu-menu-item')!, 'ArrowLeft')
    expect(popovers(root)).toHaveLength(1)
  })

  it('a popover closed before its listeners arm never adds them', async () => {
    const { root } = setup()
    const add = vi.spyOn(document, 'addEventListener')
    const anchor = h('button', {})
    root.appendChild(anchor)
    const close = openPopover(root, anchor, h('div', {}, 'x'))
    close()
    await tick()
    const leaked = add.mock.calls.filter(([type]) => type === 'pointerdown' || type === 'keydown')
    add.mockRestore()
    expect(leaked).toHaveLength(0)
  })

  it('destroying the UI closes open popovers and removes their document listeners', async () => {
    const { root, ui } = setup()
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    const remove = vi.spyOn(document, 'removeEventListener')
    ui.destroy()
    const removed = remove.mock.calls.map(([type]) => type)
    remove.mockRestore()
    expect(removed).toContain('pointerdown')
    expect(removed).toContain('keydown')
  })

  it('Tab inside a menu closes it', async () => {
    const { root } = setup()
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    press(root.querySelector('.cfu-menu-item')!, 'Tab')
    expect(popovers(root)).toHaveLength(0)
  })

  it('Escape in an inline rename field cancels the rename, not the menu', async () => {
    const { root, editor } = setup()
    editor.createPage('Second')
    await tick()
    const before = editor.getCurrentPage().name
    root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    const row = root.querySelector<HTMLElement>('.cfu-page-row')!
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = root.querySelector<HTMLInputElement>('.cfu-pages input')!
    expect(input).not.toBeNull()
    input.value = 'Renamed'
    press(input, 'Escape')
    await tick()
    expect(popovers(root)).toHaveLength(1)
    expect(root.querySelector('.cfu-pages input')).toBeNull()
    expect(editor.getPages().some((p) => p.name === 'Renamed')).toBe(false)
    expect(editor.getCurrentPage().name).toBe(before)
  })
})

describe('page menu', () => {
  it('keys on a row\'s options button do not switch pages', async () => {
    const { root, editor } = setup()
    const first = editor.currentPageId
    editor.createPage('Second')
    editor.setCurrentPage(first)
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    const rows = root.querySelectorAll<HTMLElement>('.cfu-page-row')
    const options = rows[1]!.querySelector<HTMLElement>('[aria-label$="options"]')!
    press(options, 'Enter')
    expect(editor.currentPageId).toBe(first)
    expect(popovers(root).length).toBeGreaterThan(0)
  })

  it('cannot add, rename or delete pages in read-only mode', async () => {
    const { root, editor } = setup()
    editor.createPage('Second')
    editor.setReadonly(true)
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    expect(menuItem(root, 'New page').hasAttribute('disabled')).toBe(true)
    const row = root.querySelector<HTMLElement>('.cfu-page-row')!
    expect(row.getAttribute('draggable')).toBeNull()
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(root.querySelector('.cfu-pages input')).toBeNull()
  })

  it('main menu disables Open and Insert image when read-only', async () => {
    const { root, editor } = setup()
    editor.setReadonly(true)
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    expect(menuItem(root, 'Open…').hasAttribute('disabled')).toBe(true)
    expect(menuItem(root, 'Insert image').hasAttribute('disabled')).toBe(true)
  })
})

describe('dialogs and palette', () => {
  it('the dialog panel can hold focus, so Escape and Tab keep working after clicking text', async () => {
    const { root } = setup()
    const close = openDialog(root, 'Hello', h('p', {}, 'text'))
    const panel = root.querySelector<HTMLElement>('.cfu-dialog')!
    expect(panel.getAttribute('tabindex')).toBe('-1')
    close()
  })

  it('lists each command once', async () => {
    const { ui } = setup()
    openCommandPalette(ui.ctx, 'save to file')
    await tick()
    const labels = Array.from(document.querySelectorAll('.cfu-palette-row .cfu-palette-label')).map((x) => x.textContent)
    expect(labels.filter((l) => l === 'Save to file')).toHaveLength(1)
    expect(labels.filter((l) => l === 'Open file')).toHaveLength(0)
  })

  it('gives every palette unique element ids', async () => {
    const a = setup()
    const b = setup()
    openCommandPalette(a.ui.ctx)
    openCommandPalette(b.ui.ctx)
    await tick()
    const ids = Array.from(document.querySelectorAll('[id]')).map((x) => x.id)
    const dupes = ids.filter((x, i) => ids.indexOf(x) !== i)
    expect(dupes).toEqual([])
  })

  it('arrow keys with no results do not break the active row', async () => {
    const { ui } = setup()
    openCommandPalette(ui.ctx, 'zzzzqqqqxxxx')
    await tick()
    const input = document.querySelector<HTMLInputElement>('.cfu-palette-input')!
    expect(document.querySelector('.cfu-palette-empty')).not.toBeNull()
    expect(press(input, 'ArrowDown').defaultPrevented).toBe(false)
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('ignores Enter while an input method is composing', async () => {
    const { ui } = setup()
    openCommandPalette(ui.ctx, 'zoom')
    await tick()
    const input = document.querySelector<HTMLInputElement>('.cfu-palette-input')!
    const ev = press(input, 'Enter', { isComposing: true })
    expect(ev.defaultPrevented).toBe(false)
    expect(document.querySelector('.cfu-palette')).not.toBeNull()
  })

  it('fuzzyScore treats a blank query as neutral', () => {
    expect(fuzzyScore('  ', 'Zoom')).toBe(0)
    expect(fuzzyScore('zm', 'Zoom')).toBeGreaterThan(0)
    expect(fuzzyScore('q', 'Zoom')).toBe(-1)
  })
})

describe('toolbar', () => {
  it('survives an empty moreTools list', async () => {
    const { root } = setup({ moreTools: [] })
    await tick()
    expect(root.querySelector('.cfu-more')).toBeNull()
    expect(root.querySelector('.cfu-more-slot')).toBeNull()
  })

  it('has one tab stop and moves with the arrow keys', async () => {
    const { root, editor } = setup()
    await tick()
    const stops = Array.from(root.querySelectorAll<HTMLElement>('.cfu-tools button')).filter((b) => b.tabIndex === 0)
    expect(stops).toHaveLength(1)
    expect(stops[0]!.dataset.tool).toBe(editor.state.toolId)
    stops[0]!.focus()
    press(stops[0]!, 'ArrowRight')
    expect(document.activeElement).toBe(root.querySelectorAll('.cfu-tools button')[1])
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0)
    expect(stops[0]!.tabIndex).toBe(-1)
    press(document.activeElement!, 'End')
    expect((document.activeElement as HTMLElement).classList.contains('cfu-more')).toBe(true)
  })

  it('keeps the more slot shortcut in step with the active tool', async () => {
    const { root, editor } = setup()
    await tick()
    editor.setTool('star')
    await tick()
    const slot = root.querySelector<HTMLElement>('.cfu-more-slot')!
    expect(slot.getAttribute('aria-label')).toBe('Star')
    expect(slot.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('style panel', () => {
  it('shows a dash for mixed opacity when it is built', async () => {
    const { root, editor } = setup()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0, opacity: 1 })
    const b = editor.createShape({ type: 'geo', x: 200, y: 0, opacity: 0.5 })
    editor.setSelectedIds([a, b])
    await tick()
    expect(root.querySelector('.cfu-style-panel .cfu-range-out')!.textContent).toBe('—')
  })

  it('is not rebuilt under an open color picker', async () => {
    const { root, editor } = setup()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setSelectedIds([a])
    await tick()
    const input = root.querySelector<HTMLInputElement>('.cfu-color-input')!
    input.focus()
    input.value = '#336699'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(root.querySelector('.cfu-color-input')).toBe(input)
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await tick()
    expect(editor.getShape(a)!.props.color).toBe('#336699')
    // One undo step for the whole pick.
    editor.undo()
    expect(editor.getShape(a)!.props.color).not.toBe('#336699')
  })
})

describe('layers panel', () => {
  const open = async (opts: Parameters<typeof setup>[0] = {}) => {
    const env = setup({ ...opts, panels: { layers: true } })
    await tick()
    return env
  }

  it('Enter on the eye button toggles visibility instead of selecting the row', async () => {
    const { root, editor } = await open()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setSelectedIds([])
    await tick()
    const eye = root.querySelector<HTMLElement>('.cfu-layer .cfu-layer-toggle')!
    const ev = press(eye, 'Enter')
    expect(ev.defaultPrevented).toBe(false)
    expect(editor.getSelectedIds()).toEqual([])
    eye.click()
    expect(editor.getShape(id)!.hidden).toBe(true)
  })

  it('Enter in the rename field commits and leaves rename mode', async () => {
    const { root, editor } = await open()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    const row = root.querySelector<HTMLElement>('.cfu-layer')!
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = root.querySelector<HTMLInputElement>('.cfu-layer-input')!
    input.value = 'Hero'
    press(input, 'Enter')
    await tick()
    expect(editor.getShapeName(id)).toBe('Hero')
    expect(root.querySelector('.cfu-layer-input')).toBeNull()
    expect(root.querySelector('.cfu-layer-name')!.textContent).toBe('Hero')
  })

  it('Escape in the rename field cancels, even though blur follows', async () => {
    const { root, editor } = await open()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    const before = editor.getShapeName(id)
    await tick()
    root.querySelector<HTMLElement>('.cfu-layer')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = root.querySelector<HTMLInputElement>('.cfu-layer-input')!
    input.value = 'Nope'
    press(input, 'Escape')
    await tick()
    expect(editor.getShapeName(id)).toBe(before)
  })

  it('stays reachable by keyboard when nothing is selected', async () => {
    const { root, editor } = await open()
    editor.createShape({ type: 'geo', x: 0, y: 0 }, { select: false })
    editor.setSelectedIds([])
    await tick()
    expect(root.querySelectorAll('.cfu-layer[tabindex="0"]')).toHaveLength(1)
  })

  it('does not rebuild the list when a shape only moves', async () => {
    const { root, editor } = await open()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    const row = root.querySelector('.cfu-layer')
    editor.updateShape({ id, x: 400, y: 200 })
    await tick()
    expect(root.querySelector('.cfu-layer')).toBe(row)
  })

  it('shows disabled toggles and no dragging in read-only mode', async () => {
    const { root, editor } = await open()
    editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setReadonly(true)
    await tick()
    const row = root.querySelector<HTMLElement>('.cfu-layer')!
    expect(row.getAttribute('draggable')).toBeNull()
    expect(Array.from(row.querySelectorAll<HTMLButtonElement>('.cfu-layer-toggle')).every((b) => b.disabled)).toBe(true)
  })
})

describe('minimap', () => {
  it('stops following the pointer once the gesture is cancelled', async () => {
    const { root, editor } = setup({ panels: { minimap: true } })
    editor.createShape({ type: 'geo', x: 0, y: 0 })
    await tick()
    const canvas = root.querySelector<HTMLCanvasElement>('.cfu-minimap-canvas')!
    const center = vi.spyOn(editor, 'centerOnPoint')
    const ptr = (type: string) => Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, clientX: 10, clientY: 10 })
    canvas.dispatchEvent(ptr('pointerdown'))
    expect(center).toHaveBeenCalledTimes(1)
    canvas.dispatchEvent(ptr('pointercancel'))
    canvas.dispatchEvent(ptr('pointermove'))
    expect(center).toHaveBeenCalledTimes(1)
  })
})

describe('lifecycle', () => {
  it('injects the stylesheet once for several editors', () => {
    setup()
    setup()
    expect(document.querySelectorAll('#canvasflow-ui-css')).toHaveLength(1)
  })

  it('removes its window listener and ignores refreshes after destroy', async () => {
    const { ui, app } = setup()
    const remove = vi.spyOn(window, 'removeEventListener')
    ui.destroy()
    expect(remove.mock.calls.some(([t]) => t === 'keydown')).toBe(true)
    remove.mockRestore()
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame')
    ui.ctx.refresh()
    expect(raf).not.toHaveBeenCalled()
    raf.mockRestore()
    expect(app.root.querySelector('.cfu-root')).toBeNull()
  })

  it('ignores junk in the saved panel preferences', () => {
    localStorage.setItem('canvasflow:panels', JSON.stringify({ layers: 'yes', minimap: 1 }))
    const { ui } = setup()
    expect(ui.ctx.panels.layers).toBe(false)
    expect(ui.ctx.panels.minimap).toBe(false)
  })

  it('hides the layers toggle when there is no layers panel', async () => {
    const { root } = setup({ layers: false })
    await tick()
    expect(byLabel(root, 'Layers').hidden).toBe(true)
  })
})

describe('shadow roots', () => {
  const inShadow = () => {
    const outer = document.createElement('div')
    document.body.appendChild(outer)
    hosts.push(outer)
    const shadow = outer.attachShadow({ mode: 'open' })
    const el = document.createElement('div')
    el.style.cssText = 'width:800px;height:600px'
    shadow.appendChild(el)
    const app = createCanvasFlow(el)
    return { shadow, app, el }
  }

  it('injects the UI stylesheet into the shadow root, once per root', () => {
    const a = inShadow()
    const ui = mountUI(a.app)
    expect(a.shadow.querySelectorAll('#canvasflow-ui-css')).toHaveLength(1)
    const b = mountUI(createCanvasFlow(a.el.appendChild(document.createElement('div'))))
    expect(a.shadow.querySelectorAll('#canvasflow-ui-css')).toHaveLength(1)
    // A second shadow root gets its own copy.
    const c = inShadow()
    const ui2 = mountUI(c.app)
    expect(c.shadow.querySelectorAll('#canvasflow-ui-css')).toHaveLength(1)
    for (const u of [ui, b, ui2]) u.destroy()
    a.app.destroy()
    c.app.destroy()
  })

  it('menus keep working: a click inside the popover is not an outside click', async () => {
    const { app, shadow } = inShadow()
    const ui = mountUI(app)
    await tick()
    const root = shadow.querySelector<HTMLElement>('.cfu-root')!
    byLabel(root, 'Menu').click()
    await tick()
    const item = root.querySelector<HTMLElement>('.cfu-menu-item')!
    const down = new Event('pointerdown', { bubbles: true, composed: true })
    item.dispatchEvent(down)
    await tick()
    expect(root.querySelectorAll('.cfu-popover')).toHaveLength(1)
    ui.destroy()
    app.destroy()
  })
})

describe('icons', () => {
  it('does not resolve inherited names from untrusted shape data', () => {
    expect(icon('constructor')).toBe(icon('does-not-exist'))
    expect(icon('__proto__')).toBe(icon('does-not-exist'))
  })
})
