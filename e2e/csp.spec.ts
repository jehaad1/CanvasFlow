import { expect, test } from '@playwright/test'

/**
 * The Content Security Policy SECURITY.md recommends, in force: the playground is served with it and driven through the default UI.
 * Not one violation may be reported, and a policy that is not in force would fail the last check. `SECURITY.md` and this list go together.
 */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // The address of the relay goes here; the dev server's own socket stands in for it.
  "connect-src 'self' https: ws://localhost:5173",
  'frame-src https:',
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ')

test('the default UI works under the recommended Content Security Policy', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    // The dev server's own reload socket complains on a page served this way; it is no part of CanvasFlow.
    if (/content security policy/i.test(m.text())) problems.push(m.text())
  })
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      const res = await route.fetch()
      await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': POLICY } })
    },
  )
  await page.addInitScript(() => {
    const seen: string[] = ((window as any).__violations = [])
    document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`))
  })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).editor && !!document.querySelector('.cf-root'))
  // The style sheets the library injects, and the inline styles its markup carries, are applied.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cfu-btn')!).borderRadius)).not.toBe('0px')

  // Draw with the toolbar and the keyboard: a filled box, a sticky note with text, an arrow.
  await page.mouse.move(640, 500)
  const drag = async (key: string, x: number, y: number) => {
    await page.keyboard.press(key)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 160, y + 110, { steps: 4 })
    await page.mouse.up()
  }
  await drag('r', 420, 220)
  await drag('a', 640, 420)
  await page.mouse.dblclick(500, 275)
  await page.keyboard.type('Hello')
  await page.keyboard.press('Escape')
  // An image, a pattern fill and a web page inside the board: what documents can make the page load.
  await page.route('https://embed.example/**', (r) => r.fulfill({ contentType: 'text/html', body: 'embedded' }))
  await page.evaluate(() => {
    const e = (window as any).editor
    const box = e.getCurrentPageShapes().find((s: any) => s.type === 'geo')
    e.updateShapes([{ id: box.id, props: { fill: 'pattern' } }])
    e.createShapes([{ type: 'embed', x: 700, y: 120, props: { w: 200, h: 120, url: 'https://embed.example/' } }])
  })
  // Menus, the palette and the shortcuts dialog.
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await expect(page.getByRole('menu').first()).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Export image' }).click()
  await page.getByRole('menuitem', { name: 'PNG', exact: true }).click()
  expect((await download).suggestedFilename()).toMatch(/\.png$/)
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.locator('.cfu-palette')).toBeVisible()
  await page.keyboard.press('Escape')

  expect(await page.evaluate(() => (window as any).editor.getCurrentPageShapes().length)).toBeGreaterThanOrEqual(3)
  expect(await page.evaluate(() => (window as any).__violations)).toEqual([])
  expect(problems).toEqual([])

  // The policy is really in force: an inline script does not run, and says so.
  await page.evaluate(() => {
    const s = document.createElement('script')
    s.textContent = 'window.__inline = true'
    document.body.appendChild(s)
  })
  await expect.poll(() => page.evaluate(() => (window as any).__violations.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).__inline)).toBeUndefined()
})
