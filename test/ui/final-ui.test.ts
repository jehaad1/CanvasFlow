// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { h, mountUI, openCommandPalette, openPopover } from '../../src/ui'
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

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

describe('command palette', () => {
  it.each([['{"a":1}'], ['"text"'], ['5'], ['[1,null,{}]']])('opens when the saved recents are junk (%s)', async (junk) => {
    localStorage.setItem('canvasflow:palette-recents', junk)
    const { ui } = setup()
    expect(() => openCommandPalette(ui.ctx)).not.toThrow()
    await tick()
    expect(document.querySelectorAll('.cfu-palette-row').length).toBeGreaterThan(0)
  })

  it('opening the palette or the shortcuts sheet twice shows one dialog', async () => {
    const { ui, root } = setup()
    ui.ctx.openPalette()
    ui.ctx.openPalette()
    await tick()
    expect(root.querySelectorAll('.cfu-backdrop')).toHaveLength(1)
    ui.ctx.openShortcuts()
    ui.ctx.openShortcuts()
    await tick()
    expect(root.querySelectorAll('.cfu-backdrop')).toHaveLength(2)
  })
})

describe('layers panel', () => {
  const open = async () => {
    const env = setup({ panels: { layers: true } })
    await tick()
    return env
  }

  it('has a single tab stop even when several rows are selected', async () => {
    const { root, editor } = await open()
    const ids = [0, 1, 2].map((i) => editor.createShape({ type: 'geo', x: i * 200, y: 0 }))
    editor.setSelectedIds(ids)
    await tick()
    expect(root.querySelectorAll('.cfu-layer[tabindex="0"]')).toHaveLength(1)
  })

  it('frame rows say whether they are expanded', async () => {
    const { root, editor } = await open()
    editor.createShape({ type: 'frame', x: 0, y: 0 })
    await tick()
    const row = root.querySelector<HTMLElement>('.cfu-layer')!
    expect(row.getAttribute('aria-expanded')).toBe('true')
    row.querySelector<HTMLElement>('.cfu-twisty')!.click()
    await tick()
    expect(root.querySelector('.cfu-layer')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps focus on the eye button after toggling it', async () => {
    const { root, editor } = await open()
    editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setSelectedIds([])
    await tick()
    const eye = root.querySelector<HTMLElement>('.cfu-layer .cfu-layer-toggle')!
    eye.focus()
    eye.click()
    await tick()
    const now = document.activeElement as HTMLElement
    expect(now.classList.contains('cfu-layer-toggle')).toBe(true)
    expect(now.getAttribute('aria-label')).toMatch(/^Show \S/)
  })

  it('closing the panel with its button does not strand focus in the hidden panel', async () => {
    const { root, app } = await open()
    const close = byLabel(root, 'Close layers')
    close.focus()
    close.click()
    await tick()
    expect(root.querySelector('.cfu-layers')!.contains(document.activeElement)).toBe(false)
    expect(app.root.contains(document.activeElement)).toBe(true)
  })
})

describe('style panel', () => {
  it('spells gray the American way', async () => {
    const { root, editor } = setup()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setSelectedIds([a])
    await tick()
    const gray = root.querySelector<HTMLElement>('[data-style-key="color"][data-style-value="grey"]')!
    expect(gray.getAttribute('aria-label')).toBe('Gray')
  })

  it('keeps keyboard focus on an action button when the panel rebuilds around it', async () => {
    const { root, editor } = setup()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0 })
    const b = editor.createShape({ type: 'geo', x: 200, y: 0 })
    editor.setSelectedIds([a, b])
    await tick()
    const lock = byLabel(root, 'Lock / unlock')
    lock.focus()
    editor.toggleLock()
    await tick()
    expect(root.querySelector('.cfu-style-panel')!.contains(document.activeElement)).toBe(true)
    expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('Lock / unlock')
  })

  it('reads the opacity slider as a percentage', async () => {
    const { root, editor } = setup()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.setSelectedIds([a])
    await tick()
    const range = root.querySelector<HTMLInputElement>('.cfu-range')!
    expect(range.getAttribute('aria-valuetext')).toBe('100%')
    range.value = '0.5'
    range.dispatchEvent(new Event('input', { bubbles: true }))
    expect(range.getAttribute('aria-valuetext')).toBe('50%')
  })
})

describe('menus and toolbar', () => {
  it('Tab inside the more-tools grid closes it', async () => {
    const { root } = setup()
    await tick()
    root.querySelector<HTMLElement>('.cfu-more')!.click()
    await tick()
    expect(popovers(root)).toHaveLength(1)
    press(root.querySelector('.cfu-tool-grid button')!, 'Tab')
    expect(popovers(root)).toHaveLength(0)
  })

  it('Duplicate from a page options menu leaves focus inside the page list', async () => {
    const { root, editor } = setup()
    editor.createPage('Second')
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-btn')!.click()
    await tick()
    root.querySelector<HTMLElement>('.cfu-page-row [aria-label$="options"]')!.click()
    await tick()
    menuItem(root, 'Duplicate').click()
    await tick()
    expect(root.querySelector('.cfu-pages')!.contains(document.activeElement)).toBe(true)
  })

  it('the empty-canvas hint does not point at a toolbar that sits above on desktop', async () => {
    const { root } = setup()
    await tick()
    expect(root.querySelector('.cfu-empty-sub')!.textContent).not.toContain('below')
  })
})

describe('popover placement', () => {
  it('measures the popover at its laid-out size, not at its pre-open scale', async () => {
    const { root } = setup()
    const rect = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON() {} }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('cfu-root')) return rect(0, 0, 1000, 700)
      if (this.classList.contains('cfu-popover')) {
        const s = this.classList.contains('cfu-open') ? 1 : 0.97
        return rect(0, 0, 300 * s, 400 * s)
      }
      return rect(900, 100, 40, 30)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('cfu-popover') ? 300 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('cfu-popover') ? 400 : 0
    })
    const anchor = h('button', {})
    root.appendChild(anchor)
    openPopover(root, anchor, h('div', {}, 'x'), { placement: 'bottom', align: 'start' })
    await tick()
    const pop = root.querySelector<HTMLElement>('.cfu-popover')!
    // 1000 - 300 - 8 keeps the whole panel on screen.
    expect(pop.style.left).toBe('692px')
  })
})

describe('toasts and tooltips', () => {
  it('a toast pauses its timer while keyboard focus is on one of its buttons', async () => {
    const { ui } = setup()
    ui.toaster.show({ message: 'Moved', action: { label: 'Undo', run() {} }, duration: 60 })
    await tick()
    const toast = ui.toaster.el.querySelector<HTMLElement>('.cfu-toast')!
    toast.querySelector<HTMLElement>('button')!.focus()
    await wait(150)
    expect(toast.classList.contains('cfu-open')).toBe(true)
  })

  it('Escape dismisses a visible tooltip without touching anything else', async () => {
    const { root } = setup()
    await tick()
    const btn = byLabel(root, 'Menu')
    btn.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    // happy-dom's pointer events carry no pointerType by default: add it.
    const over = new MouseEvent('pointerover', { bubbles: true }) as MouseEvent & { pointerType?: string }
    Object.defineProperty(over, 'pointerType', { value: 'mouse' })
    btn.dispatchEvent(over)
    await wait(600)
    const tip = root.querySelector<HTMLElement>('.cfu-tooltip')!
    expect(tip.hidden).toBe(false)
    press(document.body, 'Escape')
    expect(tip.hidden).toBe(true)
  })
})

describe('stylesheet', () => {
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
  }

  it('muted text in the light theme reaches 4.5:1 on a white panel', () => {
    const m = /\.cfu-root\{[^}]*--cfu-muted:rgba\((\d+),(\d+),(\d+),([.\d]+)\)/.exec(UI_CSS)!
    const [r, g, b, a] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
    const over = [r, g, b].map((v) => v * a + 255 * (1 - a))
    expect(contrast(over, [255, 255, 255])).toBeGreaterThanOrEqual(4.5)
  })

  it('error toasts stay red in the dark theme', () => {
    expect(UI_CSS).toMatch(/\[data-theme="dark"\] \.cfu-toast\.cfu-error\{[^}]*background:#b42318/)
  })

  it('text fields and sliders reach 44px on coarse pointers', () => {
    expect(UI_CSS).toMatch(/\.cfu-coarse \.cfu-input[^{]*\{[^}]*min-height:44px/)
    expect(UI_CSS).toMatch(/\.cfu-coarse \.cfu-range[^{]*\{[^}]*min-height:44px/)
    expect(UI_CSS).toMatch(/\.cfu-coarse \.cfu-palette-input[^{]*\{[^}]*min-height:44px/)
  })

  it('toast buttons and twisties show a focus ring', () => {
    expect(UI_CSS).toMatch(/\.cfu-toast-action:focus-visible/)
    expect(UI_CSS).toMatch(/\.cfu-twisty:focus-visible/)
  })
})
