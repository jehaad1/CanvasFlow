import { expect, test as base } from '@playwright/test'
import type { Page } from '@playwright/test'

/** The slice of the editor the specs read back. Everything crossing `page.evaluate` is plain data. */
export interface ShapeInfo {
  id: string
  type: string
  x: number
  y: number
  rotation: number
  parentId: string
  props: Record<string, any>
}

export interface Pt {
  x: number
  y: number
}

/** The editor and app the playground leaves on `window` (see examples/vanilla/src/main.ts). */
export type EditorHandle = any

export class App {
  /** Console errors and uncaught exceptions; every test fails when this is not empty at the end. */
  readonly errors: string[] = []
  modKey: 'Meta' | 'Control' = 'Meta'

  constructor(
    readonly page: Page,
    readonly browserName: string,
  ) {
    page.on('console', (m) => {
      if (m.type() === 'error') this.errors.push(`console.error: ${m.text()}`)
    })
    page.on('pageerror', (e) => this.errors.push(`pageerror: ${e.message}`))
  }

  async open(query = '') {
    await this.page.goto('/' + query)
    await this.page.waitForFunction(() => !!(window as any).editor && !!document.querySelector('.cf-root'))
    // Web fonts shift text metrics; wait until they settle before measuring anything.
    await this.page.evaluate(() => document.fonts.ready.then(() => undefined))
    const apple = await this.page.evaluate(() => !!(window as any).editor.isApple)
    this.modKey = apple ? 'Meta' : 'Control'
    // Keys go to the canvas when the pointer is over it (nothing else holds focus).
    await this.page.mouse.move(640, 500)
    return this
  }

  /** Run `fn` in the page with the editor as first argument. */
  async ed<R, A = undefined>(fn: (editor: EditorHandle, arg: A) => R, arg?: A): Promise<Awaited<R>> {
    return this.page.evaluate(
      ([src, a]) => {
        const f = new Function('editor', 'arg', `return (${src})(editor, arg)`)
        return f((window as any).editor, a)
      },
      [fn.toString(), arg] as const,
    ) as Promise<Awaited<R>>
  }

  async shapes(): Promise<ShapeInfo[]> {
    return this.ed((e) =>
      e.getCurrentPageShapes().map((s: any) => ({ id: s.id, type: s.type, x: s.x, y: s.y, rotation: s.rotation, parentId: s.parentId, props: s.props })),
    )
  }

  async selectedIds(): Promise<string[]> {
    return this.ed((e) => e.getSelectedIds())
  }

  async shape(id: string): Promise<ShapeInfo> {
    const s = (await this.shapes()).find((x) => x.id === id)
    if (!s) throw new Error(`no shape ${id}`)
    return s
  }

  async toolId(): Promise<string> {
    return this.ed((e) => e.state.toolId)
  }

  async zoom(): Promise<number> {
    return this.ed((e) => e.zoom)
  }

  async camera(): Promise<{ x: number; y: number; z: number }> {
    return this.ed((e) => ({ ...e.camera }))
  }

  /** Client coordinates of a page point. */
  async toClient(p: Pt): Promise<Pt> {
    return this.ed(
      (e, q: Pt) => {
        const s = e.pageToScreen(q)
        const r = document.querySelector('.cf-root')!.getBoundingClientRect()
        return { x: s.x + r.left, y: s.y + r.top }
      },
      p,
    )
  }

  /** Client coordinates of the center of a shape. */
  async centerOf(id: string): Promise<Pt> {
    const b = await this.ed((e, i: string) => e.getShapePageBounds(i), id)
    return this.toClient({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
  }

  /** Client position of a selection handle: a resize handle name or `rotate`. */
  async handle(name: string): Promise<Pt> {
    const pt = await this.ed(
      (e, n: string) => {
        const rb = e.getSelectionRotatedBounds()
        const b = rb.box
        const at: Record<string, [number, number]> = {
          top_left: [b.x, b.y],
          top: [b.x + b.w / 2, b.y],
          top_right: [b.x + b.w, b.y],
          right: [b.x + b.w, b.y + b.h / 2],
          bottom_right: [b.x + b.w, b.y + b.h],
          bottom: [b.x + b.w / 2, b.y + b.h],
          bottom_left: [b.x, b.y + b.h],
          left: [b.x, b.y + b.h / 2],
          rotate: [b.x + b.w / 2, b.y],
        }
        const [px, py] = at[n]!
        const c = Math.cos(rb.rotation)
        const s = Math.sin(rb.rotation)
        const sp = e.pageToScreen({ x: px * c - py * s, y: px * s + py * c })
        // The rotate handle floats 26 px (screen) above the top edge, along the rotated up direction.
        const out = n === 'rotate' ? 26 : 0
        const r = document.querySelector('.cf-root')!.getBoundingClientRect()
        return { x: sp.x + r.left + out * Math.sin(rb.rotation), y: sp.y + r.top - out * Math.cos(rb.rotation) }
      },
      name,
    )
    return pt
  }

  async drag(from: Pt, to: Pt, opts: { steps?: number; modifiers?: ('Shift' | 'Alt')[] } = {}) {
    const m = this.page.mouse
    for (const k of opts.modifiers ?? []) await this.page.keyboard.down(k)
    await m.move(from.x, from.y)
    await m.down()
    await m.move(to.x, to.y, { steps: opts.steps ?? 8 })
    await m.up()
    for (const k of (opts.modifiers ?? []).slice().reverse()) await this.page.keyboard.up(k)
  }

  async key(combo: string) {
    await this.page.keyboard.press(combo)
  }

  /** `mod+z` style: the platform's primary modifier plus a key. */
  async mod(key: string, extra: string[] = []) {
    await this.page.keyboard.press([this.modKey, ...extra, key].join('+'))
  }

  /** Let the editor's frame loop and the renderer run. */
  async frame(n = 2) {
    await this.page.evaluate((count) => new Promise<void>((res) => {
      let i = 0
      const tick = () => (++i >= count ? res() : requestAnimationFrame(tick))
      requestAnimationFrame(tick)
    }), n)
  }

  /** Draw a shape with a creation tool (by its keyboard shortcut) from `a` to `b` in client space; returns the new id. */
  async draw(toolKey: string, a: Pt, b: Pt): Promise<string> {
    const before = new Set((await this.shapes()).map((s) => s.id))
    await this.page.mouse.move(a.x, a.y)
    await this.key(toolKey)
    await this.drag(a, b)
    await this.frame()
    const created = (await this.shapes()).filter((s) => !before.has(s.id))
    if (created.length !== 1) throw new Error(`expected 1 new shape, got ${created.length}`)
    return created[0]!.id
  }

  async dispose() {
    expect(this.errors, 'console errors and uncaught exceptions').toEqual([])
  }
}

export const test = base.extend<{ app: App }>({
  app: async ({ page, browserName }, use) => {
    const app = new App(page, browserName)
    await app.open()
    await use(app)
    await app.dispose()
  },
})

export { expect }
