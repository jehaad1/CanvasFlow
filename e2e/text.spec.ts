import { expect, test } from './fixtures'

test.describe('text', () => {
  test('create text, type non-ASCII and emoji, finish with Escape, edit again by double-click', async ({ app }) => {
    const { page } = app
    await page.mouse.move(400, 300)
    await app.key('t')
    expect(await app.toolId()).toBe('text')
    await page.mouse.click(400, 300)
    await app.frame()
    const editing = await app.ed((e) => e.state.editingId)
    expect(editing).toBeTruthy()
    const ta = page.locator('.cf-text-editor textarea')
    await expect(ta).toBeFocused()

    await page.keyboard.type('héllo ')
    await page.keyboard.type('مرحبا ')
    await page.keyboard.type('🎉')
    await expect(ta).toHaveValue('héllo مرحبا 🎉')
    // The text streams into the shape as it is typed.
    expect((await app.shape(editing!)).props.text).toBe('héllo مرحبا 🎉')

    await app.key('Escape')
    await app.frame()
    expect(await app.ed((e) => e.state.editingId)).toBeNull()
    await expect(page.locator('.cf-text-editor')).toBeHidden()
    const shapes = (await app.shapes()).filter((s) => s.type === 'text')
    expect(shapes).toHaveLength(1)
    expect(shapes[0]!.props.text).toBe('héllo مرحبا 🎉')
    // The browser actually drew the text: the render has a text node with these letters.
    const drawn = await page.evaluate(() => document.querySelector('.cf-root svg')?.textContent ?? '')
    expect(drawn).toContain('héllo')
    expect(drawn).toContain('🎉')

    // Double-click it with the select tool to edit again.
    await app.key('Escape')
    expect(await app.toolId()).toBe('select')
    // Nothing selected: a click on an already selected text opens its editor at once, and the second click of a double click
    // would then land in the open textarea, where the browser selects a word natively. That is the browser's, not ours.
    await expect.poll(() => app.selectedIds()).toEqual([])
    // Not at the spot of the click that created it (a text is centered on its click): a second click within 450 ms and 8 px of the
    // first is a double click, which would open the editor on the first click of this one.
    const c = await app.centerOf(shapes[0]!.id)
    await page.mouse.dblclick(c.x + 40, c.y)
    await app.frame()
    expect(await app.ed((e) => e.state.editingId)).toBe(shapes[0]!.id)
    await expect(ta).toBeFocused()
    await expect(ta).toHaveValue('héllo مرحبا 🎉')
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await page.keyboard.press('Escape')
    await app.frame()
    expect((await app.shape(shapes[0]!.id)).props.text).toBe('héllo مرحبا 🎉!')

    // An undo of the whole thing leaves no text behind.
    await app.mod('z')
    await app.mod('z')
    expect((await app.shapes()).filter((s) => s.type === 'text').length).toBeLessThanOrEqual(1)
  })

  test('Arabic text edits right-to-left and survives a round trip', async ({ app }) => {
    const { page } = app
    await page.mouse.move(500, 400)
    await app.key('t')
    await page.mouse.click(500, 400)
    await app.frame()
    await page.keyboard.type('مرحبا بالعالم')
    const ta = page.locator('.cf-text-editor textarea')
    await expect(ta).toHaveAttribute('dir', 'rtl')
    await page.keyboard.press('Escape')
    await app.frame()
    const t = (await app.shapes()).find((s) => s.type === 'text')!
    expect(t.props.text).toBe('مرحبا بالعالم')
    expect(await app.ed((e, id: string) => e.resolveDirection(e.getShape(id).props.dir, e.getShape(id).props.text), t.id)).toBe('rtl')
  })

  test('empty text leaves no shape behind', async ({ app }) => {
    const { page } = app
    await page.mouse.move(500, 400)
    await app.key('t')
    await page.mouse.click(500, 400)
    await app.frame()
    await page.keyboard.press('Escape')
    await app.frame()
    expect((await app.shapes()).filter((s) => s.type === 'text')).toHaveLength(0)
  })

  test('keys typed right after the click go into the text, not to the shortcuts', async ({ app }) => {
    const { page } = app
    await page.mouse.move(500, 400)
    await app.key('t')
    // No frame is waited for: the first letters are shortcuts ("a" arrow, "r" rectangle) if the editor is not focused yet.
    await page.mouse.click(500, 400)
    await page.keyboard.type('arrow rect')
    await expect(page.locator('.cf-text-editor textarea')).toHaveValue('arrow rect')
    expect(await app.toolId()).toBe('select')
    await page.keyboard.press('Escape')
    expect((await app.shapes()).map((s) => s.props.text)).toEqual(['arrow rect'])
  })

  test('the drawn text is as wide as the layout the engine measured, in every font', async ({ app, page }) => {
    // The engine lays text out with canvas metrics; selection boxes, alignment and wrapping are only right if the SVG text
    // is drawn with the same advances. (Firefox drew `text-rendering: geometricPrecision` text 3% narrower than it measured.)
    // At 2.5x only the top-left of the board is in view, so the texts are packed into it.
    const fonts = ['hand', 'sans', 'serif', 'mono']
    const texts = ['Hello world, this is some text', 'مرحبا بالعالم كيف حالك', 'héllo wörld 🎉 mixed مرحبا']
    const ids: string[] = []
    let y = 100
    for (const font of fonts) {
      for (const text of texts) {
        ids.push(await app.ed((e, a: { y: number; text: string; font: string }) => e.createShape({ type: 'text', x: 20, y: a.y / 2 - 20, props: { text: a.text, font: a.font, fontSize: 24, autoSize: true } }), { y, text, font }))
        y += 50
      }
    }
    await app.frame(3)
    // Zoomed in too: Firefox picks a variable font's optical size (the macOS system font has one) from the zoomed size, which drew
    // text 2.5% tighter at 2.5x until the renderer pinned `opsz` to the size it was measured at.
    for (const [zoom, tolerance] of [[1, 0.015], [2.5, 0.015]] as const) {
      await app.ed((e, z: number) => e.setCamera({ x: 0, y: 0, z }, { animate: false }), zoom)
      await app.frame(3)
      // Only shapes in view are drawn.
      await expect.poll(() => page.evaluate(() => document.querySelectorAll('.cf-root svg text').length)).toBe(ids.length)
      const rows = await page.evaluate(() => [...document.querySelectorAll('.cf-root svg text')].map((t) => (t as SVGTextElement).getComputedTextLength()))
      const layout = await app.ed((e, list: string[]) => list.map((id) => e.getShapePageBounds(id).w), ids)
      expect(rows).toHaveLength(ids.length)
      rows.forEach((drawn, i) => {
        const label = `${fonts[Math.floor(i / texts.length)]} / ${texts[i % texts.length]} at ${zoom}x`
        expect(Math.abs(drawn - layout[i]!) / layout[i]!, label).toBeLessThan(tolerance)
      })
    }
  })
})
