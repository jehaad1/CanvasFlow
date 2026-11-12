import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { ArrowShape } from '../../src/core/shapes/ArrowShape'
import type { GeoShape } from '../../src/core/shapes/GeoShape'
import type { ShapeRecord } from '../../src/core/store/records'
import { exportToSvgString } from '../../src/core/render/export'
import { Box } from '../../src/core/math/box'
import { ARROWHEADS } from '../../src/core/styles'
import { migrateSnapshot } from '../../src/core/editor/migrations'

describe('creating & selecting', () => {
  it('drag with the rectangle tool creates a sized shape and returns to select', () => {
    const t = new TestEditor()
    t.editor.setTool('rectangle')
    t.drag([100, 100], [300, 250])
    const shapes = t.editor.getCurrentPageShapes()
    expect(shapes).toHaveLength(1)
    const s = shapes[0] as GeoShape
    expect(s.x).toBeCloseTo(100)
    expect(s.y).toBeCloseTo(100)
    expect(s.props.w).toBeCloseTo(200)
    expect(s.props.h).toBeCloseTo(150)
    expect(t.editor.state.toolId).toBe('select')
    expect(t.editor.getSelectedIds()).toEqual([s.id])
    // One undo removes it completely.
    t.editor.undo()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('shift-drag creates a square, alt-drag from center', () => {
    const t = new TestEditor()
    t.editor.setTool('rectangle')
    t.drag([100, 100], [300, 180], { shift: true })
    const s = t.editor.getCurrentPageShapes()[0] as GeoShape
    expect(s.props.w).toBeCloseTo(s.props.h)
    t.editor.setTool('ellipse')
    t.drag([500, 500], [550, 520], { alt: true })
    const e = t.editor.getCurrentPageShapes()[1] as GeoShape
    expect(e.x).toBeCloseTo(450, 0)
    expect(e.props.w).toBeCloseTo(100, 0)
  })

  it('click with a geo tool creates the default size centered', () => {
    const t = new TestEditor()
    t.editor.setTool('rectangle')
    t.click(400, 400)
    const s = t.editor.getCurrentPageShapes()[0] as GeoShape
    expect(s.x + s.props.w / 2).toBeCloseTo(400)
  })

  it('tool lock keeps the tool', () => {
    const t = new TestEditor()
    t.editor.toggleToolLock()
    t.editor.setTool('rectangle')
    t.drag([10, 10], [60, 60])
    expect(t.editor.state.toolId).toBe('rectangle')
  })

  it('escape cancels a creation drag', () => {
    const t = new TestEditor()
    t.editor.setTool('rectangle')
    t.pointerDown(10, 10).pointerMove(50, 50).pointerMove(80, 80)
    t.key('Escape')
    t.pointerUp(80, 80)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('clicks select; shift toggles; canvas click clears', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    t.click(50, 50)
    expect(t.editor.getSelectedIds()).toEqual([a])
    t.click(250, 50, { shift: true })
    expect(t.editor.getSelectedIds()).toEqual([a, b])
    t.click(250, 50, { shift: true })
    expect(t.editor.getSelectedIds()).toEqual([a])
    t.click(600, 600)
    expect(t.editor.getSelectedIds()).toEqual([])
  })

  it('hollow shapes: stroke hit beats inside of a larger hollow shape; inside selects smallest', () => {
    const t = new TestEditor()
    const big = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 400, h: 400, fill: 'none' } })
    const small = t.editor.createShape({ type: 'geo', x: 100, y: 100, props: { w: 100, h: 100, fill: 'none' } })
    t.click(150, 150)
    expect(t.editor.getSelectedIds()).toEqual([small])
    t.click(300, 300)
    expect(t.editor.getSelectedIds()).toEqual([big])
  })

  it('thin lines are hit with tolerance', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'line', x: 0, y: 100, props: { points: [{ x: 0, y: 0 }, { x: 300, y: 0 }] } })
    t.click(150, 103)
    expect(t.editor.getSelectedIds()).toEqual([id])
    t.click(150, 115)
    expect(t.editor.getSelectedIds()).toEqual([])
  })

  it('rotated shapes are hit-tested exactly', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'geo', x: 100, y: 100, rotation: Math.PI / 4, props: { w: 100, h: 20, fill: 'solid' } })
    // Along the rotated long axis.
    t.click(100 + 60 * Math.cos(Math.PI / 4), 100 + 60 * Math.sin(Math.PI / 4) + 5)
    expect(t.editor.getSelectedIds()).toEqual([id])
    // Inside the unrotated box but outside the rotated one.
    t.click(190, 110)
    expect(t.editor.getSelectedIds()).toEqual([])
  })

  it('marquee selects touching shapes; ctrl requires containment', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    t.drag([-10, -10], [250, 50])
    expect(t.editor.getSelectedIds().sort()).toEqual([a, b].sort())
    t.click(800, 700)
    t.drag([-10, -10], [250, 120], { ctrl: true })
    expect(t.editor.getSelectedIds()).toEqual([a])
  })

  it('lasso with alt-drag', () => {
    const t = new TestEditor()
    const a = t.rect(100, 100, 50, 50)
    t.rect(400, 400, 50, 50)
    t.pointerDown(80, 80, { alt: true })
    for (const [x, y] of [[200, 80], [200, 200], [80, 200], [80, 90]]) t.pointerMove(x!, y!, { alt: true })
    t.pointerUp(80, 90, { alt: true })
    expect(t.editor.getSelectedIds()).toEqual([a])
  })
})

describe('transforming', () => {
  it('translate by dragging, with escape restoring', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.drag([50, 50], [150, 80])
    expect(t.editor.getShape(a)!.x).toBeCloseTo(100)
    expect(t.editor.getShape(a)!.y).toBeCloseTo(30)
    t.pointerDown(150, 80).pointerMove(200, 200).pointerMove(250, 300)
    t.key('Escape')
    t.pointerUp(250, 300)
    expect(t.editor.getShape(a)!.x).toBeCloseTo(100)
    // One undo per drag.
    t.editor.undo()
    expect(t.editor.getShape(a)!.x).toBeCloseTo(0)
  })

  it('shift locks the axis', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.drag([50, 50], [150, 70], { shift: true })
    expect(t.editor.getShape(a)!.y).toBeCloseTo(0)
  })

  it('alt-drag duplicates', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.drag([50, 50], [250, 50], { alt: true })
    const shapes = t.editor.getCurrentPageShapes()
    expect(shapes).toHaveLength(2)
    expect(t.editor.getShape(a)!.x).toBe(0)
    expect(shapes.find((s) => s.id !== a)!.x).toBeCloseTo(200)
  })

  it('snaps to other shapes edges', () => {
    const t = new TestEditor()
    t.rect(0, 0)
    const b = t.rect(300, 300)
    // Move b so its left edge comes within 4px of a's right edge (x=100).
    t.drag([350, 350], [153, 350])
    expect(t.editor.getShape(b)!.x).toBeCloseTo(100)
  })

  it('resize from a corner and an edge', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(100, 100)
    t.click(150, 150)
    t.drag([200, 200], [300, 260])
    const s = t.editor.getShape(a) as GeoShape
    expect(s.props.w).toBeCloseTo(200)
    expect(s.props.h).toBeCloseTo(160)
    expect(s.x).toBeCloseTo(100)
    t.drag([100, 180], [50, 180])
    const s2 = t.editor.getShape(a) as GeoShape
    expect(s2.x).toBeCloseTo(50)
    expect(s2.props.w).toBeCloseTo(250)
  })

  it('resize through zero flips', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(100, 100)
    t.click(150, 150)
    t.drag([200, 150], [50, 150])
    const s = t.editor.getShape(a) as GeoShape
    expect(s.x).toBeCloseTo(50)
    expect(s.props.w).toBeCloseTo(50)
  })

  it('resizes multiple shapes proportionally', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    t.editor.selectAll()
    t.drag([300, 100], [600, 100])
    expect(t.editor.getShape<GeoShape>(a)!.props.w).toBeCloseTo(200)
    expect(t.editor.getShape(b)!.x).toBeCloseTo(400)
  })

  it('rotates with the handle and snaps with shift', () => {
    const t = new TestEditor()
    const a = t.rect(100, 100)
    t.click(150, 150)
    // Rotate handle sits 26px above the top center.
    t.pointerDown(150, 74)
    t.pointerMove(160, 74).pointerMove(250, 150, { shift: true })
    t.pointerUp(250, 150, { shift: true })
    expect(t.editor.getShape(a)!.rotation).toBeCloseTo(Math.PI / 2)
    // Center stays put.
    const b = t.editor.getShapePageBounds(a)!
    expect(b.x + b.w / 2).toBeCloseTo(150)
  })

  it('nudges with arrows, shift for 10', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.key('ArrowRight')
    t.key('ArrowDown', { shift: true })
    expect(t.editor.getShape(a)!.x).toBe(1)
    expect(t.editor.getShape(a)!.y).toBe(10)
  })

  it('flips and rotates 90°', () => {
    const t = new TestEditor()
    const a = t.editor.createShape({ type: 'line', x: 0, y: 0, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 50 }] } })
    t.editor.flipShapes([a], 'horizontal')
    const b = t.editor.getShapePageBounds(a)!
    expect(b.x).toBeCloseTo(0)
    t.editor.rotateShapesBy([a], Math.PI / 2)
    expect(t.editor.getShape(a)!.rotation).toBeCloseTo(Math.PI / 2)
  })
})

describe('structure', () => {
  it('group, select as unit, enter group, ungroup', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    t.editor.select(a, b)
    t.key('g', { meta: false, ctrl: true })
    expect(t.editor.getShape(a)!.groupIds).toHaveLength(1)
    t.click(800, 700)
    t.click(50, 50)
    expect(t.editor.getSelectedIds().sort()).toEqual([a, b].sort())
    t.doubleClick(50, 50)
    expect(t.editor.getSelectedIds()).toEqual([a])
    t.key('Escape')
    expect(t.editor.getSelectedIds().sort()).toEqual([a, b].sort())
    t.editor.ungroupShapes()
    expect(t.editor.getShape(a)!.groupIds).toHaveLength(0)
  })

  it('z-order operations', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(50, 50)
    const c = t.rect(100, 100)
    const order = () => t.editor.getCurrentPageShapes().map((s) => s.id)
    expect(order()).toEqual([a, b, c])
    t.editor.bringToFront([a])
    expect(order()).toEqual([b, c, a])
    t.editor.sendToBack([a])
    expect(order()).toEqual([a, b, c])
    t.editor.bringForward([a])
    expect(order()).toEqual([b, a, c])
    t.editor.sendBackward([c])
    expect(order()).toEqual([b, c, a])
  })

  it('align and distribute', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 50, 50)
    const b = t.rect(100, 30, 50, 50)
    const c = t.rect(400, 60, 50, 50)
    t.editor.alignShapes([a, b, c], 'top')
    expect([a, b, c].map((id) => t.editor.getShape(id)!.y)).toEqual([0, 0, 0])
    t.editor.distributeShapes([a, b, c], 'horizontal')
    expect(t.editor.getShape(b)!.x).toBeCloseTo(200)
    t.editor.alignShapes([a, b, c], 'right')
    expect(t.editor.getShape(a)!.x).toBeCloseTo(400)
  })

  it('duplicate repeats the last offset', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    const [d1] = t.editor.duplicateShapes()
    expect(t.editor.getShape(d1!)!.x).toBe(16)
    t.editor.updateShape({ id: d1!, x: 150 })
    const [d2] = t.editor.duplicateShapes()
    expect(t.editor.getShape(d2!)!.x).toBe(300)
  })

  it('copy/paste remaps ids, groups and bindings', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 100, y: 50 }, end: { x: 300, y: 50 } } })
    t.editor.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    t.editor.bindArrow(arrow, 'end', b, { x: 0.5, y: 0.5 }, false)
    t.editor.select(a, b, arrow)
    t.editor.groupShapes()
    t.editor.copy()
    const ids = t.editor.paste()
    expect(ids).toHaveLength(3)
    expect(ids.some((id) => [a, b, arrow].includes(id))).toBe(false)
    const newArrow = ids.map((id) => t.editor.getShape(id)!).find((s) => s.type === 'arrow')!
    const bindings = t.editor.getArrowBindings(newArrow.id)
    expect(ids).toContain(bindings.start!.toId)
    expect(ids).toContain(bindings.end!.toId)
    const g1 = t.editor.getShape(a)!.groupIds[0]
    const g2 = t.editor.getShape(ids[0]!)!.groupIds[0]
    expect(g2).toBeDefined()
    expect(g2).not.toBe(g1)
  })

  it('frames adopt shapes and delete with them', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(400, 400, 50, 50)
    t.editor.setTool('frame')
    t.drag([300, 300], [600, 600])
    const frame = t.editor.getCurrentPageShapes().find((s) => s.type === 'frame')!
    expect(t.editor.getShape(a)!.parentId).toBe(frame.id)
    // Moving the frame moves children.
    t.editor.select(frame.id)
    t.drag([310, 288], [410, 288])
    expect(t.editor.getShape(a)!.x).toBeCloseTo(500)
    // Dragging the child out reparents it to the page.
    t.editor.selectNone()
    t.drag([525, 425], [900, 750])
    expect(t.editor.getShape(a)!.parentId).toBe(t.editor.currentPageId)
    t.drag([890, 740], [500, 450])
    expect(t.editor.getShape(a)!.parentId).toBe(frame.id)
    t.editor.deleteShapes([frame.id])
    expect(t.editor.getShape(a)).toBeUndefined()
    t.editor.undo()
    expect(t.editor.getShape(a)).toBeDefined()
  })

  it('locked shapes cannot be clicked or moved', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.editor.toggleLock()
    t.click(500, 500)
    t.click(50, 50)
    expect(t.editor.getSelectedIds()).toEqual([])
  })

  it('pages keep their own selection and camera', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    const p1 = t.editor.currentPageId
    t.editor.setCamera({ x: 50, y: 50, z: 2 })
    const p2 = t.editor.createPage('Second')
    expect(t.editor.getSelectedIds()).toEqual([])
    expect(t.editor.camera.z).toBe(1)
    t.editor.setCurrentPage(p1)
    expect(t.editor.getSelectedIds()).toEqual([a])
    expect(t.editor.camera.z).toBe(2)
    t.editor.deletePage(p2)
    expect(t.editor.getPages()).toHaveLength(1)
  })
})

describe('arrows & bindings', () => {
  it('arrow tool binds both ends and follows the target', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    const b = t.rect(400, 0)
    t.editor.setTool('arrow')
    t.drag([50, 50], [450, 50])
    const arrow = t.editor.getCurrentPageShapes().find((s) => s.type === 'arrow') as ArrowShape
    const binds = t.editor.getArrowBindings(arrow.id)
    expect(binds.start?.toId).toBe(a)
    expect(binds.end?.toId).toBe(b)
    // Non-precise: ends land on the outlines, not centers.
    const startPage = t.editor.localToPage(arrow, arrow.props.start)
    expect(startPage.x).toBeGreaterThan(100)
    expect(startPage.x).toBeLessThan(110)
    t.editor.updateShape({ id: b, y: 300 })
    const moved = t.editor.getShape<ArrowShape>(arrow.id)!
    const endPage = t.editor.localToPage(moved, moved.props.end)
    expect(endPage.y).toBeGreaterThan(250)
    // Deleting the target removes the binding.
    t.editor.deleteShapes([b])
    expect(t.editor.getArrowBindings(arrow.id).end).toBeUndefined()
  })

  it('dragging an arrow alone unbinds it', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.rect(0, 0)
    t.rect(400, 0)
    t.editor.setTool('arrow')
    t.drag([50, 50], [450, 50])
    const arrow = t.editor.getCurrentPageShapes().find((s) => s.type === 'arrow')!
    t.editor.select(arrow.id)
    t.drag([180, 50], [180, 300])
    expect(t.editor.getArrowBindings(arrow.id).start).toBeUndefined()
  })

  it('arrows and lines expose line type and both line ends in the style panel', () => {
    const t = new TestEditor()
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 0 })
    const line = t.editor.createShape({ type: 'line', x: 0, y: 100 })
    t.editor.select(arrow)
    expect(Object.keys(t.editor.getSharedStyles())).toEqual(expect.arrayContaining(['arrowKind', 'arrowheadStart', 'arrowheadEnd']))
    t.editor.select(line)
    expect(Object.keys(t.editor.getSharedStyles())).toEqual(expect.arrayContaining(['arrowKind', 'arrowheadStart', 'arrowheadEnd']))
    t.editor.setStyle('arrowheadEnd', 'circle-outline')
    expect(t.editor.getShape(line)!.props).toMatchObject({ arrowheadEnd: 'circle-outline' })
  })

  it('new lines start without ends, even after arrows used them', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.editor.setTool('line')
    t.drag([100, 100], [300, 100])
    const line = t.editor.getCurrentPageShapes().find((s) => s.type === 'line')!
    expect(line.props).toMatchObject({ arrowheadStart: 'none', arrowheadEnd: 'none' })
    // Setting an end on a selected line still works.
    t.editor.select(line.id)
    t.editor.setStyle('arrowheadEnd', 'dot')
    expect(t.editor.getShape(line.id)!.props).toMatchObject({ arrowheadEnd: 'dot' })
  })

  it('midpoint handle adds a point; Shift snaps a dragged point to 15° steps', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const id = t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 100, y: 100 }, end: { x: 300, y: 100 } } })
    t.editor.select(id)
    t.drag([200, 100], [200, 40])
    let a = t.editor.getShape<ArrowShape>(id)!
    expect(a.props.mid).toHaveLength(1)
    expect(a.props.mid[0]!.y).toBeCloseTo(40)
    // The new vertex is a real handle now; Shift keeps it on a 15° ray from the previous point.
    t.drag([200, 40], [260, 52], { shift: true })
    a = t.editor.getShape<ArrowShape>(id)!
    const v = a.props.mid[0]!
    const angle = Math.atan2(v.y - a.props.start.y, v.x - a.props.start.x)
    expect(Math.abs(angle / (Math.PI / 12) - Math.round(angle / (Math.PI / 12)))).toBeLessThan(1e-6)
  })

  it('on curves, the add-point dots sit on the curve', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({
      type: 'arrow',
      x: 0,
      y: 0,
      props: { start: { x: 0, y: 0 }, mid: [{ x: 100, y: -80 }, { x: 200, y: 60 }], end: { x: 300, y: 0 }, arrowKind: 'curved' },
    })
    const util = t.editor.getShapeUtil('arrow') as unknown as { body(s: ArrowShape): { x: number; y: number }[]; getHandles(s: ArrowShape): { type: string; x: number; y: number }[] }
    const shape = t.editor.getShape<ArrowShape>(id)!
    const body = util.body(shape)
    const virtual = util.getHandles(shape).filter((h) => h.type === 'virtual')
    expect(virtual).toHaveLength(3)
    for (const h of virtual) expect(Math.min(...body.map((q) => Math.hypot(q.x - h.x, q.y - h.y)))).toBeLessThan(0.5)
  })

  it('double-clicking a middle point removes it', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const id = t.editor.createShape({
      type: 'arrow',
      x: 0,
      y: 0,
      props: { start: { x: 100, y: 100 }, mid: [{ x: 200, y: 40 }, { x: 260, y: 160 }], end: { x: 400, y: 100 } },
    })
    t.editor.select(id)
    t.doubleClick(200, 40)
    expect(t.editor.getShape<ArrowShape>(id)!.props.mid).toHaveLength(1)
  })

  it('click-click-double-click draws a multi-point line', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.editor.setTool('line')
    t.click(100, 100)
    expect(t.editor.root.activePath).toBe('root.line.placing')
    t.pointerMove(200, 60)
    t.click(200, 60)
    t.pointerMove(300, 120)
    t.doubleClick(300, 120)
    const line = t.editor.getCurrentPageShapes().find((s) => s.type === 'line')!
    const pts = (line.props as { points: { x: number; y: number }[] }).points
    expect(pts.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[0, 0], [100, -40], [200, 20]])
    expect(t.editor.state.toolId).toBe('select')
    expect(t.editor.getSelectedIds()).toEqual([line.id])
    // One undo removes the whole line.
    t.editor.undo()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('Enter finishes, Backspace removes the last point, Shift constrains the angle', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.editor.setTool('arrow')
    t.click(100, 100)
    t.pointerMove(200, 110)
    t.click(200, 110)
    t.pointerMove(260, 300)
    t.click(260, 300)
    t.key('Backspace')
    t.pointerMove(340, 118, { shift: true })
    t.click(340, 118, { shift: true })
    t.key('Enter')
    const arrow = t.editor.getCurrentPageShapes().find((s) => s.type === 'arrow') as ArrowShape
    expect(arrow.props.mid).toHaveLength(1)
    // Shift: the last segment is horizontal-ish on a 15° ray.
    const a = arrow.props.mid[0]!
    const b = arrow.props.end
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    expect(Math.abs(angle / (Math.PI / 12) - Math.round(angle / (Math.PI / 12)))).toBeLessThan(1e-6)
    expect(t.editor.state.toolId).toBe('select')
  })

  it('a single click then Escape leaves nothing behind', () => {
    const t = new TestEditor()
    t.editor.setTool('line')
    t.click(100, 100)
    t.key('Escape')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.canUndo).toBe(false)
  })

  it('an arrow whose click lands on a shape binds and finishes by itself', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    const b = t.rect(500, 0)
    t.editor.setTool('arrow')
    t.click(50, 50)
    t.pointerMove(250, 200)
    t.click(250, 200)
    t.pointerMove(550, 50)
    t.click(550, 50)
    const arrow = t.editor.getCurrentPageShapes().find((s) => s.type === 'arrow') as ArrowShape
    const binds = t.editor.getArrowBindings(arrow.id)
    expect(binds.start?.toId).toBe(a)
    expect(binds.end?.toId).toBe(b)
    expect(arrow.props.mid).toHaveLength(1)
    expect(t.editor.state.toolId).toBe('select')
  })

  it('curved arrows pass through every point; every line end renders', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({
      type: 'arrow',
      x: 0,
      y: 0,
      props: { start: { x: 0, y: 0 }, mid: [{ x: 100, y: -80 }, { x: 200, y: 60 }], end: { x: 300, y: 0 }, arrowKind: 'curved' },
    })
    const util = t.editor.getShapeUtil('arrow') as unknown as { body(s: ArrowShape): { x: number; y: number }[] }
    const body = util.body(t.editor.getShape<ArrowShape>(id)!)
    for (const p of [{ x: 100, y: -80 }, { x: 200, y: 60 }]) expect(Math.min(...body.map((q) => Math.hypot(q.x - p.x, q.y - p.y)))).toBeLessThan(0.5)
    for (const head of ARROWHEADS) {
      t.editor.updateShape({ id, props: { arrowheadStart: head, arrowheadEnd: head } } as never)
      expect(exportToSvgString(t.editor)).toBeTruthy()
    }
  })

  it('migrates legacy arrows (kind + bend) and lines (spline)', () => {
    const base = { typeName: 'shape', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], meta: {}, pageId: 'page:1', parentId: 'page:1', index: 'a1' }
    const snap = migrateSnapshot({
      schemaVersion: 1,
      records: [
        { ...base, id: 'shape:a', type: 'arrow', props: { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: 40, kind: 'curved' } },
        { ...base, id: 'shape:l', type: 'line', props: { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 5 }], spline: 'smooth' } },
      ] as never,
    })
    const [arrow, line] = snap.records as unknown as { props: Record<string, unknown> }[]
    expect(arrow!.props.arrowKind).toBe('curved')
    expect(arrow!.props.mid).toEqual([{ x: 50, y: -40 }])
    expect(arrow!.props).not.toHaveProperty('bend')
    expect(line!.props).toMatchObject({ arrowKind: 'curved', arrowheadStart: 'none', arrowheadEnd: 'none' })
  })
})

describe('freehand & eraser', () => {
  it('draws a stroke and erases it (undoable)', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.drag([10, 10], [200, 100], {}, 20)
    const s = t.editor.getCurrentPageShapes()[0]!
    expect(s.type).toBe('draw')
    expect((s.props as { points: unknown[] }).points.length).toBeGreaterThan(10)
    expect((s.props as { isComplete: boolean }).isComplete).toBe(true)
    expect(t.editor.state.toolId).toBe('draw')
    t.editor.setTool('eraser')
    t.drag([100, 0], [100, 150], {}, 10)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    t.editor.undo()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })

  it('keeps pen pressure', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.pointerDown(0, 0, { pointerType: 'pen', pressure: 0.2 })
    t.pointerMove(20, 0, { pointerType: 'pen', pressure: 0.9 })
    t.pointerMove(40, 0, { pointerType: 'pen', pressure: 0.9 })
    t.pointerUp(40, 0, { pointerType: 'pen' })
    const s = t.editor.getCurrentPageShapes()[0]!
    expect((s.props as { isPen: boolean }).isPen).toBe(true)
    expect((s.props as { points: { z: number }[] }).points.at(-1)!.z).toBeCloseTo(0.9)
    expect(t.editor.state.isPenMode).toBe(true)
  })
})

describe('text editing', () => {
  it('text tool creates and edits; empty text is removed with no undo step', () => {
    const t = new TestEditor()
    t.editor.setTool('text')
    t.click(100, 100)
    const id = t.editor.state.editingId!
    expect(id).toBeTruthy()
    t.editor.stopEditing()
    expect(t.editor.getShape(id)).toBeUndefined()
    expect(t.editor.canUndo).toBe(false)
  })

  it('typing in a text is one undo step', () => {
    const t = new TestEditor()
    t.editor.setTool('text')
    t.click(100, 100)
    const id = t.editor.state.editingId!
    t.editor.updateShapeText(id, 'H')
    t.editor.updateShapeText(id, 'Hello')
    t.editor.stopEditing()
    expect(t.editor.getShape(id)!.props.text).toBe('Hello')
    t.editor.undo()
    expect(t.editor.getShape(id)).toBeUndefined()
  })

  it('double-click a rectangle edits its label; label grows the shape', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 100, 60)
    t.doubleClick(50, 30)
    expect(t.editor.state.editingId).toBe(a)
    t.editor.updateShapeText(a, 'a long label that will wrap across many many lines for sure')
    t.editor.stopEditing()
    expect(t.editor.getShape<GeoShape>(a)!.props.h).toBeGreaterThan(60)
  })

  it('double-click on canvas starts a text', () => {
    const t = new TestEditor()
    t.doubleClick(300, 300)
    expect(t.editor.getShape(t.editor.state.editingId)!.type).toBe('text')
  })
})

describe('image and embed requests', () => {
  it('the image tool action is enabled and asks the host for a picker', () => {
    const t = new TestEditor()
    const seen: unknown[] = []
    t.editor.on('request-image', (p) => seen.push(p))
    expect(t.editor.actions.isEnabled('tool.image')).toBe(true)
    expect(t.editor.actions.run('tool.image', 'toolbar')).toBe(true)
    expect(seen).toHaveLength(1)
  })
})

describe('text direction and alignment', () => {
  const typeText = (t: TestEditor, id: string, text: string) => {
    for (let i = 1; i <= text.length; i++) t.editor.updateShapeText(id, text.slice(0, i))
  }
  const bounds = (t: TestEditor, id: string) => t.editor.getShapePageBounds(t.editor.getShape(id)!)!

  it('centered text keeps its middle still while you type', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'text', x: 300, y: 100, props: { align: 'middle' } })
    t.editor.startEditing(id)
    const centers: number[] = []
    for (const text of ['h', 'hello', 'hello world, this is longer']) {
      t.editor.updateShapeText(id, text)
      const b = bounds(t, id)
      centers.push(b.x + b.w / 2)
    }
    expect(Math.abs(centers[1]! - centers[0]!)).toBeLessThan(0.51)
    expect(Math.abs(centers[2]! - centers[0]!)).toBeLessThan(0.51)
  })

  it('left-aligned text keeps its left edge, right-aligned text its right edge', () => {
    const t = new TestEditor()
    const left = t.editor.createShape({ type: 'text', x: 100, y: 0, props: { align: 'start' } })
    const right = t.editor.createShape({ type: 'text', x: 100, y: 50, props: { align: 'end' } })
    t.editor.updateShapeText(left, 'abc')
    t.editor.updateShapeText(right, 'abc')
    const l0 = bounds(t, left)
    const r0 = bounds(t, right)
    typeText(t, left, 'abcdefghijkl')
    typeText(t, right, 'abcdefghijkl')
    expect(bounds(t, left).x).toBeCloseTo(l0.x, 1)
    expect(bounds(t, right).x + bounds(t, right).w).toBeCloseTo(r0.x + r0.w, 1)
  })

  it('a rotated centered text grows around its middle too', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'text', x: 200, y: 200, rotation: Math.PI / 2, props: { align: 'middle' } })
    t.editor.updateShapeText(id, 'ab')
    const c0 = t.editor.getShapePageBounds(t.editor.getShape(id)!)!
    const mid0 = { x: c0.x + c0.w / 2, y: c0.y + c0.h / 2 }
    t.editor.updateShapeText(id, 'abcdefghijklmnop')
    const c1 = t.editor.getShapePageBounds(t.editor.getShape(id)!)!
    expect(c1.y + c1.h / 2).toBeCloseTo(mid0.y, 0)
    expect(c1.x + c1.w / 2).toBeCloseTo(mid0.x, 0)
  })

  it('start means the right edge for right-to-left text', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'text', x: 400, y: 0, props: { align: 'start' } })
    t.editor.updateShapeText(id, 'مرحبا')
    const b0 = bounds(t, id)
    t.editor.updateShapeText(id, 'مرحبا بالعالم كله')
    const b1 = bounds(t, id)
    expect(b1.x + b1.w).toBeCloseTo(b0.x + b0.w, 1)
    expect(b1.w).toBeGreaterThan(b0.w)
  })

  it('resolves the direction: the shape wins, then the text, then the document', () => {
    const t = new TestEditor()
    const e = t.editor
    expect(e.resolveDirection('auto', 'hello')).toBe('ltr')
    expect(e.resolveDirection('auto', 'مرحبا')).toBe('rtl')
    expect(e.resolveDirection('auto', '123')).toBe('ltr')
    e.setDirection('rtl')
    expect(e.resolveDirection('auto', '123')).toBe('rtl')
    expect(e.resolveDirection('auto', '')).toBe('rtl')
    expect(e.resolveDirection('auto', 'hello')).toBe('ltr')
    expect(e.resolveDirection('ltr', '123')).toBe('ltr')
    expect(e.resolveDirection('rtl', 'hello')).toBe('rtl')
  })

  it('exports right-to-left labels with the right direction', () => {
    const t = new TestEditor()
    t.rect(0, 0, 300, 100, { text: 'مرحبا' })
    t.rect(0, 200, 300, 100, { text: '123', dir: 'rtl' })
    const { svg } = exportToSvgString(t.editor)!
    expect(svg.match(/direction="rtl"/g)).toHaveLength(2)
  })

  it('a left-to-right label says so, so a right-to-left page cannot flip it', () => {
    const t = new TestEditor()
    t.rect(0, 0, 300, 100, { text: 'Hello' })
    expect(exportToSvgString(t.editor)!.svg).toContain('direction="ltr"')
  })

  it('the document direction decides where an empty or numeric label flows', () => {
    const t = new TestEditor()
    t.editor.setDirection('rtl')
    t.rect(0, 0, 300, 100, { text: '2026' })
    expect(exportToSvgString(t.editor)!.svg).toContain('direction="rtl"')
  })

  it('a frame name sits at the start corner', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'frame', x: 0, y: 100, props: { w: 400, h: 200, name: 'مرحبا' } })
    const util = t.editor.getShapeUtil(t.editor.getShape(id)!) as unknown as { labelBox(s: unknown): { x: number; w: number } }
    const box = util.labelBox(t.editor.getShape(id)!)
    expect(box.x + box.w).toBeCloseTo(400, 5)
  })

  it('every text-bearing shape offers a text direction', () => {
    const t = new TestEditor()
    for (const type of ['text', 'geo', 'note', 'arrow']) {
      expect(Object.keys(t.editor.getStylesForType(type))).toContain('dir')
    }
  })
})

describe('keyboard & escape layers', () => {
  it('shortcuts switch tools and undo', () => {
    const t = new TestEditor()
    t.key('r')
    expect(t.editor.state.toolId).toBe('rectangle')
    t.key('Escape')
    expect(t.editor.state.toolId).toBe('select')
    t.rect(0, 0)
    t.key('z', { ctrl: true })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    t.key('z', { ctrl: true, shift: true })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })

  it('delete removes selection with an undo toast', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    let toast = ''
    t.editor.on('toast', (x) => (toast = x.message))
    t.editor.select(a)
    t.key('Delete')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(toast).toMatch(/Deleted/)
  })

  it('apple uses ⌘ for mod', () => {
    const t = new TestEditor({ isApple: true })
    t.rect(0, 0)
    t.key('z', { ctrl: true })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
    t.key('z', { meta: true })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('no shortcut conflicts among defaults', () => {
    const t = new TestEditor()
    expect(t.editor.actions.conflicts(false)).toEqual([])
    expect(t.editor.actions.conflicts(true)).toEqual([])
  })

  it('readonly blocks mutation', () => {
    const t = new TestEditor({ readonly: true })
    t.editor.createShape({ type: 'geo' })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    t.key('r')
    expect(t.editor.state.toolId).toBe('select')
  })
})

describe('camera & input', () => {
  it('zoomAt keeps the point under the cursor', () => {
    const t = new TestEditor()
    const before = t.editor.screenToPage({ x: 300, y: 200 })
    t.editor.zoomAt({ x: 300, y: 200 }, 2.5)
    const after = t.editor.screenToPage({ x: 300, y: 200 })
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })

  it('wheel pans, ctrl+wheel zooms', () => {
    const t = new TestEditor()
    t.editor.dispatch({ type: 'wheel', name: 'wheel', point: { x: 0, y: 0 }, delta: { x: 0, y: 100 }, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
    expect(t.editor.camera.y).toBe(-100)
    t.editor.dispatch({ type: 'wheel', name: 'wheel', point: { x: 0, y: 0 }, delta: { x: 0, y: -10 }, shiftKey: false, altKey: false, ctrlKey: true, metaKey: false })
    expect(t.editor.zoom).toBeGreaterThan(1)
  })

  it('two-finger pinch zooms and cancels the first finger', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.pointerDown(100, 100, { pointerType: 'touch', pointerId: 1 })
    t.pointerMove(110, 100, { pointerType: 'touch', pointerId: 1 })
    t.pointerDown(300, 100, { pointerType: 'touch', pointerId: 2 })
    t.pointerMove(400, 100, { pointerType: 'touch', pointerId: 2 })
    expect(t.editor.zoom).toBeGreaterThan(1.3)
    t.pointerUp(400, 100, { pointerType: 'touch', pointerId: 2 })
    t.pointerUp(110, 100, { pointerType: 'touch', pointerId: 1 })
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('space + drag pans', () => {
    const t = new TestEditor()
    t.keyDown(' ')
    t.drag([100, 100], [200, 150])
    t.keyUp(' ')
    expect(t.editor.camera.x).toBe(100)
    expect(t.editor.camera.y).toBe(50)
  })

  it('zoom to fit frames content', () => {
    const t = new TestEditor()
    t.rect(0, 0, 2000, 1000)
    t.editor.zoomToFit({ animate: false })
    const vp = t.editor.getViewportPageBounds()
    expect(Box.contains(vp, { x: 0, y: 0, w: 2000, h: 1000 })).toBe(true)
  })

  it('long press opens the context menu on touch', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    let opened: string | null | undefined
    t.editor.on('contextmenu', (e) => (opened = e.shapeId))
    t.pointerDown(50, 50, { pointerType: 'touch' })
    t.scheduler.advance(600)
    expect(opened).toBe(a)
  })

  it('emits shape events', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const seen: string[] = []
    t.editor.on('shape:click', (e) => seen.push(`click:${e.shape.id}`))
    t.editor.on('shape:dblclick', (e) => seen.push(`dbl:${e.shape.id}`))
    t.doubleClick(50, 50)
    expect(seen).toContain(`click:${a}`)
    expect(seen).toContain(`dbl:${a}`)
  })
})

describe('persistence & export', () => {
  it('snapshot round-trips', () => {
    const t = new TestEditor()
    t.rect(0, 0)
    t.editor.createShape({ type: 'text', x: 10, y: 10, props: { text: 'hi' } })
    const snap = JSON.parse(JSON.stringify(t.editor.getSnapshot()))
    const t2 = new TestEditor({ snapshot: snap })
    expect(t2.editor.getCurrentPageShapes()).toHaveLength(2)
    expect(t2.editor.canUndo).toBe(false)
  })

  it('exports SVG without a DOM', () => {
    const t = new TestEditor()
    t.rect(0, 0, 400, 100, { text: 'Hello <world>', fill: 'hachure' })
    const r = exportToSvgString(t.editor, { theme: 'dark' })!
    expect(r.svg).toContain('<svg')
    expect(r.svg).toContain('&lt;world&gt;')
    expect(r.svg).toContain('<pattern')
    expect(r.width).toBeGreaterThan(100)
  })

  it('unknown shape types in a snapshot are kept as placeholders', () => {
    const t = new TestEditor()
    const snap = t.editor.getSnapshot()
    snap.records.push({ id: 'shape:x', typeName: 'shape', type: 'nope', pageId: t.editor.currentPageId, parentId: t.editor.currentPageId, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: {}, meta: {} } as ShapeRecord)
    const t2 = new TestEditor({ snapshot: snap })
    expect(t2.editor.getCurrentPageShapes()).toHaveLength(1)
  })
})
