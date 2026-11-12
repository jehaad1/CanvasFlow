import { expect, test } from './fixtures'
import type { App } from './fixtures'

/** The open context menu's box in client space, or null. */
const menuBox = (app: App) =>
  app.page.evaluate(() => {
    const el = document.querySelector('.cfu-popover')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  })

test.describe('context menu from the keyboard', () => {
  for (const combo of ['Shift+F10', 'ContextMenu']) {
    test(`${combo} opens the menu at the selection, not where the pointer was`, async ({ app }) => {
      const id = await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 350 })
      expect(await app.selectedIds()).toEqual([id])
      const c = await app.centerOf(id)
      // The pointer rests far from the selection (the browser would place its own menu there, or in the corner).
      await app.page.mouse.move(1180, 700)
      await app.key(combo)
      await expect.poll(() => menuBox(app)).not.toBeNull()
      const box = (await menuBox(app))!
      expect(Math.abs(box.left - c.x)).toBeLessThan(14)
      expect(Math.abs(box.top - c.y)).toBeLessThan(14)
      expect(await app.page.locator('.cfu-popover [role="menuitem"]', { hasText: 'Duplicate' }).count()).toBe(1)
      // One menu only, and Escape peels it.
      expect(await app.page.locator('.cfu-popover').count()).toBe(1)
      await app.key('Escape')
      await expect.poll(() => menuBox(app)).toBeNull()
      expect(await app.selectedIds()).toEqual([id])
    })
  }

  test('with nothing selected the menu opens at the center of the canvas', async ({ app }) => {
    await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 350 })
    await app.key('Escape')
    expect(await app.selectedIds()).toEqual([])
    await app.page.mouse.move(1180, 700)
    await app.key('Shift+F10')
    await expect.poll(() => menuBox(app)).not.toBeNull()
    const box = (await menuBox(app))!
    const root = await app.page.evaluate(() => {
      const r = document.querySelector('.cf-root')!.getBoundingClientRect()
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
    })
    expect(Math.abs(box.left - root.cx)).toBeLessThan(14)
    expect(Math.abs(box.top - root.cy)).toBeLessThan(14)
    expect(await app.page.locator('.cfu-popover [role="menuitem"]', { hasText: 'Select all' }).count()).toBe(1)
  })
})

test.describe('safe-area insets', () => {
  const SLOTS = ['top-left', 'top-center', 'top-right', 'left', 'right', 'bottom-left-slot', 'bottom-center', 'bottom-right'] as const

  /** Simulated notch: browsers cannot fake `env(safe-area-inset-*)`, so the UI's own variables carry the values. */
  async function place(app: App) {
    return app.page.evaluate((slots) => {
      const root = document.querySelector('.cfu-root') as HTMLElement
      const set = (inset: Record<string, string>) => {
        for (const [k, v] of Object.entries(inset)) root.style.setProperty(`--cfu-safe-${k}`, v)
        void root.offsetWidth
      }
      const measure = () => {
        const rr = root.getBoundingClientRect()
        const out: Record<string, { left: number; top: number; right: number; bottom: number }> = {}
        for (const s of slots) {
          const el = root.querySelector(`.cfu-${s}`) as HTMLElement | null
          if (!el || getComputedStyle(el).display === 'none') continue
          const r = el.getBoundingClientRect()
          out[s] = { left: r.left - rr.left, top: r.top - rr.top, right: rr.right - r.right, bottom: rr.bottom - r.bottom }
        }
        return out
      }
      const base = measure()
      set({ top: '30px', right: '33px', bottom: '21px', left: '47px' })
      return { base, notched: measure() }
    }, SLOTS)
  }

  test('every edge-anchored slot moves in by the inset of its edge (desktop layout)', async ({ app }) => {
    const { base, notched } = await place(app)
    const seen = Object.keys(base)
    expect(seen).toEqual(expect.arrayContaining(['top-left', 'top-right', 'bottom-left-slot', 'bottom-right']))
    for (const s of seen) {
      const b = base[s]!
      const n = notched[s]!
      const edgeLeft = ['top-left', 'left', 'bottom-left-slot'].includes(s)
      const edgeRight = ['top-right', 'right', 'bottom-right'].includes(s)
      const edgeTop = s.startsWith('top-') || s === 'left' || s === 'right'
      const edgeBottom = s.startsWith('bottom-') || s === 'left' || s === 'right'
      if (edgeLeft) expect(n.left - b.left, `${s} left`).toBeCloseTo(47, 0)
      if (edgeRight) expect(n.right - b.right, `${s} right`).toBeCloseTo(33, 0)
      if (edgeTop) expect(n.top - b.top, `${s} top`).toBeCloseTo(30, 0)
      if (edgeBottom) expect(n.bottom - b.bottom, `${s} bottom`).toBeCloseTo(21, 0)
    }
  })

  test('the mobile layout honors all four insets too', async ({ app }) => {
    await app.page.setViewportSize({ width: 390, height: 780 })
    await expect(app.page.locator('.cfu-root')).toHaveClass(/cfu-mobile/)
    const { base, notched } = await place(app)
    // The toolbar sits at the bottom on mobile; the slots it shares the edge with stay clear of the home indicator and the sides.
    expect(notched['top-center']!.bottom - base['top-center']!.bottom).toBeCloseTo(21, 0)
    expect(notched['bottom-left-slot']!.bottom - base['bottom-left-slot']!.bottom).toBeCloseTo(21, 0)
    expect(notched['bottom-left-slot']!.left - base['bottom-left-slot']!.left).toBeCloseTo(47, 0)
    expect(notched['top-right']!.right - base['top-right']!.right).toBeCloseTo(33, 0)
    expect(notched['top-right']!.top - base['top-right']!.top).toBeCloseTo(30, 0)
    expect(notched['top-left']!.left - base['top-left']!.left).toBeCloseTo(47, 0)
  })

  test('right-to-left swaps which side the start inset applies to', async ({ app }) => {
    await app.page.goto('/?dir=rtl')
    await app.page.waitForFunction(() => !!document.querySelector('.cfu-top-left'))
    const { base, notched } = await place(app)
    // `top-left` is the start slot: in RTL it sits on the right, so the right inset moves it.
    expect(notched['top-left']!.right - base['top-left']!.right).toBeCloseTo(33, 0)
    expect(notched['top-right']!.left - base['top-right']!.left).toBeCloseTo(47, 0)
  })
})
