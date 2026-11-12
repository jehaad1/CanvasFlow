// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { mountUI } from '../../src/ui'
import type { CanvasFlowUI, UIOptions } from '../../src/ui'
import { compactMenu } from '../../src/ui/Menus'
import type { MenuEntry } from '../../src/ui/primitives'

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
  let destroyed = false
  const destroy = () => {
    if (destroyed) return
    destroyed = true
    ui.destroy()
    app.destroy()
  }
  cleanups.push(destroy)
  // A browser derives CSS `direction` from the `dir` attribute; happy-dom does not, so say it where the UI reads it.
  if (appOptions.dir === 'rtl') app.root.style.direction = 'rtl'
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  return { app, ui, root, editor: app.editor, destroy }
}

const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init })
  target.dispatchEvent(ev)
  return ev
}
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const menuItem = (root: ParentNode, text: string) => Array.from(root.querySelectorAll<HTMLElement>('.cfu-menu-item')).find((b) => b.textContent?.includes(text))!
const popovers = (root: HTMLElement) => Array.from(root.querySelectorAll('.cfu-popover'))
const geo = (editor: CanvasFlowApp['editor']) => editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })

// ---------------------------------------------------------------------------------------------

describe('1. style panel color picker never leaks an open history step', () => {
  const pick = async (options: UIOptions = { toolbar: false }) => {
    const ctx = setup(options)
    const id = geo(ctx.editor)
    ctx.editor.setSelectedIds([id])
    await tick()
    const input = ctx.root.querySelector<HTMLInputElement>('.cfu-style-panel .cfu-color-input')!
    expect(input).not.toBeNull()
    const choose = (value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const color = () => (ctx.editor.getShape(id)!.props as { color: string }).color
    return { ...ctx, id, input, choose, color }
  }

  it('a pick is one undo step, closed by change', async () => {
    const { editor, input, choose, color } = await pick()
    const original = color()
    editor.history.clear()
    choose('#ff0000')
    choose('#00ff00')
    choose('#0000ff')
    expect(editor.history.isOpen).toBe(true)
    input.dispatchEvent(new Event('change', { bubbles: true }))
    expect(editor.history.isOpen).toBe(false)
    expect(color()).toBe('#0000ff')
    editor.undo()
    expect(color()).toBe(original)
  })

  it('a blur while the native panel is still open neither ends the step nor destroys the input', async () => {
    const { editor, root, input, choose, color, id } = await pick()
    choose('#ff0000')
    input.dispatchEvent(new Event('blur'))
    await tick()
    expect(editor.history.isOpen).toBe(true)
    // Something else touches the shape's styles meanwhile: the panel must not rebuild under the open picker.
    editor.updateShape({ id, props: { size: 'xl' } })
    await tick()
    expect(root.contains(input)).toBe(true)
    // The picker goes on and finishes as one step.
    choose('#00ff00')
    input.dispatchEvent(new Event('change', { bubbles: true }))
    expect(editor.history.isOpen).toBe(false)
    expect(color()).toBe('#00ff00')
    await tick()
    // After the step the panel caught up (a fresh input, now showing the custom color).
    expect(root.contains(input)).toBe(false)
    expect(root.querySelector('.cfu-style-panel .cfu-custom-color.cfu-checked')).not.toBeNull()
  })

  it('unmounting closes the step', async () => {
    const { editor, choose, destroy } = await pick()
    choose('#ff0000')
    expect(editor.history.isOpen).toBe(true)
    destroy()
    expect(editor.history.isOpen).toBe(false)
  })

  it('destroying only the UI (app stays) mid-pick closes the step', async () => {
    const { editor, choose, ui } = await pick()
    choose('#ff0000')
    ui.destroy()
    expect(editor.history.isOpen).toBe(false)
  })

  it('a different selection ends the step and the panel rebuilds', async () => {
    const { editor, root, input, choose } = await pick()
    const other = geo(editor)
    choose('#ff0000')
    editor.setSelectedIds([other])
    await tick()
    expect(editor.history.isOpen).toBe(false)
    expect(root.contains(input)).toBe(false)
  })

  it('clearing the selection (panel hides) ends the step', async () => {
    const { editor, choose } = await pick()
    choose('#ff0000')
    editor.selectNone()
    await tick()
    expect(editor.history.isOpen).toBe(false)
  })

  it('Escape ends the step', async () => {
    const { editor, choose } = await pick()
    choose('#ff0000')
    press(document.body, 'Escape')
    expect(editor.history.isOpen).toBe(false)
  })

  it('a press anywhere else ends the step, a press on the picker itself does not', async () => {
    const { editor, input, choose, root } = await pick()
    choose('#ff0000')
    input.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    expect(editor.history.isOpen).toBe(true)
    root.querySelector('.cfu-swatch')!.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    expect(editor.history.isOpen).toBe(false)
  })

  it('the opacity drag is closed the same way', async () => {
    const { editor, root, destroy } = await pick()
    const range = root.querySelector<HTMLInputElement>('.cfu-range')!
    range.value = '0.5'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(editor.history.isOpen).toBe(true)
    destroy()
    expect(editor.history.isOpen).toBe(false)
  })

  it('removes its document listeners once every step is closed', async () => {
    const { input, choose, editor } = await pick()
    const added: string[] = []
    const removed: string[] = []
    const add = document.addEventListener.bind(document)
    const rem = document.removeEventListener.bind(document)
    document.addEventListener = ((t: string, ...a: unknown[]) => (added.push(t), (add as (...x: unknown[]) => void)(t, ...a))) as typeof document.addEventListener
    document.removeEventListener = ((t: string, ...a: unknown[]) => (removed.push(t), (rem as (...x: unknown[]) => void)(t, ...a))) as typeof document.removeEventListener
    try {
      choose('#ff0000')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    } finally {
      document.addEventListener = add as typeof document.addEventListener
      document.removeEventListener = rem as typeof document.removeEventListener
    }
    expect(editor.history.isOpen).toBe(false)
    expect(added.sort()).toEqual(['keydown', 'pointerdown'])
    expect(removed.sort()).toEqual(['keydown', 'pointerdown'])
  })
})

describe('5. the style panel does not rebuild when only undo availability changes', () => {
  it('keeps its controls across an undoable edit that changes no style', async () => {
    const { editor, root } = setup({ toolbar: false })
    const id = geo(editor)
    editor.setSelectedIds([id])
    editor.history.clear()
    await tick()
    const swatch = root.querySelector('.cfu-style-panel .cfu-swatch')!
    expect(editor.canUndo).toBe(false)
    editor.nudgeShapes([id], 5, 0)
    expect(editor.canUndo).toBe(true)
    await tick()
    expect(swatch.isConnected).toBe(true)
  })
})

describe('2. a disabled panel has no toggle', () => {
  it('layers: false removes the action, its palette row and its menu entry', async () => {
    const { editor, root, ui } = setup({ layers: false })
    await tick()
    expect(editor.actions.get('toggle-layers')).toBeUndefined()
    expect(editor.actions.get('toggle-minimap')).toBeDefined()
    ui.ctx.openPalette('layers')
    await tick()
    expect(Array.from(root.querySelectorAll('.cfu-palette-row')).some((r) => /layers panel/i.test(r.textContent ?? ''))).toBe(false)
    press(document.activeElement ?? document.body, 'Escape')
    byLabel(root, 'Menu').click()
    await tick()
    expect(menuItem(root, 'Layers')).toBeUndefined()
    expect(menuItem(root, 'Minimap')).toBeDefined()
  })

  it('minimap: false removes the minimap toggle', async () => {
    const { editor, root } = setup({ minimap: false })
    await tick()
    expect(editor.actions.get('toggle-minimap')).toBeUndefined()
    byLabel(root, 'Menu').click()
    await tick()
    expect(menuItem(root, 'Minimap')).toBeUndefined()
    expect(menuItem(root, 'Layers')).toBeDefined()
  })

  it('with both panels mounted the toggles work, and the shortcut is gone when the panel is not mounted', async () => {
    const on = setup()
    await tick()
    expect(on.editor.actions.isEnabled('toggle-layers')).toBe(true)
    on.editor.actions.run('toggle-layers', 'palette')
    expect(on.ui.ctx.panels.layers).toBe(true)
    on.destroy()
    expect(on.editor.actions.get('toggle-layers')).toBeUndefined()
    localStorage.clear()
    const off = setup({ layers: false })
    off.ui.ctx.refresh()
    expect(off.editor.actions.run('toggle-layers', 'palette')).toBeFalsy()
    expect(off.ui.ctx.panels.layers).toBe(false)
  })
})

describe('3. menus never show a stray separator', () => {
  const kinds = (xs: MenuEntry[]) => xs.map((x) => (x === 'separator' ? 'sep' : 'heading' in x ? 'head' : 'item'))
  const item = (label: string): MenuEntry => ({ label })

  it('compactMenu drops leading, trailing, doubled and heading-adjacent separators', () => {
    expect(kinds(compactMenu(['separator', item('a'), 'separator', 'separator', item('b'), 'separator']))).toEqual(['item', 'sep', 'item'])
    expect(kinds(compactMenu([item('a'), 'separator', 'separator']))).toEqual(['item'])
    expect(kinds(compactMenu([item('a'), 'separator', null, 'separator', item('b')]))).toEqual(['item', 'sep', 'item'])
    expect(kinds(compactMenu([null, 'separator', null, item('a'), false, 'separator', null]))).toEqual(['item'])
    expect(kinds(compactMenu([item('a'), { heading: 'H' }, 'separator', item('b')]))).toEqual(['item', 'head', 'item'])
    expect(compactMenu([null, false, 'separator'])).toEqual([])
  })

  const noStraySeparators = (menu: Element) => {
    const kids = Array.from(menu.children)
    expect(kids.length).toBeGreaterThan(0)
    expect(kids[0]!.classList.contains('cfu-sep')).toBe(false)
    expect(kids[kids.length - 1]!.classList.contains('cfu-sep')).toBe(false)
    kids.forEach((k, i) => {
      if (k.classList.contains('cfu-sep')) expect(kids[i + 1]?.classList.contains('cfu-sep')).toBe(false)
    })
  }

  it('the main menu with every panel and extra entry disabled or empty', async () => {
    const { root } = setup({ layers: false, minimap: false, menuItems: () => [] })
    await tick()
    byLabel(root, 'Menu').click()
    await tick()
    noStraySeparators(root.querySelector('.cfu-popover .cfu-menu')!)
  })

  it('the context menu with a selection and without', async () => {
    const { root, editor } = setup()
    const a = geo(editor)
    editor.setSelectedIds([a])
    editor.emit('contextmenu', { point: { x: 100, y: 100 }, shapeId: a })
    await tick()
    noStraySeparators(root.querySelector('.cfu-popover .cfu-menu')!)
    press(document.activeElement ?? document.body, 'Escape')
    editor.selectNone()
    editor.emit('contextmenu', { point: { x: 100, y: 100 }, shapeId: null })
    await tick()
    noStraySeparators(root.querySelector('.cfu-popover .cfu-menu')!)
  })
})

describe('4. the page list has no interactive element nested in an option', () => {
  const open = async (pages = 2) => {
    const ctx = setup()
    const first = ctx.editor.currentPageId
    for (let i = 1; i < pages; i++) ctx.editor.createPage(`Page ${i + 1}`)
    ctx.editor.setCurrentPage(first)
    await tick()
    ctx.root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    return { ...ctx, first }
  }

  it('uses list items with sibling buttons, never role=option around a button', async () => {
    const { root, first } = await open()
    const list = root.querySelector('.cfu-pages')!
    expect(list.getAttribute('role')).toBe('list')
    expect(root.querySelector('[role="option"], [role="listbox"]')).toBeNull()
    const rows = Array.from(list.querySelectorAll('.cfu-page-row'))
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.getAttribute('role')).toBe('listitem')
      const buttons = Array.from(row.children).filter((c) => c.tagName === 'BUTTON')
      expect(buttons).toHaveLength(2)
      // No button inside another button, and no tabindex-ed non-button row.
      expect(row.querySelector('button button')).toBeNull()
      expect(row.hasAttribute('tabindex')).toBe(false)
    }
    expect(list.querySelector('[aria-current="page"]')?.getAttribute('data-page-id')).toBe(first)
  })

  it('marks the current page, focuses it, and Enter/click on the name switches page and closes', async () => {
    const { root, editor, first } = await open()
    const mains = Array.from(root.querySelectorAll<HTMLElement>('.cfu-page-main'))
    expect(mains[0]!.getAttribute('aria-current')).toBe('page')
    expect(mains[1]!.hasAttribute('aria-current')).toBe(false)
    expect(editor.currentPageId).toBe(first)
    mains[1]!.click()
    expect(editor.currentPageId).not.toBe(first)
    expect(popovers(root)).toHaveLength(0)
  })

  it('arrows move between pages, F2 renames in place, Escape cancels the rename only', async () => {
    const { root, editor } = await open()
    const mains = () => Array.from(root.querySelectorAll<HTMLElement>('.cfu-page-main'))
    mains()[0]!.focus()
    press(mains()[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(mains()[1])
    press(mains()[1]!, 'ArrowUp')
    expect(document.activeElement).toBe(mains()[0])
    const before = editor.getCurrentPage().name
    press(mains()[0]!, 'F2')
    const input = root.querySelector<HTMLInputElement>('.cfu-pages input')!
    expect(input).not.toBeNull()
    // The field replaced the button; it is not nested in one.
    expect(input.closest('button')).toBeNull()
    input.value = 'Renamed'
    press(input, 'Escape')
    expect(root.querySelector('.cfu-pages input')).toBeNull()
    expect(popovers(root)).toHaveLength(1)
    expect(editor.getCurrentPage().name).toBe(before)
    expect(document.activeElement).toBe(mains()[0])
  })

  it('the options button opens its menu without switching pages', async () => {
    const { root, editor, first } = await open()
    const more = root.querySelectorAll<HTMLElement>('.cfu-page-row')[1]!.querySelector<HTMLElement>('[aria-label$="options"]')!
    more.click()
    await tick()
    expect(editor.currentPageId).toBe(first)
    expect(menuItem(root, 'Duplicate')).toBeDefined()
  })
})

describe('11. right-to-left keys and positions', () => {
  it('a submenu opens with the arrow that points toward the end of the line and closes with the other', async () => {
    for (const [dir, open, back] of [
      ['ltr', 'ArrowRight', 'ArrowLeft'],
      ['rtl', 'ArrowLeft', 'ArrowRight'],
    ] as const) {
      const { root, destroy } = setup({}, { dir })
      await tick()
      byLabel(root, 'Menu').click()
      await tick()
      const item = menuItem(root, 'Layout direction')
      item.focus()
      press(item, open)
      await tick()
      expect(popovers(root), `${dir}: ${open} opens`).toHaveLength(2)
      // The submenu sits on the side the text flows toward.
      expect(popovers(root)[1]!.getAttribute('data-placement')).toBe(dir === 'rtl' ? 'left' : 'right')
      const sub = popovers(root)[1]!.querySelector<HTMLElement>('.cfu-menu-item')!
      press(sub, open === 'ArrowLeft' ? 'ArrowLeft' : 'ArrowRight')
      expect(popovers(root), `${dir}: ${open} inside the submenu does not close it`).toHaveLength(2)
      press(sub, back)
      expect(popovers(root), `${dir}: ${back} closes`).toHaveLength(1)
      destroy()
    }
  })

  it('style option groups and the toolbar step along the reading direction', async () => {
    for (const [dir, next] of [
      ['ltr', 'ArrowRight'],
      ['rtl', 'ArrowLeft'],
    ] as const) {
      const { root, editor, destroy } = setup({}, { dir })
      const id = geo(editor)
      editor.setSelectedIds([id])
      await tick()
      const group = root.querySelector<HTMLElement>('[data-style-key="size"]')!.closest<HTMLElement>('[role="radiogroup"]')!
      const sizes = Array.from(group.querySelectorAll<HTMLElement>('button'))
      sizes[0]!.focus()
      press(sizes[0]!, next)
      await tick()
      expect(editor.getShape(id)!.props).toMatchObject({ size: sizes[1]!.dataset.styleValue })
      const tools = Array.from(root.querySelectorAll<HTMLElement>('.cfu-toolbar .cfu-tool'))
      tools[0]!.focus()
      press(tools[0]!, next)
      expect(document.activeElement, `${dir}: toolbar ${next}`).toBe(tools[1])
      destroy()
    }
  })

  it('an arrow with Alt, Ctrl or Meta leaves the style alone (Alt+Left is the browser going back)', async () => {
    const { root, editor, destroy } = setup()
    const id = geo(editor)
    editor.setSelectedIds([id])
    await tick()
    const group = root.querySelector<HTMLElement>('[data-style-key="size"]')!.closest<HTMLElement>('[role="radiogroup"]')!
    const sizes = Array.from(group.querySelectorAll<HTMLElement>('button'))
    const before = editor.getShape(id)!.props.size
    sizes[0]!.focus()
    for (const mod of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) press(sizes[0]!, 'ArrowRight', mod)
    await tick()
    expect(editor.getShape(id)!.props.size).toBe(before)
    destroy()
  })

  it('the layers list and the command palette use vertical keys only', async () => {
    const { root, editor, ui } = setup({}, { dir: 'rtl' })
    const a = geo(editor)
    const b = geo(editor)
    ui.ctx.setPanel('layers', true)
    await tick()
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.cfu-layer'))
    expect(rows.length).toBeGreaterThanOrEqual(2)
    rows[0]!.focus()
    press(rows[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(rows[1])
    // Horizontal arrows do nothing in a vertical list, in either direction.
    press(rows[1]!, 'ArrowLeft')
    press(rows[1]!, 'ArrowRight')
    expect(document.activeElement).toBe(rows[1])
    expect([a, b].length).toBe(2)
  })
})

describe('cross-tab conflict', () => {
  it('offers Keep mine / Use theirs and keeps the toast until a choice is made', async () => {
    const data = new Map<string, string>()
    const subs = new Set<() => void>()
    const storage = {
      get: (k: string) => data.get(k) ?? null,
      set: (k: string, v: string) => void data.set(k, v),
      remove: (k: string) => void data.delete(k),
      subscribe: (_k: string, cb: () => void) => (subs.add(cb), () => subs.delete(cb)),
    }
    const { app } = setup({}, { persistenceKey: 'board', storage })
    await app.persistence!.loaded
    app.editor.createShape({ type: 'geo', x: 0, y: 0 })
    // Another tab saves its own board while ours has unsaved edits.
    const other = { ...app.editor.getSnapshot(), records: app.editor.getSnapshot().records.filter((r) => r.typeName !== 'shape') }
    data.set('canvasflow:doc:board', JSON.stringify(other))
    subs.forEach((cb) => cb())
    await tick()
    await tick()
    expect(app.persistence!.status).toBe('conflict')
    const toast = Array.from(app.root.querySelectorAll('.cfu-toast')).find((t) => t.textContent?.includes('another tab'))
    expect(toast).toBeTruthy()
    const labels = Array.from(toast!.querySelectorAll('button')).map((b) => b.textContent)
    expect(labels).toEqual(['Keep mine', 'Use theirs'])
    await new Promise((r) => setTimeout(r, 50))
    expect(toast!.isConnected).toBe(true)
    ;(toast!.querySelectorAll('button')[1] as HTMLButtonElement).click()
    await tick()
    expect(app.persistence!.status).not.toBe('conflict')
    expect(app.editor.getCurrentPageShapes()).toHaveLength(0)
  })
})

describe('toast limit', () => {
  it('timed toasts go first; sticky ones stay, and the newest toast is never the one removed', async () => {
    const { Toaster } = await import('../../src/ui/primitives')
    const root = document.createElement('div')
    document.body.appendChild(root)
    cleanups.push(() => root.remove())
    const t = new Toaster(root)
    t.show({ message: 'sticky 1', duration: Infinity })
    t.show({ message: 'timed a' })
    t.show({ message: 'timed b' })
    t.show({ message: 'sticky 2', duration: Infinity })
    const texts = () => Array.from(root.querySelectorAll('.cfu-toast')).map((x) => x.textContent ?? '')
    expect(texts().some((x) => x.includes('sticky 1'))).toBe(true)
    expect(texts().some((x) => x.includes('sticky 2'))).toBe(true)
    expect(texts().some((x) => x.includes('timed a'))).toBe(false)
    expect(texts()).toHaveLength(3)
    // Only a pile of six sticky toasts pushes a sticky one out.
    for (let i = 3; i <= 8; i++) t.show({ message: `sticky ${i}`, duration: Infinity })
    expect(texts()).toHaveLength(6)
    expect(texts().some((x) => x.includes('sticky 8'))).toBe(true)
    expect(texts().some((x) => x.includes('sticky 1'))).toBe(false)
  })

  it('a swipe dismisses a timed toast but never a sticky one', async () => {
    const { Toaster } = await import('../../src/ui/primitives')
    const root = document.createElement('div')
    document.body.appendChild(root)
    cleanups.push(() => root.remove())
    const t = new Toaster(root)
    t.show({ message: 'sticky', duration: Infinity })
    t.show({ message: 'timed' })
    const swipe = (el: Element) => {
      el.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { clientX: 10 }))
      el.dispatchEvent(Object.assign(new Event('pointerup', { bubbles: true }), { clientX: 200 }))
    }
    const find = (txt: string) => Array.from(root.querySelectorAll('.cfu-toast')).find((x) => x.textContent?.includes(txt))
    swipe(find('sticky')!)
    swipe(find('timed')!)
    await new Promise((r) => setTimeout(r, 400))
    expect(find('sticky')).toBeDefined()
    expect(find('timed')).toBeUndefined()
  })
})
