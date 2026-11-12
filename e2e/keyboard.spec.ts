import { expect, test } from './fixtures'

test.describe('keyboard', () => {
  test('every tool shortcut in the action registry switches to its tool', async ({ app }) => {
    const tools = await app.ed((e) =>
      e.actions
        .all()
        .filter((a: any) => a.id.startsWith('tool.') && a.kbd && !['tool.image', 'tool.embed'].includes(a.id) && e.actions.isEnabled(a.id))
        .map((a: any) => ({ id: a.id.slice(5), kbd: a.kbd as string })),
    )
    expect(tools.length).toBeGreaterThan(10)
    for (const t of tools) {
      for (const combo of t.kbd.split(',')) {
        await app.key('v')
        await app.key(combo.split('+').map((p: string) => (p.length > 1 ? p[0]!.toUpperCase() + p.slice(1) : p)).join('+'))
        expect(await app.toolId(), `${combo} -> ${t.id}`).toBe(t.id)
      }
    }
  })

  test('select all, delete, duplicate, nudge', async ({ app }) => {
    const a = await app.draw('r', { x: 250, y: 250 }, { x: 350, y: 330 })
    const b = await app.draw('o', { x: 500, y: 250 }, { x: 600, y: 330 })
    await app.page.mouse.click(900, 650)
    expect(await app.selectedIds()).toEqual([])

    await app.mod('a')
    expect((await app.selectedIds()).sort()).toEqual([a, b].sort())

    // Duplicate: copies of both are selected, originals stay.
    await app.mod('d')
    await app.frame()
    expect(await app.shapes()).toHaveLength(4)
    const sel = await app.selectedIds()
    expect(sel).toHaveLength(2)
    expect(sel).not.toContain(a)

    // Nudge the selected copies: 1 px, then Shift = 10 px.
    const before = await app.shape(sel[0]!)
    await app.key('ArrowRight')
    await app.key('ArrowDown')
    await app.key('Shift+ArrowRight')
    const after = await app.shape(sel[0]!)
    expect(after.x - before.x).toBeCloseTo(11, 5)
    expect(after.y - before.y).toBeCloseTo(1, 5)

    // Delete removes the selection only.
    await app.key('Delete')
    const left = (await app.shapes()).map((s) => s.id).sort()
    expect(left).toEqual([a, b].sort())
    await app.mod('a')
    await app.key('Backspace')
    expect(await app.shapes()).toHaveLength(0)
    await app.mod('z')
    expect(await app.shapes()).toHaveLength(2)
  })

  test('Escape peels one layer at a time: menu, then tool, then selection', async ({ app }) => {
    const { page } = app
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    expect(await app.selectedIds()).toEqual([id])

    await page.locator('.cfu-menu-btn').click()
    await expect(page.locator('.cfu-menu').first()).toBeVisible()
    await app.key('Escape')
    await expect(page.locator('.cfu-menu')).toHaveCount(0)
    // Only the menu went away.
    expect(await app.selectedIds()).toEqual([id])

    // A tool in the middle of nothing: Escape goes back to select, selection untouched.
    await page.mouse.move(700, 500)
    await app.key('o')
    expect(await app.toolId()).toBe('ellipse')
    await app.key('Escape')
    expect(await app.toolId()).toBe('select')

    // Then the selection.
    await app.key('Escape')
    expect(await app.selectedIds()).toEqual([])
  })

  test('Escape cancels a drag in progress and restores the shape', async ({ app }) => {
    const { page } = app
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    const start = await app.shape(id)
    const c = await app.centerOf(id)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    await page.mouse.move(c.x + 150, c.y + 80, { steps: 6 })
    expect((await app.shape(id)).x).toBeGreaterThan(start.x + 100)
    await app.key('Escape')
    await page.mouse.up()
    await app.frame()
    const s = await app.shape(id)
    expect(s.x).toBeCloseTo(start.x, 5)
    expect(s.y).toBeCloseTo(start.y, 5)
    expect(await app.ed((e) => e.inputs.isPointing)).toBe(false)
  })

  test('every shortcut in the action registry fires its action from a real key press', async ({ app }) => {
    const { page } = app
    const KEYS: Record<string, string> = { arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', delete: 'Delete', backspace: 'Backspace', enter: 'Enter', tab: 'Tab', escape: 'Escape', mod: app.modKey, alt: 'Alt', shift: 'Shift', ctrl: 'Control', meta: 'Meta' }
    // With Shift held, a real keyboard types "}" for the "]" key; Playwright would send "]" with the Shift flag, which no person
    // can type. Name the physical key instead so the event looks like the real one (key "}", code BracketRight).
    const CODES: Record<string, string> = { '[': 'BracketLeft', ']': 'BracketRight', "'": 'Quote', '.': 'Period', ',': 'Comma', '/': 'Slash', '=': 'Equal', '-': 'Minus' }
    const press = (combo: string) => {
      const parts = combo.split('+')
      const shifted = parts.includes('shift')
      return page.keyboard.press(parts.map((p) => (shifted && CODES[p] ? CODES[p] : (KEYS[p] ?? p))).join('+'))
    }
    const seed = async () => {
      await app.ed((e) => {
        e.clearPage()
        e.createShapes([0, 1, 2].map((i) => ({ type: 'geo', x: i * 200, y: 100 + i * 20, props: { geo: 'rectangle', w: 100, h: 60 } })))
        e.setCamera({ x: 100, y: 100, z: 1 }, { animate: false })
        e.setTool('select')
        e.selectAll()
      })
      await page.mouse.move(640, 500)
    }
    const actions = await app.ed((e) =>
      e.actions
        .all()
        .filter((a: any) => a.kbd && !a.id.startsWith('tool.') && !['select-all', 'clear-page'].includes(a.id))
        .map((a: any) => ({ id: a.id as string, combos: (a.kbd as string).split(/,(?!$)/) })),
    )
    expect(actions.length).toBeGreaterThan(40)
    const missed: string[] = []
    for (const a of actions) {
      for (const combo of a.combos) {
        await seed()
        await app.ed((e) => {
          ;(window as any).__fired = []
          e.on('action', ({ id }: { id: string }) => (window as any).__fired.push(id))
        })
        // The shortcut may be unavailable in this state (nothing to ungroup, nothing to redo): the registry says so.
        const enabled = await app.ed((e, id: string) => e.actions.isEnabled(id), a.id)
        await press(combo)
        const fired: string[] = await page.evaluate(() => (window as any).__fired)
        if (enabled && !fired.includes(a.id)) missed.push(`${a.id} (${combo})`)
        await app.key('Escape')
      }
    }
    expect(missed).toEqual([])
  })
  test('after a click on a tool button and a drag on the canvas, the canvas has the keyboard back', async ({ app }) => {
    const { page } = app
    // Real clicks leave focus on the button (Chromium, and Playwright in every engine): its arrows, Enter and Space are the button's.
    await page.locator('.cfu-tool[data-tool="rectangle"]').click()
    await app.drag({ x: 300, y: 300 }, { x: 420, y: 380 })
    await app.frame()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('cf-root'))).toBe(true)
    const [shape] = await app.shapes()
    await app.key('ArrowRight')
    await app.key('Shift+ArrowDown')
    await app.frame()
    const after = await app.shape(shape!.id)
    expect(after.x - shape!.x).toBeCloseTo(1, 5)
    expect(after.y - shape!.y).toBeCloseTo(10, 5)
  })

  test('a keyboard press on the style panel that empties the selection leaves focus on the canvas, so shortcuts still work', async ({ app }) => {
    const { page } = app
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    const del = page.locator('.cfu-style-panel [data-act="delete"]')
    await del.focus()
    await app.key('Enter')
    await app.frame(3)
    expect(await app.shapes()).toHaveLength(0)
    await expect(page.locator('.cfu-style-panel')).toBeHidden()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('cf-root'))).toBe(true)
    // Undo from the keyboard right away: the page body would not hear it with the pointer elsewhere.
    await page.mouse.move(5, 5)
    await app.mod('z')
    expect((await app.shapes()).map((s) => s.id)).toEqual([id])
  })
})
