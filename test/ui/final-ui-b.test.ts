// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { insertDataTransfer } from '../../src/dom'
import { mountUI } from '../../src/ui'
import type { CanvasFlowUI, UIOptions } from '../../src/ui'
import { UI_CSS } from '../../src/ui/css'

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
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const menuItem = (root: ParentNode, text: string) => Array.from(root.querySelectorAll<HTMLElement>('.cfu-menu-item')).find((b) => b.textContent?.includes(text))!
const mains = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('.cfu-page-main'))
const names = (root: ParentNode) => mains(root).map((b) => b.textContent)

async function openPages(env: ReturnType<typeof setup>) {
  env.root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
  await tick()
}

describe('undo and redo keep keyboard focus', () => {
  it('uses aria-disabled instead of disabled so focus survives the last undo', async () => {
    const { root, editor } = setup()
    editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 50, h: 50 } })
    await tick()
    const undo = byLabel(root, 'Undo') as HTMLButtonElement
    const redo = byLabel(root, 'Redo') as HTMLButtonElement
    expect(undo.getAttribute('aria-disabled')).toBe('false')
    undo.focus()
    undo.click()
    await tick()
    expect(editor.canUndo).toBe(false)
    expect(undo.getAttribute('aria-disabled')).toBe('true')
    expect(undo.disabled).toBe(false)
    expect(document.activeElement === undo || undo.getRootNode() instanceof ShadowRoot).toBe(true)
    expect((undo.getRootNode() as Document | ShadowRoot).activeElement).toBe(undo)
    // A press on the disabled-looking button does nothing.
    const before = editor.getCurrentPageShapes().length
    undo.click()
    await tick()
    expect(editor.getCurrentPageShapes().length).toBe(before)
    expect(redo.getAttribute('aria-disabled')).toBe('false')
    expect(redo.disabled).toBe(false)
  })

  it('a disabled-looking redo does not run', async () => {
    const { root, editor } = setup()
    await tick()
    const redo = byLabel(root, 'Redo')
    const spy = vi.spyOn(editor, 'redo')
    redo.click()
    expect(spy).not.toHaveBeenCalled()
    expect(redo.getAttribute('aria-disabled')).toBe('true')
  })

  it('keeps the disabled look in the stylesheet', () => {
    expect(UI_CSS).toMatch(/\.cfu-btn\[aria-disabled="true"\]\{[^}]*opacity:\.35/)
    expect(UI_CSS).toMatch(/:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)/)
  })
})

describe('page list keyboard reordering and live updates', () => {
  const two = async () => {
    const env = setup()
    env.editor.renamePage(env.editor.getPages()[0]!.id, 'A')
    env.editor.createPage('B', { switchTo: false })
    env.editor.createPage('C', { switchTo: false })
    await tick()
    await openPages(env)
    return env
  }

  it('Alt+ArrowDown moves the page, announces it and keeps focus on the row', async () => {
    const env = await two()
    const { root, editor } = env
    const a = mains(root)[0]!
    a.focus()
    const ev = press(a, 'ArrowDown', { altKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(editor.getPages().map((p) => p.name)).toEqual(['B', 'A', 'C'])
    expect(names(root)).toEqual(['B', 'A', 'C'])
    expect(editor.state.announcement).toMatch(/A.*2.*3/)
    const focused = (root.getRootNode() as Document | ShadowRoot).activeElement as HTMLElement
    expect(focused.textContent).toBe('A')
    expect(focused.classList.contains('cfu-page-main')).toBe(true)
  })

  it('Alt+ArrowUp moves up and stops at the ends', async () => {
    const { root, editor } = await two()
    const c = mains(root)[2]!
    c.focus()
    press(c, 'ArrowUp', { altKey: true })
    expect(editor.getPages().map((p) => p.name)).toEqual(['A', 'C', 'B'])
    const top = mains(root)[0]!
    top.focus()
    press(top, 'ArrowUp', { altKey: true })
    expect(editor.getPages().map((p) => p.name)).toEqual(['A', 'C', 'B'])
  })

  it('plain arrows still only move focus', async () => {
    const { root, editor } = await two()
    const a = mains(root)[0]!
    a.focus()
    press(a, 'ArrowDown')
    expect(editor.getPages().map((p) => p.name)).toEqual(['A', 'B', 'C'])
  })

  it('does nothing in a read-only board', async () => {
    const { root, editor } = await two()
    editor.setReadonly(true)
    const a = mains(root)[0]!
    a.focus()
    press(a, 'ArrowDown', { altKey: true })
    expect(editor.getPages().map((p) => p.name)).toEqual(['A', 'B', 'C'])
  })

  it('rebuilds the open list once per frame when pages change elsewhere', async () => {
    const { root, editor } = await two()
    const list = root.querySelector('.cfu-pages')!
    const spy = vi.spyOn(list, 'appendChild')
    const [p0, p1, p2] = editor.getPages()
    // Three remote-style edits in one frame: one rebuild.
    editor.renamePage(p0!.id, 'A2')
    editor.renamePage(p1!.id, 'B2')
    editor.renamePage(p2!.id, 'C2')
    expect(spy).not.toHaveBeenCalled()
    await frame()
    await frame()
    expect(names(root)).toEqual(['A2', 'B2', 'C2'])
    expect(spy).toHaveBeenCalledTimes(3)
    editor.createPage('D', { switchTo: false })
    await tick()
    expect(names(root)).toEqual(['A2', 'B2', 'C2', 'D'])
  })

  it('keeps focus on the same row across a live rebuild and stops listening once closed', async () => {
    const { root, editor } = await two()
    const b = mains(root)[1]!
    b.focus()
    editor.createPage('D', { switchTo: false })
    await tick()
    const focused = (root.getRootNode() as Document | ShadowRoot).activeElement as HTMLElement
    expect(focused.textContent).toBe('B')
    press(focused, 'Escape')
    await tick()
    expect(root.querySelector('.cfu-pages')).toBeNull()
    expect(() => editor.createPage('E', { switchTo: false })).not.toThrow()
  })

  it('does not rebuild under a page rename in progress', async () => {
    const { root, editor } = await two()
    const b = mains(root)[1]!
    b.focus()
    press(b, 'F2')
    const input = root.querySelector<HTMLInputElement>('.cfu-pages input')!
    expect(input).toBeTruthy()
    editor.createPage('D', { switchTo: false })
    await tick()
    expect(root.querySelector('.cfu-pages input')).toBe(input)
  })
})

describe('shortcut text comes from the action registry', () => {
  it('main menu follows a rebind', async () => {
    const { root, editor } = setup()
    editor.actions.rebind('open-file', 'mod+shift+j')
    editor.actions.rebind('save-file', 'alt+s')
    editor.actions.rebind('open-palette', 'mod+p')
    await tick()
    ;(root.querySelector('.cfu-menu-btn') as HTMLElement).click()
    await tick()
    const kbd = (t: string) => menuItem(root, t).querySelector('.cfu-kbd')?.textContent
    expect(kbd('Open')).toBe(editor.actions.shortcutText('open-file'))
    expect(kbd('Open')).not.toMatch(/O$/)
    expect(kbd('Save to file')).toBe(editor.actions.shortcutText('save-file'))
    expect(kbd('Command palette')).toBe(editor.actions.shortcutText('open-palette'))
    expect(kbd('Keyboard shortcuts')).toBe(editor.actions.shortcutText('show-shortcuts'))
  })

  it('empty hint shows the palette shortcut and follows a later rebind', async () => {
    const { root, editor } = setup()
    await tick()
    const kbds = () => Array.from(root.querySelectorAll('.cfu-empty-sub .cfu-kbd')).map((k) => k.textContent)
    expect(kbds()).toContain(editor.actions.shortcutText('open-palette'))
    editor.actions.rebind('open-palette', 'mod+p')
    await tick()
    expect(kbds()).toContain(editor.actions.shortcutText('open-palette'))
    expect(kbds().join('')).not.toMatch(/K/)
  })
})

describe('menus are named and not wrapped in a dialog', () => {
  it('main menu: menu has a name, wrapper is not a dialog', async () => {
    const { root } = setup()
    ;(root.querySelector('.cfu-menu-btn') as HTMLElement).click()
    await tick()
    const pop = root.querySelector('.cfu-popover')!
    expect(pop.getAttribute('role')).not.toBe('dialog')
    const menu = pop.querySelector('[role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('Menu')
  })

  it('submenu takes its name from the trigger item', async () => {
    const { root } = setup()
    ;(root.querySelector('.cfu-menu-btn') as HTMLElement).click()
    await tick()
    menuItem(root, 'Layout direction').click()
    await tick()
    const menus = Array.from(root.querySelectorAll('.cfu-popover [role="menu"]'))
    expect(menus.map((m) => m.getAttribute('aria-label'))).toEqual(['Menu', 'Layout direction'])
    for (const m of menus) expect(m.parentElement!.getAttribute('role')).not.toBe('dialog')
  })

  it('zoom menu is named from its trigger', async () => {
    const { root } = setup()
    ;(root.querySelector('.cfu-zoom-pct') as HTMLElement).click()
    await tick()
    const menu = root.querySelector('.cfu-popover [role="menu"]')!
    expect(menu.getAttribute('aria-label')).toBeTruthy()
  })

  it('a popover with other content stays a labeled dialog', async () => {
    const { root } = setup()
    await openPages({ root } as never)
    const pop = root.querySelector('.cfu-pages-menu')!.closest('.cfu-popover')!
    expect(pop.getAttribute('role')).toBe('dialog')
    expect(pop.getAttribute('aria-label')).toBe('Pages')
  })
})

describe('dropping an unsupported file', () => {
  const dt = (files: File[]) => ({ getData: () => '', files, types: ['Files'] }) as unknown as DataTransfer

  it('toasts once with the file name', async () => {
    const { editor } = setup()
    const toasts: string[] = []
    editor.on('toast', (t) => toasts.push(t.message))
    await insertDataTransfer(editor, dt([new File(['x'], 'notes.zip', { type: 'application/zip' })]))
    expect(toasts).toEqual(['Can’t open notes.zip: only images and CanvasFlow files'])
  })

  it('several unsupported files in one drop still make one toast', async () => {
    const { editor } = setup()
    const toasts: string[] = []
    editor.on('toast', (t) => toasts.push(t.message))
    await insertDataTransfer(editor, dt([new File(['x'], 'a.zip'), new File(['x'], 'b.txt', { type: 'text/plain' })]))
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toContain('a.zip')
  })

  it('the real drop handler reaches it, once', async () => {
    const { app, editor } = setup()
    const toasts: string[] = []
    editor.on('toast', (t) => toasts.push(t.message))
    const ev = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer?: unknown; clientX?: number; clientY?: number }
    ev.dataTransfer = dt([new File(['x'], 'movie.mp4', { type: 'video/mp4' })])
    ev.clientX = 10
    ev.clientY = 10
    app.root.dispatchEvent(ev)
    await tick()
    expect(toasts).toEqual(['Can’t open movie.mp4: only images and CanvasFlow files'])
  })

  it('supported files do not toast', async () => {
    const { editor } = setup()
    const toasts: string[] = []
    editor.on('toast', (t) => toasts.push(t.message))
    await insertDataTransfer(editor, dt([]))
    expect(toasts).toEqual([])
  })
})

describe('top-center slot on narrow viewports', () => {
  const rule = (sel: string) => {
    const m = UI_CSS.match(new RegExp(`(?:^|\\n)${sel.replace(/[.[\]]/g, '\\$&')}\\{([^}]*)\\}`))
    return m?.[1] ?? ''
  }

  it('is centered by its margins, not left:50% (which halves its available width)', () => {
    const base = rule('.cfu-top-center')
    expect(base).not.toMatch(/left:50%/)
    expect(base).toMatch(/inset-inline:/)
    expect(base).toMatch(/margin-inline:auto/)
    expect(base).toMatch(/width:max-content/)
    expect(base).toMatch(/max-width:calc\(100% - /)
    expect(rule('.cfu-bottom-center')).not.toMatch(/left:50%/)
  })

  it('the toolbar scrolls horizontally when it still overflows', () => {
    expect(UI_CSS).toMatch(/\.cfu-top-center \.cfu-toolbar\{[^}]*overflow-x:auto/)
    expect(UI_CSS).toMatch(/\.cfu-mobile \.cfu-toolbar\{[^}]*overflow-x:auto/)
  })

  it('on mobile the slot sits at the bottom and keeps the full-width cap', () => {
    // Full width less the gaps and the side insets (the notch).
    expect(rule('.cfu-mobile .cfu-top-center')).toMatch(/max-width:calc\(100% - 16px - var\(--cfu-safe-left\) - var\(--cfu-safe-right\)\)/)
  })
})
