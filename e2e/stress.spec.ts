import { expect, test } from './fixtures'

const COUNT = 2000

test.describe('stress', () => {
  test(`${COUNT} shapes: select all, drag them, zoom, pan, delete, undo`, async ({ app, browserName }) => {
    test.setTimeout(120_000)
    const { page } = app
    const t0 = Date.now()
    await app.ed((e, n: number) => {
      const cols = 50
      e.batch(() => {
        e.createShapes(
          Array.from({ length: n }, (_, i) => ({
            type: 'geo',
            x: (i % cols) * 60,
            y: Math.floor(i / cols) * 50,
            props: { geo: i % 3 === 0 ? 'ellipse' : 'rectangle', w: 48, h: 36 },
          })),
        )
      })
      e.zoomToFit({ animate: false })
    }, COUNT)
    await app.frame(3)
    const created = Date.now() - t0
    expect(await app.shapes()).toHaveLength(COUNT)

    await page.mouse.move(640, 500)
    await app.mod('a')
    expect(await app.selectedIds()).toHaveLength(COUNT)

    // Frame times while a real drag moves every shape.
    await page.evaluate(() => {
      const w = window as any
      w.__frames = []
      let last = performance.now()
      w.__rec = true
      const tick = (t: number) => {
        w.__frames.push(t - last)
        last = t
        if (w.__rec) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    // A shape in the middle of the selection: near its corners a drag would grab a resize handle instead of moving.
    const first = (await app.shapes())[Math.floor(COUNT / 2) + 25]!
    const grab = await app.centerOf(first.id)
    const dragStart = Date.now()
    await app.drag(grab, { x: grab.x + 120, y: grab.y + 80 }, { steps: 30 })
    await app.frame(3)
    const dragMs = Date.now() - dragStart
    const frames: number[] = await page.evaluate(() => {
      const w = window as any
      w.__rec = false
      return w.__frames
    })
    const sorted = [...frames].sort((a, b) => a - b)
    const p50 = sorted[Math.floor(sorted.length * 0.5)]!
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!
    console.log(`[${browserName}] ${COUNT} shapes: create ${created} ms, drag ${dragMs} ms for 30 moves, frame p50 ${p50.toFixed(1)} ms p95 ${p95.toFixed(1)} ms max ${sorted[sorted.length - 1]!.toFixed(1)} ms`)

    const moved = await app.shape(first.id)
    const zoom = await app.zoom()
    // The drag was 120 x 80 screen pixels at the fit zoom.
    expect(moved.x - first.x).toBeCloseTo(120 / zoom, 0)
    expect(moved.y - first.y).toBeCloseTo(80 / zoom, 0)
    expect(await app.shapes()).toHaveLength(COUNT)
    // Rough budget: a drag of 2,000 shapes must stay interactive, not freeze the page for seconds. Generous on purpose: three
    // browsers share the machine (and its other work), and the numbers above are the real measurement.
    expect(p95).toBeLessThan(1500)
    expect(dragMs).toBeLessThan(60_000)

    // Zoom and pan across the full board.
    await page.keyboard.down('Control')
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40)
    await page.keyboard.up('Control')
    await page.mouse.wheel(200, 100)
    await app.frame(3)
    expect(await app.zoom()).toBeGreaterThan(zoom)

    // Delete and undo restore everything in one step each.
    await app.key('Delete')
    expect(await app.shapes()).toHaveLength(0)
    await app.mod('z')
    expect(await app.shapes()).toHaveLength(COUNT)
    // The page still has a working renderer: something is drawn.
    expect(await page.evaluate(() => document.querySelectorAll('.cf-root svg path, .cf-root svg ellipse, .cf-root svg rect').length)).toBeGreaterThan(0)
  })

  test('the layers panel on 10,000 shapes builds only the rows in view and scrolls them in', async ({ app, browserName }) => {
    test.setTimeout(120_000)
    const { page } = app
    const COUNT_BIG = 10_000
    await app.ed((e, n: number) => {
      e.batch(() => {
        e.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 100) * 60, y: Math.floor(i / 100) * 50, props: { w: 48, h: 36 } })))
      })
      e.selectNone()
    }, COUNT_BIG)
    await app.frame(3)
    const t0 = Date.now()
    await page.keyboard.press('Alt+l')
    await expect(page.locator('.cfu-layers')).toBeVisible()
    await app.frame(2)
    const opened = Date.now() - t0
    const built = await page.locator('.cfu-layer').count()
    console.log(`[${browserName}] layers on ${COUNT_BIG} shapes: open ${opened} ms, ${built} rows built`)
    expect(built).toBeGreaterThan(5)
    expect(built).toBeLessThan(200)

    // Scrolling builds the rows that come into view; the first row built is where the scroller is.
    const list = page.locator('.cfu-layers-list')
    const rh = await page.locator('.cfu-layer').first().evaluate((el) => el.getBoundingClientRect().height)
    await list.evaluate((el, y) => (el.scrollTop = y), rh * 5000)
    await expect.poll(() => page.locator('.cfu-layer').evaluateAll((els) => els.map((x) => x.getAttribute('aria-posinset')).filter(Boolean).map(Number))).toContain(5001)
    expect(await page.locator('.cfu-layer').count()).toBeLessThan(200)

    // End jumps to the last layer (built on demand and focused), Home back to the first.
    await page.locator('.cfu-layer').first().focus()
    await page.keyboard.press('End')
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-posinset'))).toBe(String(COUNT_BIG))
    await page.keyboard.press('Home')
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-posinset'))).toBe('1')
    // Arrowing down past the built rows keeps focus on a layer, never on the page body.
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown')
    await app.frame(3)
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-posinset'))).toBe('41')

    // Back to the canvas (a click on empty space takes focus from the list).
    await page.mouse.click(5, 790)
    await app.frame(2)

    // A selection change on a big board is quick: it rebuilds a screenful of rows, not ten thousand.
    const sel = await app.ed((e) => {
      const t = performance.now()
      e.setSelectedIds([e.getCurrentPageShapes()[42].id])
      return performance.now() - t
    })
    await app.frame(3)
    await expect(page.locator('.cfu-layer.cfu-selected')).toHaveCount(1)
    expect(sel).toBeLessThan(500)
    const t1 = Date.now()
    await app.ed((e) => e.setSelectedIds([e.getCurrentPageShapes()[9000].id]))
    await app.frame(2)
    console.log(`[${browserName}] selection change with the panel open: ${Date.now() - t1} ms`)
    expect(Date.now() - t1).toBeLessThan(1500)
    expect(app.errors).toEqual([])
  })
})
