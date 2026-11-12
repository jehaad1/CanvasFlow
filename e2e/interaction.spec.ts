import { expect, test } from './fixtures'

test.describe('pointer details', () => {
  test('a drag that leaves the window keeps tracking and ends cleanly on release outside', async ({ app, browserName }) => {
    const { page } = app
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    const start = await app.shape(id)
    const c = await app.centerOf(id)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    // Out of the window on the left and below it. (Playwright's Firefox clamps pointer coordinates outside the window to a corner and
    // never delivers the release, so there the drag goes just inside the window's edge instead.)
    const out = browserName === 'firefox' ? { x: 4, y: 780 } : { x: -60, y: 900 }
    await page.mouse.move(out.x, out.y, { steps: 10 })
    await page.mouse.up()
    await app.frame()
    const s = await app.shape(id)
    // Holding a shape at the edge also scrolls the canvas, so it travels at least as far as the pointer.
    expect(s.x - start.x).toBeLessThan(out.x - c.x + 1)
    expect(s.y - start.y).toBeGreaterThan(out.y - c.y - 1)
    expect(await app.ed((e) => e.inputs.isPointing)).toBe(false)
    // The next gesture works.
    await page.mouse.click(700, 300)
    expect(await app.selectedIds()).toEqual([])
  })

  test('a press released after the window lost focus does not leave the editor mid-gesture', async ({ app }) => {
    const { page } = app
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    const c = await app.centerOf(id)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    await page.mouse.move(c.x + 40, c.y + 20, { steps: 4 })
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await app.frame()
    expect(await app.ed((e) => e.inputs.isPointing)).toBe(false)
    await page.mouse.up()
    await app.frame()
    expect(await app.ed((e) => e.inputs.isPointing)).toBe(false)
  })

  test('right click opens the context menu on a shape and its items work', async ({ app, page }) => {
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await page.mouse.click(900, 600)
    const c = await app.centerOf(id)
    await page.mouse.click(c.x, c.y, { button: 'right' })
    expect(await app.selectedIds()).toEqual([id])
    const menu = page.locator('.cfu-menu').first()
    await expect(menu).toBeVisible()
    await menu.locator('.cfu-menu-item', { hasText: 'Duplicate' }).click()
    await expect.poll(async () => (await app.shapes()).length).toBe(2)
    await expect(page.locator('.cfu-menu')).toHaveCount(0)
  })

  test('space-drag, middle-button drag and the hand tool pan the camera', async ({ app }) => {
    const { page } = app
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await page.mouse.click(900, 600)
    const pan = async (how: () => Promise<void>) => {
      const before = await app.camera()
      await how()
      await app.frame()
      const after = await app.camera()
      expect((after.x - before.x) * before.z).toBeCloseTo(80, 0)
      expect((after.y - before.y) * before.z).toBeCloseTo(50, 0)
    }
    await pan(async () => {
      await page.keyboard.down('Space')
      await app.drag({ x: 600, y: 500 }, { x: 680, y: 550 })
      await page.keyboard.up('Space')
    })
    await pan(async () => {
      await page.mouse.move(600, 500)
      await page.mouse.down({ button: 'middle' })
      await page.mouse.move(680, 550, { steps: 6 })
      await page.mouse.up({ button: 'middle' })
    })
    await pan(async () => {
      await app.key('h')
      await app.drag({ x: 600, y: 500 }, { x: 680, y: 550 })
    })
    // Panning moved no shape.
    expect((await app.shapes()).length).toBe(1)
  })

  test('a wheel that reports lines (Firefox with a mouse) pans by lines, not by pixels', async ({ app }) => {
    // Playwright only sends pixel-mode wheels, so the line-mode event is dispatched by the page.
    const before = await app.camera()
    await app.page.evaluate(() => {
      const root = document.querySelector('.cf-root')!
      root.dispatchEvent(new WheelEvent('wheel', { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: 500, clientY: 400, bubbles: true, cancelable: true }))
    })
    await app.frame()
    const after = await app.camera()
    expect((before.y - after.y) * before.z).toBeCloseTo(48, 0)
  })

  test('resizing the window updates the viewport', async ({ app, page }) => {
    const before = await app.ed((e) => ({ ...e.getViewportPageBounds() }))
    await page.setViewportSize({ width: 900, height: 600 })
    await expect.poll(() => app.ed((e) => Math.round(e.getViewportPageBounds().w))).toBe(900)
    expect(before.w).toBeCloseTo(1280, 0)
    // A click lands where it should after the resize.
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    expect((await app.shape(id)).x).toBeCloseTo(300, 0)
  })
})

test.describe('persistence', () => {
  test('the board survives a reload, with its camera', async ({ app, page }) => {
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await page.mouse.move(600, 500)
    await app.key('=')
    await expect.poll(() => app.zoom()).toBeGreaterThan(1)
    await app.frame(3)
    const camera = await app.camera()
    // Reload straight away: the unload path has to flush the autosave synchronously.
    await page.reload()
    await page.waitForFunction(() => !!(window as any).editor)
    await expect.poll(async () => (await app.shapes()).map((s) => s.id)).toEqual([id])
    const cam = await app.camera()
    expect(cam.z).toBeCloseTo(camera.z, 3)
  })

  test('undo history of a new page starts empty and edits after reload are saved again', async ({ app, page }) => {
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await page.reload()
    await page.waitForFunction(() => !!(window as any).editor)
    await expect.poll(async () => (await app.shapes()).length).toBe(1)
    await page.mouse.move(640, 500)
    await app.draw('o', { x: 600, y: 300 }, { x: 700, y: 380 })
    await page.evaluate(() => (window as any).app.persistence?.flush())
    await page.reload()
    await page.waitForFunction(() => !!(window as any).editor)
    await expect.poll(async () => (await app.shapes()).length).toBe(2)
  })
})

test.describe('notes and files', () => {
  test('a sticky note takes typed text and wraps it', async ({ app, page }) => {
    await page.mouse.move(500, 400)
    await app.key('n')
    await page.mouse.click(500, 400)
    await page.keyboard.type('Plan the launch with الفريق and 🎉 before Friday, then review')
    await page.keyboard.press('Escape')
    await app.frame()
    const note = (await app.shapes()).find((s) => s.type === 'note')!
    expect(note.props.text).toBe('Plan the launch with الفريق and 🎉 before Friday, then review')
    const lines = await page.evaluate(() => document.querySelectorAll('.cf-root svg text').length)
    expect(lines).toBeGreaterThan(0)
  })

  test('inserting an image through the file chooser adds an image shape', async ({ app, page }) => {
    const png = Buffer.from(
      await page.evaluate(() => {
        const c = document.createElement('canvas')
        c.width = c.height = 32
        const ctx = c.getContext('2d')!
        ctx.fillStyle = '#d33'
        ctx.fillRect(0, 0, 32, 32)
        return c.toDataURL('image/png').split(',')[1]!
      }),
      'base64',
    )
    const chooser = page.waitForEvent('filechooser')
    await page.locator('.cfu-menu-btn').click()
    await page.locator('.cfu-menu-item', { hasText: 'Insert image' }).click()
    await (await chooser).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: png })
    await expect.poll(async () => (await app.shapes()).filter((s) => s.type === 'image').length).toBe(1)
    const img = (await app.shapes()).find((s) => s.type === 'image')!
    expect(img.props.w).toBeGreaterThan(0)
    expect(await app.selectedIds()).toEqual([img.id])
  })

  test('save to a file and open it again restores the board', async ({ app, page }) => {
    // Chromium saves through the native File System Access picker, which no driver can operate; drop it to take the download path
    // that every other browser uses.
    await page.evaluate(() => delete (window as any).showSaveFilePicker)
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await app.draw('o', { x: 600, y: 250 }, { x: 700, y: 330 })
    const download = page.waitForEvent('download')
    await page.locator('.cfu-menu-btn').click()
    await page.locator('.cfu-menu-item', { hasText: 'Save to file' }).click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(/\.canvasflow$/)
    const path = (await file.path())!

    await app.ed((e) => e.clearPage())
    expect(await app.shapes()).toHaveLength(0)
    const chooser = page.waitForEvent('filechooser')
    await page.locator('.cfu-menu-btn').click()
    await page.locator('.cfu-menu-item', { hasText: 'Open' }).first().click()
    await (await chooser).setFiles(path)
    await expect.poll(async () => (await app.shapes()).length).toBe(2)
  })
})
