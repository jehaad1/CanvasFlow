import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import type { App } from './fixtures'

const COUNT = 300

/** A board of `COUNT` shapes with the layers panel open and nothing selected. */
async function openLayers(app: App) {
  await app.ed((e, n: number) => {
    e.batch(() => {
      e.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 20) * 60, y: Math.floor(i / 20) * 50, props: { w: 48, h: 36 } })))
    })
    e.selectNone()
  }, COUNT)
  await app.frame(3)
  await app.page.keyboard.press('Alt+l')
  await expect(app.page.locator('.cfu-layers')).toBeVisible()
  await app.frame(3)
}

/** Shape ids as the panel lists them: top-most first. */
const topIds = (app: App): Promise<string[]> => app.ed((e) => e.getSortedChildren(e.currentPageId).slice().reverse().map((s: any) => s.id))

const rowSel = (id: string) => `.cfu-layer[data-id="${id}"]`
const active = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-id') ?? null)
const activePos = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-posinset') ?? null)
const scrollList = (page: Page, y: number) => page.locator('.cfu-layers-list').evaluate((el, v) => (el.scrollTop = v), y)
/** Positions of the rows in the window (the row kept alive for a drag or rename, parked at its place, is not one of them). */
const builtPositions = (page: Page) =>
  page.locator('.cfu-layer').evaluateAll((els) => els.filter((x) => !x.classList.contains('cfu-dragging') && !x.querySelector('input')).map((x) => Number(x.getAttribute('aria-posinset'))))

/** The built row nearest the middle of the list, as client coordinates. */
async function middleRow(page: Page) {
  return page.locator('.cfu-layers-list').evaluate((list) => {
    const lr = list.getBoundingClientRect()
    const mid = (lr.top + lr.bottom) / 2
    let best: { id: string; top: number; height: number; x: number; pos: number } | null = null
    for (const r of Array.from(list.querySelectorAll<HTMLElement>('.cfu-layer'))) {
      const b = r.getBoundingClientRect()
      if (!best || Math.abs(b.top + b.height / 2 - mid) < Math.abs(best.top + best.height / 2 - mid)) {
        best = { id: r.dataset.id!, top: b.top, height: b.height, x: b.left + 90, pos: Number(r.getAttribute('aria-posinset')) }
      }
    }
    return best!
  })
}

async function expectDragClean(page: Page) {
  await expect(page.locator('.cfu-dragging')).toHaveCount(0)
  await expect(page.locator('.cfu-drop-before, .cfu-drop-after, .cfu-drop-into')).toHaveCount(0)
}

test.describe('layers panel on a long list', () => {
  test('a row dragged while the list scrolls under it survives the rebuild and lands where it was dropped', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    const src = ids[0]!
    const name = await page.locator(`${rowSel(src)} .cfu-layer-name`).boundingBox()
    await page.mouse.move(name!.x + 10, name!.y + 8)
    await page.mouse.down()
    await page.mouse.move(name!.x + 30, name!.y + 50, { steps: 6 })
    await expect(page.locator(`${rowSel(src)}.cfu-dragging`)).toHaveCount(1)
    // The wheel (or a scrolled-in view) moves the window far from the dragged row: the rows around the new place are built.
    await scrollList(page, 3000)
    await expect.poll(() => builtPositions(page).then((p) => Math.min(...p))).toBeGreaterThan(50)
    // The row being dragged is still in the list, still marked, so its drag can end.
    await expect(page.locator(`${rowSel(src)}.cfu-dragging`)).toHaveCount(1)
    const target = await middleRow(page)
    await page.mouse.move(target.x, target.top + target.height * 0.2, { steps: 8 })
    await expect(page.locator(`${rowSel(target.id)}.cfu-drop-before`)).toHaveCount(1)
    await page.mouse.up()
    await app.frame(3)
    await expectDragClean(page)
    // Dropped on the upper half: the dragged layer is now the one just above the target.
    const after = await topIds(app)
    expect(after.indexOf(src)).toBe(after.indexOf(target.id) - 1)
    expect(after).toHaveLength(COUNT)
    // The dragged row is back among the rows: one of each.
    await expect(page.locator(rowSel(src))).toHaveCount(1)
  })

  for (const dir of ['down', 'up'] as const) {
    test(`holding a dragged row near the ${dir === 'down' ? 'bottom' : 'top'} edge scrolls the list to rows that were not built`, async ({ app }) => {
      const { page } = app
      await openLayers(app)
      const ids = await topIds(app)
      const list = page.locator('.cfu-layers-list')
      if (dir === 'up') {
        await page.locator(rowSel(ids[0]!)).focus()
        await page.keyboard.press('End')
        await expect.poll(() => activePos(page)).toBe(String(COUNT))
      }
      const src = dir === 'down' ? ids[0]! : ids[COUNT - 1]!
      const name = await page.locator(`${rowSel(src)} .cfu-layer-name`).boundingBox()
      const lr = (await list.boundingBox())!
      await page.mouse.move(name!.x + 10, name!.y + 8)
      await page.mouse.down()
      await page.mouse.move(name!.x + 30, name!.y + (dir === 'down' ? 40 : -40), { steps: 6 })
      const edgeY = dir === 'down' ? lr.y + lr.height - 6 : lr.y + 6
      await page.mouse.move(name!.x + 30, edgeY, { steps: 6 })
      // Resting near the edge keeps scrolling; a little movement is all a browser sends between frames.
      const start = await list.evaluate((el) => el.scrollTop)
      await expect
        .poll(
          async () => {
            await page.mouse.move(name!.x + 31, edgeY)
            await page.mouse.move(name!.x + 30, edgeY)
            return list.evaluate((el) => el.scrollTop)
          },
          { timeout: 15_000 },
        )
        [dir === 'down' ? 'toBeGreaterThan' : 'toBeLessThan'](dir === 'down' ? start + 1500 : start - 1500)
      await expect(page.locator(`${rowSel(src)}.cfu-dragging`)).toHaveCount(1)
      // Back to the middle: scrolling stops, rows nobody built at the start can be dropped on.
      await page.mouse.move(name!.x + 30, lr.y + lr.height / 2, { steps: 8 })
      // Out of the edge zone the list stops: two frames apart it is where it was.
      await expect
        .poll(async () => {
          const a = await list.evaluate((el) => el.scrollTop)
          await app.frame(2)
          return a === (await list.evaluate((el) => el.scrollTop))
        })
        .toBe(true)
      const target = await middleRow(page)
      await page.mouse.move(target.x, target.top + target.height * 0.8, { steps: 4 })
      await expect(page.locator(`${rowSel(target.id)}.cfu-drop-after`)).toHaveCount(1)
      await page.mouse.up()
      await app.frame(3)
      await expectDragClean(page)
      const after = await topIds(app)
      // Dropped on the lower half: just below the target in the list.
      expect(after.indexOf(src)).toBe(after.indexOf(target.id) + 1)
      expect(Math.abs(after.indexOf(src) - ids.indexOf(src))).toBeGreaterThan(40)
    })
  }

  test('Delete on a focused row moves focus to the next row, the previous one at the end', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    await page.locator(rowSel(ids[0]!)).focus()
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
    expect(await active(page)).toBe(ids[4])
    await page.keyboard.press('Delete')
    await expect.poll(() => active(page)).toBe(ids[5])
    // Held down, it keeps eating the rows below it one by one.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Backspace')
      await expect.poll(() => active(page)).toBe(ids[6 + i])
    }
    expect(await app.ed((e) => e.getCurrentPageShapes().length)).toBe(COUNT - 7)
    // On the last row there is no next one: focus goes up.
    await page.keyboard.press('End')
    const last = ids[COUNT - 1]!
    await expect.poll(() => active(page)).toBe(last)
    await page.keyboard.press('Delete')
    await expect.poll(() => active(page)).toBe(ids[COUNT - 2])
    // The focus is not lost to the page body; the row can be used to go on.
    await page.keyboard.press('ArrowUp')
    expect(await active(page)).toBe(ids[COUNT - 3])
  })

  test('arrows held past the built rows, Home, End and the page keys keep focus on a visible row', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    const visible = () =>
      page.evaluate(() => {
        const a = document.activeElement as HTMLElement
        const l = document.querySelector('.cfu-layers-list')!.getBoundingClientRect()
        const b = a.getBoundingClientRect()
        return a.classList.contains('cfu-layer') && b.top >= l.top - 1 && b.bottom <= l.bottom + 1
      })
    await page.locator(rowSel(ids[0]!)).focus()
    for (let i = 0; i < 120; i++) await page.keyboard.press('ArrowDown')
    await expect.poll(() => active(page)).toBe(ids[120])
    expect(await visible()).toBe(true)
    expect(await page.locator('.cfu-layer').count()).toBeLessThan(150)
    await page.keyboard.press('PageDown')
    const afterPage = ids.indexOf((await active(page))!)
    expect(afterPage).toBeGreaterThan(120 + 10)
    expect(await visible()).toBe(true)
    await page.keyboard.press('PageUp')
    await expect.poll(() => active(page)).toBe(ids[120])
    for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowUp')
    await expect.poll(() => active(page)).toBe(ids[60])
    expect(await visible()).toBe(true)
    await page.keyboard.press('End')
    await expect.poll(() => active(page)).toBe(ids[COUNT - 1])
    expect(await visible()).toBe(true)
    await page.keyboard.press('PageDown')
    expect(await active(page)).toBe(ids[COUNT - 1])
    await page.keyboard.press('PageUp')
    expect(ids.indexOf((await active(page))!)).toBeLessThan(COUNT - 10)
    await page.keyboard.press('Home')
    await expect.poll(() => active(page)).toBe(ids[0])
    await page.keyboard.press('PageUp')
    expect(await active(page)).toBe(ids[0])
    expect(await visible()).toBe(true)
    // Past the first row nothing happens, and the rows still have the right place in the set.
    await page.keyboard.press('ArrowUp')
    expect(await active(page)).toBe(ids[0])
  })

  test('a rename survives scrolling its row out of the window and back', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    const id = ids[3]!
    await page.locator(`${rowSel(id)} .cfu-layer-name`).dblclick()
    const input = page.locator('.cfu-layer-input')
    await expect(input).toBeFocused()
    await page.keyboard.type('Header block')
    // Typing scrolls the caret into view a moment later (Firefox); let that finish before scrolling away on purpose.
    await app.frame(3)
    await scrollList(page, 4000)
    await expect.poll(() => builtPositions(page).then((p) => Math.min(...p))).toBeGreaterThan(100)
    // Nothing blank in the viewport, and the field kept its text and focus.
    const inView = await page.locator('.cfu-layers-list').evaluate((list) => {
      const l = list.getBoundingClientRect()
      return Array.from(list.querySelectorAll('.cfu-layer')).filter((r) => {
        const b = r.getBoundingClientRect()
        return b.bottom > l.top && b.top < l.bottom
      }).length
    })
    expect(inView).toBeGreaterThan(10)
    await expect(input).toHaveCount(1)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('Header block')
    await scrollList(page, 0)
    await expect.poll(() => builtPositions(page).then((p) => Math.min(...p))).toBe(1)
    await expect(input).toBeVisible()
    await expect(input).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => app.ed((e, i: string) => e.getShapeName(i), id)).toBe('Header block')
    await expect.poll(() => active(page)).toBe(id)
  })

  test('Enter on a rename whose row was scrolled away commits it and brings the row back', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    const id = ids[3]!
    await page.locator(rowSel(id)).focus()
    await page.keyboard.press('F2')
    await expect(page.locator('.cfu-layer-input')).toBeFocused()
    await page.keyboard.type('Far away')
    await app.frame(3)
    await scrollList(page, 6000)
    await expect.poll(() => builtPositions(page).then((p) => Math.min(...p))).toBeGreaterThan(150)
    await page.keyboard.press('Enter')
    await expect.poll(() => app.ed((e, i: string) => e.getShapeName(i), id)).toBe('Far away')
    await expect.poll(() => active(page)).toBe(id)
    const box = await page.locator(rowSel(id)).boundingBox()
    const lr = (await page.locator('.cfu-layers-list').boundingBox())!
    expect(box!.y).toBeGreaterThanOrEqual(lr.y - 1)
    expect(box!.y + box!.height).toBeLessThanOrEqual(lr.y + lr.height + 1)
    await expect(page.locator('.cfu-layer-input')).toHaveCount(0)
  })

  test('a selection across rows that were not built, and screen reader positions after scrolling', async ({ app }) => {
    const { page } = app
    await openLayers(app)
    const ids = await topIds(app)
    await page.locator(`${rowSel(ids[2]!)} .cfu-layer-name`).click()
    expect(await app.selectedIds()).toEqual([ids[2]])
    await scrollList(page, 5000)
    await expect.poll(() => builtPositions(page).then((p) => Math.min(...p))).toBeGreaterThan(100)
    const far = await middleRow(page)
    await page.keyboard.down('Shift')
    await page.mouse.click(far.x, far.top + far.height / 2)
    await page.keyboard.up('Shift')
    await expect.poll(() => app.selectedIds().then((s) => s.sort())).toEqual([ids[2]!, far.id].sort())
    await app.frame(3)
    // Every built row names its place in the whole list, and the selected ones say so.
    const rows = await page.locator('.cfu-layer').evaluateAll((els) => els.map((r) => ({ id: r.getAttribute('data-id'), pos: r.getAttribute('aria-posinset'), size: r.getAttribute('aria-setsize'), sel: r.getAttribute('aria-selected') })))
    expect(rows.length).toBeGreaterThan(10)
    for (const r of rows) {
      expect(r.pos, r.id!).toBe(String(ids.indexOf(r.id!) + 1))
      expect(r.size).toBe(String(COUNT))
      expect(r.sel).toBe(String(r.id === far.id))
    }
    // The spacers hide from assistive technology and the rows add up to the whole list.
    const heights = await page.locator('.cfu-layers-list').evaluate((list) => {
      const sp = Array.from(list.querySelectorAll<HTMLElement>('.cfu-layers-spacer'))
      return { hidden: sp.every((x) => x.getAttribute('aria-hidden') === 'true'), total: sp.reduce((a, x) => a + parseFloat(x.style.height), 0) + list.querySelectorAll('.cfu-layer').length * 30 }
    })
    expect(heights.hidden).toBe(true)
    expect(heights.total).toBe(COUNT * 30)
    // Scroll back: the first selection is still marked.
    await scrollList(page, 0)
    await expect(page.locator(`${rowSel(ids[2]!)}[aria-selected="true"]`)).toHaveCount(1)
  })
})
