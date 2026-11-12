import { describe, expect, it } from 'vitest'
import { ARROW_GAP } from '../../src/core/editor/arrows'
import { Mat } from '../../src/core/math/mat'
import type { VecLike } from '../../src/core/math/vec'
import type { ArrowShape } from '../../src/core/shapes/ArrowShape'
import { TestEditor } from './helpers'

const arrowAt = (t: TestEditor, props: Record<string, unknown> = {}) =>
  t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 0, y: 0 }, end: { x: 400, y: 0 }, ...props } })

const terminal = (t: TestEditor, id: string, k: 'start' | 'end'): VecLike => {
  const a = t.editor.getShape(id) as ArrowShape
  return Mat.applyToPoint(t.editor.getShapePageTransform(a), a.props[k])
}

describe('arrow bindings that cannot be honored', () => {
  it('an elbow arrow bound to itself does not recurse forever', () => {
    const t = new TestEditor()
    const arrow = arrowAt(t, { arrowKind: 'elbow' })
    t.editor.bindArrow(arrow, 'start', arrow, { x: 0.5, y: 0.5 }, false)
    expect(t.editor.getArrowBindings(arrow).start).toBeUndefined()
    expect(() => t.editor.getShapeGeometry(t.editor.getShape(arrow)!)).not.toThrow()
  })

  it('a self-binding that arrives from outside (sync, import) is ignored, not followed', () => {
    const t = new TestEditor()
    const arrow = arrowAt(t, { arrowKind: 'elbow' })
    t.editor.store.put([{ id: 'binding:self', typeName: 'binding', type: 'arrow', fromId: arrow, toId: arrow, props: { terminal: 'start', anchor: { x: 0.5, y: 0.5 }, isPrecise: false }, meta: {} } as never])
    const a = t.editor.getShape(arrow) as ArrowShape
    expect(() => t.editor.getShapeGeometry(a)).not.toThrow()
    expect(terminal(t, arrow, 'start')).toEqual({ x: 0, y: 0 })
  })

  it('two elbow arrows bound to each other stay finite and keep their ends', () => {
    const t = new TestEditor()
    const a = arrowAt(t, { arrowKind: 'elbow' })
    const b = arrowAt(t, { arrowKind: 'elbow', start: { x: 0, y: 100 }, end: { x: 400, y: 100 } })
    t.editor.bindArrow(a, 'start', b, { x: 0.5, y: 0.5 }, false)
    t.editor.bindArrow(b, 'start', a, { x: 0.5, y: 0.5 }, false)
    expect(t.editor.getArrowBindings(a).start).toBeUndefined()
    expect(() => t.editor.getShapeGeometry(t.editor.getShape(a)!)).not.toThrow()
    expect(terminal(t, a, 'start')).toEqual({ x: 0, y: 0 })
  })

  it('a target on another page is not bindable and does not pull the arrow across pages', () => {
    const t = new TestEditor()
    const two = t.editor.createPage('two', { switchTo: false })
    const far = t.editor.createShape({ type: 'geo', x: 900, y: 900, pageId: two, props: { w: 10, h: 10 } })
    const arrow = arrowAt(t)
    t.editor.bindArrow(arrow, 'start', far, { x: 0.5, y: 0.5 }, false)
    expect(t.editor.getArrowBindings(arrow).start).toBeUndefined()
    expect(terminal(t, arrow, 'start')).toEqual({ x: 0, y: 0 })
  })

  it('moving a bound target to another page leaves the arrow where it was', () => {
    const t = new TestEditor()
    const target = t.rect(300, 0, 100, 100)
    const arrow = arrowAt(t)
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    const before = terminal(t, arrow, 'end')
    const two = t.editor.createPage('two', { switchTo: false })
    t.editor.reparentShapes([target], two)
    t.editor.updateShape({ id: target, x: 700 })
    expect(terminal(t, arrow, 'end')).toEqual(before)
  })
})

describe('elbow exits from a rotated target', () => {
  it('leaves from the middle of the rotated side, one gap away', () => {
    const t = new TestEditor()
    const target = t.rect(300, -50, 100, 100)
    t.editor.updateShape({ id: target, rotation: Math.PI / 4 })
    const arrow = arrowAt(t, { arrowKind: 'elbow', end: { x: 350, y: 0 } })
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    const s = t.editor.getShape(target)!
    const local = Mat.applyToPoint(Mat.invert(t.editor.getShapePageTransform(s)), terminal(t, arrow, 'end'))
    // The arrow comes from the left (page), which for a target turned 45 degrees is its top or its left side.
    const dTop = Math.abs(local.y + ARROW_GAP)
    const dLeft = Math.abs(local.x + ARROW_GAP)
    const onTop = dTop < 1e-3 && Math.abs(local.x - 50) < 1e-2
    const onLeft = dLeft < 1e-3 && Math.abs(local.y - 50) < 1e-2
    expect(onTop || onLeft).toBe(true)
  })

  it('an unrotated target still exits from the middle of the facing side', () => {
    const t = new TestEditor()
    const target = t.rect(300, 0, 100, 100)
    const arrow = arrowAt(t, { arrowKind: 'elbow', end: { x: 350, y: 50 } })
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    expect(terminal(t, arrow, 'end')).toEqual({ x: 300 - ARROW_GAP, y: 50 })
  })
})
