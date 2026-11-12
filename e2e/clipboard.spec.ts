import { expect, test } from './fixtures'

test.describe('clipboard', () => {
  test.beforeEach(async ({ context, browserName }) => {
    // Only Chromium can be granted clipboard access up front; Firefox and WebKit refuse the permission names.
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  })

  test('copy and paste with the keyboard duplicates the selection in the page', async ({ app }) => {
    const a = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await app.page.mouse.move(700, 500)
    await app.mod('c')
    await app.mod('v')
    await expect.poll(async () => (await app.shapes()).length).toBe(2)
    const shapes = await app.shapes()
    const copy = shapes.find((s) => s.id !== a)!
    expect(copy.type).toBe('geo')
    expect(copy.props.w).toBeCloseTo(120, 0)
    // The pasted copy is the selection.
    expect(await app.selectedIds()).toEqual([copy.id])
    // Pasting twice gives a third.
    await app.mod('v')
    await expect.poll(async () => (await app.shapes()).length).toBe(3)
    // One undo per paste.
    await app.mod('z')
    expect(await app.shapes()).toHaveLength(2)
  })

  test('cut removes the selection and paste brings it back', async ({ app }) => {
    const a = await app.draw('o', { x: 300, y: 250 }, { x: 420, y: 330 })
    await app.page.mouse.move(700, 500)
    await app.mod('x')
    await expect.poll(async () => (await app.shapes()).length).toBe(0)
    await app.mod('v')
    await expect.poll(async () => (await app.shapes()).length).toBe(1)
    const s = (await app.shapes())[0]!
    expect(s.props.geo).toBe('ellipse')
    expect(s.id).not.toBe(a)
  })

  test('the Paste action (async clipboard) never throws and falls back to the in-app clipboard', async ({ app }) => {
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    // `editor.copy()` fills the in-app clipboard and tries the system one; the paste action reads the system one and,
    // where the browser refuses, uses the in-app one. Both outcomes paste exactly one copy.
    await app.ed((e) => e.copy())
    await app.ed((e) => e.actions.run('paste'))
    await expect.poll(async () => (await app.shapes()).length).toBe(2)
    const permitted = await app.page.evaluate(async () => {
      try {
        await navigator.clipboard.readText()
        return true
      } catch {
        return false
      }
    })
    // Chromium was granted access; Firefox and WebKit deny it to a script without a user gesture.
    if (app.browserName === 'chromium') expect(permitted).toBe(true)
  })

  test('pasting text from the system clipboard makes a text shape', async ({ app }) => {
    const { page } = app
    // Put real text on the system clipboard the way a person would: copy it out of another field. (A synthetic ClipboardEvent
    // would not do: Firefox ignores the `clipboardData` it is built with.)
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.id = 'clip-source'
      input.value = 'héllo from outside'
      document.body.appendChild(input)
      input.focus()
      input.select()
    })
    await page.keyboard.press(`${app.modKey}+c`)
    await page.evaluate(() => document.getElementById('clip-source')!.remove())
    await page.mouse.move(640, 500)
    await app.mod('v')
    await expect.poll(async () => (await app.shapes()).length).toBe(1)
    const s = (await app.shapes())[0]!
    expect(s.type).toBe('text')
    expect(s.props.text).toBe('héllo from outside')
  })

  test('copy while editing text stays with the text field', async ({ app }) => {
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await app.page.mouse.move(700, 500)
    await app.key('t')
    await app.page.mouse.click(600, 500)
    await app.page.keyboard.type('abc')
    await expect(app.page.locator('.cf-text-editor textarea')).toHaveValue('abc')
    await app.page.keyboard.press(`${app.modKey}+a`)
    await app.page.keyboard.press(`${app.modKey}+c`)
    await app.page.keyboard.press(`${app.modKey}+v`)
    await app.frame()
    // Select-all and copy-paste happened inside the textarea: no second rectangle was pasted.
    expect((await app.shapes()).filter((s) => s.type === 'geo')).toHaveLength(1)
    await expect(app.page.locator('.cf-text-editor textarea')).toHaveValue('abc')
  })
})
