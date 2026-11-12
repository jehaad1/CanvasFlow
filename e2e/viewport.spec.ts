import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import type { App } from './fixtures'

test.describe('wheel zoom and pan', () => {
  test('ctrl+wheel zooms around the pointer; wheel pans', async ({ app }) => {
    const { page } = app
    const z0 = await app.zoom()
    expect(z0).toBe(1)
    const at = { x: 500, y: 400 }
    await page.mouse.move(at.x, at.y)
    const pagePointBefore = await app.ed((e, p) => e.screenToPage(p), at)

    await page.keyboard.down('Control')
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -40)
    await page.keyboard.up('Control')
    await app.frame(3)
    const zIn = await app.zoom()
    expect(zIn).toBeGreaterThan(z0 * 1.15)
    // The page point under the pointer stays under the pointer.
    const pagePointAfter = await app.ed((e, p) => e.screenToPage(p), at)
    expect(pagePointAfter.x).toBeCloseTo(pagePointBefore.x, 0)
    expect(pagePointAfter.y).toBeCloseTo(pagePointBefore.y, 0)

    await page.keyboard.down('Control')
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 40)
    await page.keyboard.up('Control')
    await app.frame(3)
    expect(await app.zoom()).toBeLessThan(zIn)

    // A plain wheel pans by the wheel delta (content follows the fingers: wheel down moves the camera down the page).
    const cam = await app.camera()
    await page.mouse.wheel(60, 120)
    await app.frame(3)
    const cam2 = await app.camera()
    expect(cam2.z).toBeCloseTo(cam.z, 6)
    expect((cam.x - cam2.x) * cam.z).toBeCloseTo(60, 0)
    expect((cam.y - cam2.y) * cam.z).toBeCloseTo(120, 0)
  })

  test('shift+wheel pans sideways', async ({ app }) => {
    const { page } = app
    await page.mouse.move(500, 400)
    const cam = await app.camera()
    await page.keyboard.down('Shift')
    await page.mouse.wheel(0, 80)
    await page.keyboard.up('Shift')
    await app.frame(3)
    const cam2 = await app.camera()
    // Chromium and WebKit already turn Shift+wheel into a horizontal delta; Firefox sends it vertical. Either way the camera moves sideways.
    expect(cam2.y).toBeCloseTo(cam.y, 6)
    expect(Math.abs((cam2.x - cam.x) * cam.z)).toBeCloseTo(80, 0)
  })

  test('the zoom controls and keyboard shortcuts zoom', async ({ app }) => {
    await app.page.mouse.move(500, 400)
    await app.key('=')
    await expect.poll(() => app.zoom()).toBeGreaterThan(1)
    await app.key('Shift+0')
    await expect.poll(() => app.zoom()).toBeCloseTo(1, 3)
    await app.key('-')
    await expect.poll(() => app.zoom()).toBeLessThan(1)
  })

  test('Safari-style gesture events pinch-zoom', async ({ app }) => {
    // Playwright cannot synthesize WebKit's trackpad gesture events, so the page dispatches them: the engine
    // listens for them on every browser, and this drives the real handlers.
    const { page } = app
    await page.evaluate(() => {
      const root = document.querySelector('.cf-root')!
      const fire = (type: string, scale: number) => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, number>
        ev.clientX = 500
        ev.clientY = 400
        ev.scale = scale
        root.dispatchEvent(ev)
      }
      fire('gesturestart', 1)
      fire('gesturechange', 1.5)
      fire('gesturechange', 2)
      fire('gestureend', 2)
    })
    await app.frame(3)
    expect(await app.zoom()).toBeCloseTo(2, 1)
  })
})

/** Two-finger pinch. Chromium takes real multi-touch through CDP; the other engines have no multi-touch driver. */
async function pinch(app: App, page: Page, from: number, to: number) {
  const cx = 600
  const cy = 450
  if (app.browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page)
    const pts = (d: number) => [
      { x: cx - d, y: cy, id: 1 },
      { x: cx + d, y: cy, id: 2 },
    ]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) })
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + ((to - from) * i) / 8) })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
    return
  }
  // Harness limit: Playwright has no multi-touch API for WebKit, so dispatch the pointer events two fingers would produce.
  await page.evaluate(
    ([x, y, a, b]) => {
      const root = document.querySelector('.cf-root')!
      const fire = (type: string, id: number, px: number) =>
        root.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: px, clientY: y!, bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }))
      fire('pointerdown', 1, x! - a!)
      fire('pointerdown', 2, x! + a!)
      for (let i = 1; i <= 8; i++) {
        const d = a! + ((b! - a!) * i) / 8
        fire('pointermove', 1, x! - d)
        fire('pointermove', 2, x! + d)
      }
      fire('pointerup', 1, x! - b!)
      fire('pointerup', 2, x! + b!)
    },
    [cx, cy, from, to],
  )
}

type Step = { type: 'touchStart' | 'touchMove' | 'touchEnd'; x?: number; y?: number; wait?: number }

/**
 * One finger. Chromium takes real touch through the DevTools protocol. Playwright cannot inject a one-finger drag in Firefox or
 * WebKit, so there the page gets the pointer events a finger produces (`pointerType: 'touch'`, a captured pointer): the engine
 * reads touch from those on every browser, and this drives the same handlers.
 */
async function finger(app: App, page: Page, steps: Step[]) {
  if (app.browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page)
    for (const st of steps) {
      if (st.wait) await page.waitForTimeout(st.wait)
      await cdp.send('Input.dispatchTouchEvent', { type: st.type, touchPoints: st.type === 'touchEnd' ? [] : [{ x: st.x!, y: st.y!, id: 1 }] })
    }
    await cdp.detach()
    return
  }
  let last = { x: 0, y: 0 }
  for (const st of steps) {
    if (st.wait) await page.waitForTimeout(st.wait)
    if (st.x !== undefined) last = { x: st.x, y: st.y! }
    await page.evaluate(
      ({ type, x, y }) => {
        const name = type === 'touchStart' ? 'pointerdown' : type === 'touchMove' ? 'pointermove' : 'pointerup'
        // A press lands on whatever is under the finger; the rest follows the captured pointer to the canvas.
        const target = name === 'pointerdown' ? (document.elementFromPoint(x, y) ?? document.body) : document.querySelector('.cf-root')!
        target.dispatchEvent(
          new PointerEvent(name, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, pressure: name === 'pointerup' ? 0 : 0.5 }),
        )
      },
      { type: st.type, x: last.x, y: last.y },
    )
  }
}

/** A tap on the canvas. */
async function tapAt(app: App, page: Page, x: number, y: number) {
  if (app.browserName === 'firefox') return finger(app, page, [{ type: 'touchStart', x, y }, { type: 'touchEnd' }])
  await page.touchscreen.tap(x, y)
}

/** A tap on a control of the interface: a real one where the engine has it, else the events a tap fires (pointer events, then the click). */
async function tap(app: App, page: Page, target: Locator) {
  if (app.browserName !== 'firefox') return target.tap()
  await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const init = { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, composed: true, button: 0 }
    el.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }))
    el.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }))
  })
}

test.describe('touch', () => {
  test.use({ hasTouch: true })

  test('two-finger pinch zooms and leaves no gesture behind', async ({ app, page }) => {
    await pinch(app, page, 60, 180)
    await app.frame(3)
    expect(await app.zoom()).toBeGreaterThan(2.5)
    expect(await app.ed((e) => e.inputs.isPinching)).toBe(false)
    expect(await app.ed((e) => e.inputs.isPointing)).toBe(false)
    expect(await app.shapes()).toHaveLength(0)
    await pinch(app, page, 180, 60)
    await app.frame(3)
    expect(await app.zoom()).toBeLessThan(1.5)
  })

  test('tapping a tool button and the canvas works with a finger', async ({ app, page, browserName }) => {
    await tap(app, page, page.locator('.cfu-tool').nth(2))
    expect(await app.toolId()).toBe('rectangle')
    await tapAt(app, page, 600, 450)
    await app.frame()
    // A tap with a box tool creates the default-sized shape.
    expect((await app.shapes()).filter((s) => s.type === 'geo')).toHaveLength(1)
    expect(await app.ed((e) => e.state.isCoarsePointer), browserName).toBe(true)
  })

  test.describe('one finger', () => {
    const line = (a: { x: number; y: number }, b: { x: number; y: number }, n = 10) => [
      { type: 'touchStart' as const, x: a.x, y: a.y },
      ...Array.from({ length: n }, (_, i) => ({ type: 'touchMove' as const, x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y + ((b.y - a.y) * (i + 1)) / n })),
      { type: 'touchEnd' as const },
    ]

    test('a finger draws a rectangle with the box tool and moves it', async ({ app, page }) => {
      await tap(app, page, page.locator('.cfu-tool').nth(2))
      await finger(app, page, line({ x: 300, y: 300 }, { x: 460, y: 400 }))
      await app.frame()
      const r = (await app.shapes()).filter((s) => s.type === 'geo')
      expect(r).toHaveLength(1)
      expect(r[0]!.props.w).toBeCloseTo(160, -1)
      const before = r[0]!
      await finger(app, page, line({ x: 380, y: 350 }, { x: 480, y: 420 }))
      await app.frame()
      const after = await app.shape(before.id)
      expect(after.x - before.x).toBeGreaterThan(80)
      expect(app.errors).toEqual([])
    })

    test('a finger on empty canvas with the hand tool pans; the pointer type switches the coarse-pointer UI', async ({ app, page }) => {
      await tap(app, page, page.locator('.cfu-tool').nth(1))
      expect(await app.toolId()).toBe('hand')
      const before = await app.camera()
      await finger(app, page, line({ x: 500, y: 400 }, { x: 600, y: 450 }))
      await app.frame()
      const after = await app.camera()
      expect((after.x - before.x) * before.z).toBeCloseTo(100, -1)
      expect(await app.ed((e) => e.state.isCoarsePointer)).toBe(true)
    })

    test('a tap on empty canvas clears the selection and a tap on a shape selects it', async ({ app, page }) => {
      const id = await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 340 })
      expect(await app.selectedIds()).toEqual([id])
      await tapAt(app, page, 900, 600)
      await app.frame()
      expect(await app.selectedIds()).toEqual([])
      // A tap on the shape selects it.
      const c = await app.centerOf(id)
      await tapAt(app, page, c.x, c.y)
      await app.frame()
      expect(await app.selectedIds()).toEqual([id])
    })

    test('a long press on a shape opens its context menu without moving it', async ({ app, page }) => {
      const id = await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 340 })
      const start = await app.shape(id)
      const c = await app.centerOf(id)
      await finger(app, page, [
        { type: 'touchStart', x: c.x, y: c.y },
        { type: 'touchEnd', wait: 900 },
      ])
      await expect(page.locator('.cfu-menu').first()).toBeVisible()
      expect((await app.shape(id)).x).toBeCloseTo(start.x, 5)
      await app.key('Escape')
    })
  })
})
