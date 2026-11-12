import { expect, test } from './fixtures'

test.describe('shapes: draw, move, resize, rotate, undo', () => {
  test('rectangle tool draws by dragging; select, move, resize, rotate, undo and redo', async ({ app }) => {
    const id = await app.draw('r', { x: 300, y: 250 }, { x: 500, y: 370 })
    let s = await app.shape(id)
    expect(s.type).toBe('geo')
    expect(s.props.geo).toBe('rectangle')
    expect(s.props.w).toBeCloseTo(200, 0)
    expect(s.props.h).toBeCloseTo(120, 0)
    // The tool hands back to select with the new shape selected.
    expect(await app.toolId()).toBe('select')
    expect(await app.selectedIds()).toEqual([id])

    // Deselect on empty canvas, then select by clicking inside.
    await app.page.mouse.click(900, 600)
    expect(await app.selectedIds()).toEqual([])
    await app.page.mouse.click(400, 310)
    expect(await app.selectedIds()).toEqual([id])

    // Move.
    const start = await app.shape(id)
    await app.drag({ x: 400, y: 310 }, { x: 520, y: 360 })
    s = await app.shape(id)
    expect(s.x - start.x).toBeCloseTo(120, 0)
    expect(s.y - start.y).toBeCloseTo(50, 0)

    // Resize from the bottom-right handle.
    const moved = s
    const br = await app.handle('bottom_right')
    await app.drag(br, { x: br.x + 60, y: br.y + 40 })
    s = await app.shape(id)
    expect(s.props.w).toBeCloseTo(moved.props.w + 60, 0)
    expect(s.props.h).toBeCloseTo(moved.props.h + 40, 0)
    expect(s.x).toBeCloseTo(moved.x, 0)

    // Rotate: drag the rotate handle to the right of the center, a quarter turn clockwise.
    const resized = s
    const rot = await app.handle('rotate')
    const c = await app.centerOf(id)
    await app.drag(rot, { x: c.x + 200, y: c.y })
    s = await app.shape(id)
    expect(s.rotation).toBeGreaterThan(Math.PI / 2 - 0.35)
    expect(s.rotation).toBeLessThan(Math.PI / 2 + 0.35)
    // Rotating around the center keeps the center where it was.
    const c2 = await app.centerOf(id)
    expect(c2.x).toBeCloseTo(c.x, 0)
    expect(c2.y).toBeCloseTo(c.y, 0)

    // Undo walks back one gesture at a time, redo walks forward.
    await app.mod('z')
    expect((await app.shape(id)).rotation).toBeCloseTo(0, 5)
    await app.mod('z')
    s = await app.shape(id)
    expect(s.props.w).toBeCloseTo(moved.props.w, 0)
    await app.mod('z')
    expect((await app.shape(id)).x).toBeCloseTo(start.x, 0)
    await app.mod('z', ['Shift'])
    expect((await app.shape(id)).x).toBeCloseTo(moved.x, 0)
    await app.mod('z', ['Shift'])
    await app.mod('z', ['Shift'])
    s = await app.shape(id)
    expect(s.props.w).toBeCloseTo(resized.props.w, 0)
    expect(s.rotation).toBeGreaterThan(Math.PI / 2 - 0.35)
  })
})
