import { expect, test } from './fixtures'
import { App } from './fixtures'

async function sketch(app: App) {
  await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 350 })
  await app.draw('o', { x: 560, y: 250 }, { x: 700, y: 350 })
  await app.page.mouse.move(400, 500)
  await app.key('t')
  await app.page.mouse.click(400, 500)
  await app.page.keyboard.type('héllo مرحبا')
  await app.key('Escape')
  await app.frame()
}

const rootBackground = (app: App) =>
  app.page.evaluate(() => {
    const el = document.querySelector('.cf-root') as HTMLElement
    return getComputedStyle(el).backgroundColor
  })

test.describe('dark mode', () => {
  test('toggles with the shortcut and the menu and repaints', async ({ app }) => {
    const { page } = app
    await sketch(app)
    expect(await app.ed((e) => e.state.theme)).toBe('light')
    const light = await rootBackground(app)

    // Shortcut: Alt+Shift+D.
    await app.key('Escape')
    await app.key('Alt+Shift+KeyD')
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe('dark')
    await app.frame(2)
    await expect.poll(() => rootBackground(app)).not.toBe(light)
    await expect(page.locator('.cfu-root')).toHaveAttribute('data-theme', 'dark')

    // Menu item: back to light.
    await page.locator('.cfu-menu-btn').click()
    await page.locator('.cfu-menu-item', { hasText: 'Dark mode' }).click()
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe('light')
    await expect.poll(() => rootBackground(app)).toBe(light)
    await expect(page.locator('.cfu-root')).toHaveAttribute('data-theme', 'light')
  })

  test('follows the OS color scheme until a theme is picked', async ({ app, page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe('light')
    await app.key('Alt+Shift+KeyD')
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await app.frame(2)
    // A picked theme sticks.
    expect(await app.ed((e) => e.state.theme)).toBe('dark')
  })

  test('starts dark in a dark OS and paints a full board', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    const app = new App(page, 'dark')
    await page.goto(baseURL!)
    await page.waitForFunction(() => !!(window as any).editor)
    expect(await page.evaluate(() => (window as any).editor.state.theme)).toBe('dark')
    await app.open()
    await sketch(app)
    expect((await app.shapes()).length).toBe(3)
    await context.close()
    expect(app.errors).toEqual([])
  })
})

test.describe('right to left', () => {
  test('?dir=rtl mirrors the interface; the canvas content is not flipped', async ({ app, page }) => {
    await app.open('?dir=rtl')
    await expect(page.locator('.cfu-root')).toHaveAttribute('data-dir', 'rtl')
    const menu = await page.locator('.cfu-menu-btn').boundingBox()
    // The menu button leads the interface: top right in RTL.
    expect(menu!.x).toBeGreaterThan(640)
    await sketch(app)
    const rect = (await app.shapes()).find((s) => s.type === 'geo')!
    const c = await app.centerOf(rect.id)
    // Shapes sit where they were drawn.
    expect(c.x).toBeCloseTo(380, 0)
  })

  test('switching direction at runtime through the menu and the API', async ({ app, page }) => {
    await sketch(app)
    const ltrX = (await page.locator('.cfu-menu-btn').boundingBox())!.x
    expect(ltrX).toBeLessThan(200)
    await page.locator('.cfu-menu-btn').click()
    await page.locator('.cfu-menu-item', { hasText: 'Layout direction' }).click()
    await page.locator('.cfu-menu-item', { hasText: 'Right to left' }).click()
    await expect(page.locator('.cfu-root')).toHaveAttribute('data-dir', 'rtl')
    await app.frame(2)
    expect((await page.locator('.cfu-menu-btn').boundingBox())!.x).toBeGreaterThan(640)
    // Content is untouched.
    expect(await app.shapes()).toHaveLength(3)
    await page.evaluate(() => (window as any).app.setDirection('ltr'))
    await expect(page.locator('.cfu-root')).toHaveAttribute('data-dir', 'ltr')
    expect((await page.locator('.cfu-menu-btn').boundingBox())!.x).toBeLessThan(200)
  })

  test('the interface is usable in RTL: draw with the keyboard and toolbar, open a menu, Escape', async ({ app, page }) => {
    await app.open('?dir=rtl')
    await page.locator('.cfu-tool').nth(2).click()
    expect(await app.toolId()).toBe('rectangle')
    await app.drag({ x: 400, y: 300 }, { x: 560, y: 400 })
    expect((await app.shapes()).filter((s) => s.type === 'geo')).toHaveLength(1)
    await page.locator('.cfu-menu-btn').click()
    await expect(page.locator('.cfu-menu').first()).toBeVisible()
    await app.key('Escape')
    await expect(page.locator('.cfu-menu')).toHaveCount(0)
  })
})


test.describe('contrast and visibility of the interface', () => {
  /** WCAG contrast of an element's text against what is really behind it (every translucent background composited, up to the page). */
  const contrastOf = (app: App, selector: string, dark: boolean) =>
    app.page.evaluate(
      ([sel, isDark]) => {
        const el = document.querySelector(sel as string) as HTMLElement | null
        if (!el) return null
        // Any CSS color the browser understands, normalized through a canvas.
        const toRgb = (css: string) => {
          const c = document.createElement('canvas').getContext('2d')!
          c.fillStyle = '#000'
          c.fillStyle = css
          c.fillRect(0, 0, 1, 1)
          const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data
          return [r!, g!, b!, a! / 255]
        }
        const lum = ([r, g, b]: number[]) => {
          const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
          return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
        }
        const layers: number[][] = []
        for (let n: HTMLElement | null = el; n; n = n.parentElement) {
          const bg = toRgb(getComputedStyle(n).backgroundColor)
          if (bg[3]! > 0) layers.push(bg)
          if (bg[3] === 1) break
        }
        let bg = isDark ? [19, 20, 22] : [249, 250, 251]
        for (const l of layers.reverse()) bg = [0, 1, 2].map((i) => l[i]! * l[3]! + bg[i]! * (1 - l[3]!))
        const raw = toRgb(getComputedStyle(el).color)
        const fg = [0, 1, 2].map((i) => raw[i]! * raw[3]! + bg[i]! * (1 - raw[3]!))
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x)
        return { ratio: (a! + 0.05) / (b! + 0.05), fg, bg }
      },
      [selector, dark] as const,
    )

  const setTheme = async (app: App, dark: boolean) => {
    await app.page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
    await expect.poll(() => app.ed((e) => e.state.theme)).toBe(dark ? 'dark' : 'light')
    await app.frame(2)
  }

  for (const dark of [false, true]) {
    test(`the matched text in the command palette reaches 4.5:1 in the ${dark ? 'dark' : 'light'} theme`, async ({ app, page }) => {
      await setTheme(app, dark)
      await app.mod('k')
      await page.locator('.cfu-palette-input').fill('zoom')
      await app.frame(2)
      const r = await contrastOf(app, '.cfu-palette-row.cfu-active mark', dark)
      expect(r!.ratio, JSON.stringify(r)).toBeGreaterThanOrEqual(4.5)
    })

    test(`small muted text (hints, shortcut keys, headings) reaches 4.5:1 in the ${dark ? 'dark' : 'light'} theme`, async ({ app, page }) => {
      await setTheme(app, dark)
      await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
      await app.mod('k')
      await app.frame(3)
      for (const sel of ['.cfu-palette-row.cfu-active .cfu-kbd', '.cfu-palette-row.cfu-active .cfu-palette-hint', '.cfu-palette-row:not(.cfu-active) .cfu-kbd']) {
        const r = await contrastOf(app, sel, dark)
        expect(r, sel).not.toBeNull()
        expect(r!.ratio, `${sel} ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(4.5)
      }
      await app.key('Escape')
      await page.locator('.cfu-menu-btn').click()
      await app.frame(3)
      for (const sel of ['.cfu-menu .cfu-kbd', '.cfu-menu-heading']) {
        const r = await contrastOf(app, sel, dark)
        expect(r!.ratio, `${sel} ${JSON.stringify(r)}`).toBeGreaterThanOrEqual(4.5)
      }
      await app.key('Escape')
      const title = await contrastOf(app, '.cfu-section-title', dark)
      expect(title!.ratio, JSON.stringify(title)).toBeGreaterThanOrEqual(4.5)
    })
  }

  test('the canvas shows a focus ring that stands out when the keyboard reaches it', async ({ app }) => {
    const { page } = app
    // Tab walks the page; the canvas is one of its stops.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab')
      if (await page.evaluate(() => document.activeElement?.classList.contains('cf-root'))) break
    }
    expect(await page.evaluate(() => document.activeElement?.classList.contains('cf-root'))).toBe(true)
    const shadow = await page.evaluate(() => getComputedStyle(document.querySelector('.cf-root')!).boxShadow)
    // "rgb(64, 137, 126) 0px 0px 0px 2px inset": opaque, not the 12% tint of the selection fill.
    const m = /rgba?\(([^)]+)\)/.exec(shadow)
    expect(m, shadow).toBeTruthy()
    const parts = m![1]!.split(',').map(Number)
    expect(parts.length === 3 || parts[3]! >= 0.8, shadow).toBe(true)
  })

  test('forced colors: the active tool is still told apart from the others', async ({ app, page, browserName }) => {
    test.skip(browserName === 'webkit', 'Playwright cannot emulate forced colors in WebKit.')
    await page.emulateMedia({ forcedColors: 'active' })
    await app.key('r')
    await app.frame(2)
    const on = page.locator('.cfu-tool[data-tool="rectangle"]')
    const off = page.locator('.cfu-tool[data-tool="ellipse"]')
    await expect(on).toHaveAttribute('aria-pressed', 'true')
    const bg = (l: typeof on) => l.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(await bg(on)).not.toBe(await bg(off))
    // The drawing itself keeps the document's colors.
    await app.draw('o', { x: 560, y: 250 }, { x: 700, y: 350 })
    const stroke = await page.evaluate(() => getComputedStyle(document.querySelector('.cf-shape ellipse, .cf-shape path')!).stroke)
    expect(stroke).not.toBe('none')
  })
})

test.describe('right-to-left layout', () => {
  test('shortcut hints keep their own left-to-right order and the menu opens toward the reading end', async ({ app, page }) => {
    await app.open('?dir=rtl')
    await page.locator('.cfu-menu-btn').click()
    await expect(page.locator('.cfu-menu').first()).toBeVisible()
    const dirs = await page.locator('.cfu-menu .cfu-kbd').evaluateAll((els) => els.map((el) => getComputedStyle(el).direction))
    expect(dirs.length).toBeGreaterThan(5)
    expect(new Set(dirs)).toEqual(new Set(['ltr']))
    // The submenu opens on the side the text flows toward: left in right-to-left.
    await page.locator('.cfu-menu-item', { hasText: 'Export image' }).click()
    const [menu, sub] = await page.locator('.cfu-popover').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))
    expect(sub!).toBeLessThan(menu!)
  })
})
