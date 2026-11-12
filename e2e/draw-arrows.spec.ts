import { expect, test } from './fixtures'

test.describe('freehand and arrows', () => {
  test('freehand stroke records the pointer path', async ({ app }) => {
    const pts = Array.from({ length: 40 }, (_, i) => ({ x: 300 + i * 10, y: 400 + Math.sin(i / 4) * 60 }))
    await app.page.mouse.move(pts[0]!.x, pts[0]!.y)
    await app.key('p')
    expect(await app.toolId()).toBe('draw')
    await app.page.mouse.down()
    for (const p of pts.slice(1)) await app.page.mouse.move(p.x, p.y, { steps: 2 })
    await app.page.mouse.up()
    await app.frame()
    const draws = (await app.shapes()).filter((s) => s.type === 'draw')
    expect(draws).toHaveLength(1)
    const d = draws[0]!
    expect(d.props.isComplete).toBe(true)
    expect(d.props.points.length).toBeGreaterThan(20)
    // The stroke spans roughly what the pointer covered (390 px wide, ~120 px tall).
    const b = await app.ed((e, id: string) => e.getShapePageBounds(id), d.id)
    expect(b.w).toBeGreaterThan(350)
    expect(b.w).toBeLessThan(430)
    expect(b.h).toBeGreaterThan(80)
    // It rendered something.
    const rendered = await app.page.evaluate(() => document.querySelectorAll('.cf-root svg path').length)
    expect(rendered).toBeGreaterThan(0)
    // The stroke is a single undo step.
    await app.mod('z')
    expect((await app.shapes()).filter((s) => s.type === 'draw')).toHaveLength(0)
  })

  test('an arrow binds both ends and follows a moved target', async ({ app }) => {
    const a = await app.draw('r', { x: 250, y: 250 }, { x: 400, y: 350 })
    const b = await app.draw('o', { x: 700, y: 450 }, { x: 850, y: 550 })
    const from = await app.centerOf(a)
    const to = await app.centerOf(b)
    await app.page.mouse.move(from.x, from.y)
    await app.key('a')
    expect(await app.toolId()).toBe('arrow')
    await app.drag(from, to, { steps: 12 })
    await app.frame()

    const arrows = (await app.shapes()).filter((s) => s.type === 'arrow')
    expect(arrows).toHaveLength(1)
    const arrow = arrows[0]!
    const binds = await app.ed((e, id: string) => {
      const x = e.getArrowBindings(id)
      return { start: x.start?.toId ?? null, end: x.end?.toId ?? null }
    }, arrow.id)
    expect(binds).toEqual({ start: a, end: b })

    // Where the arrow's far end sits, in page space.
    const endPage = () =>
      app.ed((e, id: string) => {
        const s = e.getShape(id)
        return e.localToPage(s, s.props.end)
      }, arrow.id)
    const before = await endPage()
    const bBefore = await app.shape(b)

    // Move the target shape (grab its edge-free interior away from the arrow end), then the arrow end follows it.
    await app.page.mouse.click(900, 700)
    const grab = { x: to.x + 40, y: to.y + 25 }
    await app.drag(grab, { x: grab.x + 60, y: grab.y - 120 })
    const bAfter = await app.shape(b)
    expect(bAfter.x - bBefore.x).toBeCloseTo(60, 0)
    expect(bAfter.y - bBefore.y).toBeCloseTo(-120, 0)

    const after = await endPage()
    // The end stays on the target's outline: it moved toward the target's new position.
    expect(after.x).toBeGreaterThan(before.x + 20)
    expect(after.y).toBeLessThan(before.y - 60)
    // ...and the bindings survived.
    const still = await app.ed((e, id: string) => {
      const x = e.getArrowBindings(id)
      return { start: x.start?.toId ?? null, end: x.end?.toId ?? null }
    }, arrow.id)
    expect(still).toEqual({ start: a, end: b })
  })
})
