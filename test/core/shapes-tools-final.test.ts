import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { exportToSvgString } from '../../src/core/render/export'
import { flattenPath, parsePath } from '../../src/core/geometry/svgPath'
import { segmentIntersection } from '../../src/core/geometry/intersect'
import { Geometry, roundedRectVertices } from '../../src/core/geometry/Geometry'
import type { TextProps } from '../../src/core/shapes/TextShape'

const finite = (polys: { points: { x: number; y: number }[] }[]) => polys.every((p) => p.points.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)))

describe('svg arcs with vanishing radii or endpoints', () => {
  it('stay finite instead of turning into NaN vertices', () => {
    for (const d of ['M0 0A1e-200 1e-200 0 0 0 10 10', 'M0 0A5 5 0 0 0 1e-200 0', 'M5 5A1e-170 3 30 1 1 5 5.0000001', 'M0 0a1e-300 1e-300 0 1 1 1e-300 1e-300L9 9']) {
      const polys = flattenPath(parsePath(d))
      expect(finite(polys), d).toBe(true)
    }
  })
  it('an ordinary arc is still sampled', () => {
    const [poly] = flattenPath(parsePath('M0 0A5 5 0 0 1 10 0'))
    expect(poly!.points.length).toBeGreaterThan(10)
    expect(Math.max(...poly!.points.map((p) => -p.y))).toBeCloseTo(5, 0)
  })
})

describe('segment intersection with non-numbers', () => {
  it('a NaN coordinate crosses nothing', () => {
    expect(segmentIntersection({ x: NaN, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 0 })).toBeNull()
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: Infinity, y: 0 })).toBeNull()
    const g = new Geometry([{ x: 0, y: 0 }, { x: NaN, y: 10 }, { x: 10, y: 10 }], { isClosed: true, isFilled: false })
    expect(g.intersectSegment({ x: 5, y: -5 }, { x: 5, y: 20 }).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true)
  })
  it('real crossings are still found', () => {
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }, { x: 2, y: 0 })).toEqual({ x: 1, y: 1 })
  })
})

describe('text keeps auto-size unless the width really changes', () => {
  const props = (t: TestEditor, id: string) => t.editor.getShape(id)!.props as unknown as TextProps
  it('flipping text does not freeze its width', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'text', x: 0, y: 0, props: { text: 'hello world', autoSize: true } })
    t.editor.flipShapes([id], 'horizontal')
    expect(props(t, id).autoSize).toBe(true)
    t.editor.flipShapes([id], 'vertical')
    expect(props(t, id).autoSize).toBe(true)
  })
  it('a group resized from its bottom handle leaves the text alone', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.rect(0, 0, 100, 100)
    const id = t.editor.createShape({ type: 'text', x: 150, y: 20, props: { text: 'hi', autoSize: true } })
    t.editor.selectAll()
    const b = t.editor.getSelectionPageBounds()!
    t.drag([b.x + b.w / 2, b.y + b.h], [b.x + b.w / 2, b.y + b.h + 60])
    expect(props(t, id).autoSize).toBe(true)
  })
  it('dragging a side handle still sets a wrap width', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const id = t.editor.createShape({ type: 'text', x: 100, y: 100, props: { text: 'hello world and more', autoSize: true } })
    t.editor.select(id)
    const b = t.editor.getShapePageBounds(t.editor.getShape(id)!)!
    t.drag([b.x + b.w, b.y + b.h / 2], [b.x + b.w / 2, b.y + b.h / 2])
    expect(props(t, id).autoSize).toBe(false)
  })
})

describe('placing a path whose shape is gone', () => {
  it('an undo ends the path instead of leaving a ghost placing state', () => {
    const t = new TestEditor()
    t.editor.setTool('arrow')
    t.click(100, 100)
    t.pointerMove(200, 100)
    expect(t.editor.state.toolPath).toBe('arrow.placing')
    t.editor.undo()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    t.pointerMove(250, 150)
    expect(t.editor.state.toolPath).toBe('arrow.idle')
    expect(t.editor.history.isOpen).toBe(false)
    // The next click starts a fresh path rather than extending the one that was undone.
    t.click(300, 300)
    expect(t.editor.state.toolPath).toBe('arrow.placing')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })
  it('Enter after the undo is consumed and leaves the tool state clean', () => {
    const t = new TestEditor()
    t.editor.setTool('line')
    t.click(100, 100)
    t.pointerMove(200, 100)
    t.editor.undo()
    expect(t.key('Enter')).toBe(true)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.state.toolPath).toBe('line.idle')
    expect(t.editor.history.isOpen).toBe(false)
  })
})

describe('rounded rectangles draw like an SVG rect', () => {
  it('a radius beyond half the short side makes elliptical corners, as rx does', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'image', x: 0, y: 0, props: { assetId: '', w: 200, h: 100, radius: 1000 } })
    const geo = t.editor.getShapeGeometry(t.editor.getShape(id)!)
    // Inside the circular-corner outline, outside the ellipse the renderer clips to.
    expect(geo.hitTestPoint({ x: 22, y: 14 })).toBe(false)
    expect(geo.hitTestPoint({ x: 100, y: 50 })).toBe(true)
    expect(geo.hitTestPoint({ x: 100, y: 1 })).toBe(true)
    expect(geo.bounds).toMatchObject({ x: 0, y: 0, w: 200, h: 100 })
  })
  it('square corners and the plain rectangle are unchanged', () => {
    expect(roundedRectVertices(100, 50, 0)).toHaveLength(4)
    const v = roundedRectVertices(100, 50, 10)
    expect(Math.min(...v.map((p) => p.x))).toBeCloseTo(0)
    expect(Math.max(...v.map((p) => p.y))).toBeCloseTo(50)
    expect(v[0]).toMatchObject({ y: 0 })
    // A circular corner: the point on the diagonal is r(1 - cos 45deg) from the corner on both axes.
    expect(new Geometry(v, { isClosed: true, isFilled: true }).hitTestPoint({ x: 2.5, y: 2.5 })).toBe(false)
    expect(new Geometry(v, { isClosed: true, isFilled: true }).hitTestPoint({ x: 3.2, y: 3.2 })).toBe(true)
  })
})

describe('a brush that lies wholly inside a note', () => {
  it('selects it, like a filled geo shape', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const n = t.editor.createShape({ type: 'note', x: 100, y: 100 })
    expect(t.editor.getShapesInBox({ x: 150, y: 150, w: 40, h: 40 }).map((s) => s.id)).toEqual([n])
    expect(t.editor.getShapeGeometry(t.editor.getShape(n)!).constructor).toBe(Geometry)
  })
})

describe('arrowheads are part of the geometry', () => {
  const make = (t: TestEditor, type: 'arrow' | 'line', extra: Record<string, unknown>) =>
    type === 'arrow'
      ? t.editor.createShape({ type: 'arrow', x: 100, y: 100, props: { start: { x: 0, y: 0 }, end: { x: 200, y: 0 }, size: 'xl', ...extra } })
      : t.editor.createShape({ type: 'line', x: 100, y: 100, props: { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }], size: 'xl', ...extra } })

  it('a click on the wing of a big arrowhead hits the arrow', () => {
    const t = new TestEditor()
    const id = make(t, 'arrow', { arrowheadEnd: 'triangle' })
    const geo = t.editor.getShapeGeometry(t.editor.getShape(id)!)
    // xl head: 29.4 long, wing 11.8 to the side and 27 back from the tip; the line itself is 3.5 thick.
    expect(geo.hitTestPoint({ x: 175, y: 10 })).toBe(true)
    expect(geo.hitTestPoint({ x: 175, y: -10 })).toBe(true)
    expect(geo.hitTestPoint({ x: 175, y: 20 })).toBe(false)
    expect(geo.hitTestPoint({ x: 100, y: 10 })).toBe(false)
  })

  it('the head counts for visual bounds and export, but not for the body box or the outline', () => {
    const t = new TestEditor()
    const id = make(t, 'arrow', { arrowheadEnd: 'triangle', arrowheadStart: 'circle-outline' })
    const s = t.editor.getShape(id)!
    const geo = t.editor.getShapeGeometry(s)
    expect(geo.bodyBounds.h).toBe(0)
    expect(geo.outlines).toHaveLength(1)
    expect(t.editor.getShapePageBounds(s)!.h).toBe(0)
    expect(t.editor.getShapeVisualPageBounds(s)!.h).toBeGreaterThan(23)
    const svg = exportToSvgString(t.editor, { ids: [id], padding: 0 })!
    expect(svg.height).toBeGreaterThan(23)
  })

  it('lines with heads get them too, and without heads stay a plain body', () => {
    const t = new TestEditor()
    const withHead = t.editor.getShapeGeometry(t.editor.getShape(make(t, 'line', { arrowheadEnd: 'diamond' }))!)
    expect(withHead.bounds.h).toBeGreaterThan(10)
    expect(withHead.bodyBounds.h).toBe(0)
    const plain = t.editor.getShapeGeometry(t.editor.getShape(make(t, 'line', {}))!)
    expect(plain.constructor).toBe(Geometry)
    const closed = t.editor.getShapeGeometry(t.editor.getShape(make(t, 'line', { closed: true, arrowheadEnd: 'arrow', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 50 }] }))!)
    expect(closed.constructor).toBe(Geometry)
  })

  it('a bar head is hit through its stroke', () => {
    const t = new TestEditor()
    const geo = t.editor.getShapeGeometry(t.editor.getShape(make(t, 'arrow', { arrowheadEnd: 'bar' }))!)
    expect(geo.hitTestPoint({ x: 200, y: 17 })).toBe(true)
    expect(geo.hitTestPoint({ x: 200, y: 25 })).toBe(false)
  })
})

describe('Escape ends a hand pan or a laser stroke', () => {
  it('the hand stops panning after Escape, even though the release is then ignored', () => {
    const t = new TestEditor()
    t.editor.setTool('hand')
    t.pointerDown(100, 100).pointerMove(120, 120)
    expect(t.editor.state.toolPath).toBe('hand.dragging')
    expect(t.key('Escape')).toBe(true)
    expect(t.editor.state.toolPath).toBe('hand.idle')
    const cam = { ...t.editor.camera }
    t.pointerUp(120, 120)
    t.pointerMove(300, 300)
    expect(t.editor.camera).toEqual(cam)
    // A second Escape leaves the tool.
    t.key('Escape')
    expect(t.editor.state.toolId).toBe('select')
  })
  it('the laser stops drawing after Escape', () => {
    const t = new TestEditor()
    t.editor.setTool('laser')
    t.pointerDown(100, 100).pointerMove(120, 120)
    expect(t.editor.state.toolPath).toBe('laser.lasering')
    t.key('Escape')
    expect(t.editor.state.toolPath).toBe('laser.idle')
    t.pointerUp(120, 120)
    const lasering = t.editor.state.toolPath
    t.pointerMove(300, 300)
    expect(t.editor.state.toolPath).toBe(lasering)
  })
})
