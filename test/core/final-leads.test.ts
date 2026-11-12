import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { getBindingCandidate } from '../../src/core/editor/arrows'

describe('arrows inside a frame', () => {
  it('an arrow end in the empty inside of a frame binds to nothing; at its edge it still binds to the frame', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 600, h: 400 } })
    const arrow = t.editor.createShape({ type: 'arrow', x: 100, y: 100 })
    // A frame's inside is canvas: binding there collapsed an arrow drawn across it into a stub on the frame's center.
    expect(getBindingCandidate(t.editor, { x: 100, y: 100 }, arrow)).toBeNull()
    expect(getBindingCandidate(t.editor, { x: 400, y: 300 }, arrow)).toBeNull()
    expect(getBindingCandidate(t.editor, { x: 600, y: 200 }, arrow)?.target.id).toBe(frame)
  })

  it('a shape inside the frame still takes the binding', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 600, h: 400 } })
    const box = t.editor.createShape({ type: 'geo', parentId: frame, x: 200, y: 100, props: { w: 100, h: 100 } })
    const arrow = t.editor.createShape({ type: 'arrow', x: 20, y: 20 })
    expect(getBindingCandidate(t.editor, { x: 250, y: 150 }, arrow)?.target.id).toBe(box)
  })
})

describe('brushing inside a filled shape', () => {
  it('a brush wholly inside a filled box selects it, with or without a label', () => {
    const t = new TestEditor()
    const plain = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 400, h: 400, fill: 'solid' } })
    const labeled = t.editor.createShape({ type: 'geo', x: 1000, y: 0, props: { w: 400, h: 400, fill: 'solid', text: 'Hi' } })
    expect(t.editor.getShapesInBox({ x: 10, y: 10, w: 20, h: 20 }).map((s) => s.id)).toEqual([plain])
    expect(t.editor.getShapesInBox({ x: 1010, y: 10, w: 20, h: 20 }).map((s) => s.id)).toEqual([labeled])
  })

  it('a brush wholly inside an unfilled box (away from its label) selects nothing', () => {
    const t = new TestEditor()
    t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 400, h: 400, fill: 'none', text: 'Hi' } })
    expect(t.editor.getShapesInBox({ x: 10, y: 10, w: 20, h: 20 })).toEqual([])
  })
})

describe('announcements', () => {
  it('the same message twice in a row still changes what the live region holds', () => {
    const t = new TestEditor()
    t.editor.announce('Undo move')
    const first = t.editor.state.announcement
    t.editor.announce('Undo move')
    const second = t.editor.state.announcement
    t.editor.announce('Undo move')
    expect(second).not.toBe(first)
    expect(t.editor.state.announcement).not.toBe(second)
    expect(second.replace(/​/g, '')).toBe('Undo move')
  })
})

describe('a hidden frame', () => {
  it('hides what is inside it from hit-testing, brushing, snapping targets, binding and export', async () => {
    const { exportToSvgString } = await import('../../src/core/render/export')
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 600, h: 400 } })
    const inner = t.editor.createShape({ type: 'geo', parentId: frame, x: 100, y: 100, props: { w: 100, h: 100, fill: 'solid' } })
    const nested = t.editor.createShape({ type: 'frame', parentId: frame, x: 300, y: 100, props: { w: 200, h: 200 } })
    const deep = t.editor.createShape({ type: 'geo', parentId: nested, x: 350, y: 150, props: { w: 50, h: 50, fill: 'solid' } })
    const arrow = t.editor.createShape({ type: 'arrow', x: 900, y: 900 })
    expect(t.editor.getShapeAtPoint({ x: 150, y: 150 })?.id).toBe(inner)
    t.editor.updateShapes([{ id: frame, type: 'frame', hidden: true }])
    expect(t.editor.isShapeHidden(inner)).toBe(true)
    expect(t.editor.isShapeHidden(deep)).toBe(true)
    expect(t.editor.getShapeAtPoint({ x: 150, y: 150 })).toBeUndefined()
    expect(t.editor.getShapeAtPoint({ x: 370, y: 170 })).toBeUndefined()
    expect(t.editor.getShapesInBox({ x: 90, y: 90, w: 400, h: 200 })).toEqual([])
    expect(getBindingCandidate(t.editor, { x: 150, y: 150 }, arrow)).toBeNull()
    expect(exportToSvgString(t.editor, { ids: [frame, inner, deep] })).toBeNull()
    // Showing the frame again brings back what was not hidden on its own.
    t.editor.updateShapes([{ id: frame, type: 'frame', hidden: false }])
    expect(t.editor.isShapeHidden(inner)).toBe(false)
    expect(t.editor.getShapeAtPoint({ x: 150, y: 150 })?.id).toBe(inner)
  })
})

describe('step snapping', () => {
  it('leaves the value alone for a step that is not a positive number (NaN included), like Vec.snapToGrid', async () => {
    const { snapAngle, snapToStep } = await import('../../src/core/math/utils')
    expect(snapAngle(1.2, NaN)).toBe(1.2)
    expect(snapToStep(7, NaN)).toBe(7)
    expect(snapToStep(7, 0)).toBe(7)
    expect(snapToStep(7, 5)).toBe(5)
  })
})
