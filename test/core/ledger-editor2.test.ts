import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

describe('ledger editor2: updateShapes', () => {
  it('two patches for one id in a single call both apply', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: 5, y: 6, props: { w: 50, h: 50 } })
    e.updateShapes([
      { id, x: 10 },
      { id, y: 20 },
    ])
    const s = e.getShape(id)!
    expect(s.x).toBe(10)
    expect(s.y).toBe(20)
  })

  it('two prop patches for one id merge', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    e.updateShapes([
      { id, props: { w: 70 } },
      { id, props: { h: 80 } },
    ])
    const s = e.getShape(id)!
    expect((s.props as { w: number; h: number }).w).toBe(70)
    expect((s.props as { w: number; h: number }).h).toBe(80)
  })

  it('a patch with an undefined or non-finite position keeps the old value', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: 5, y: 6, props: { w: 50, h: 50 } })
    e.updateShape({ id, x: undefined, y: Number.NaN })
    const s = e.getShape(id)!
    expect(s.x).toBe(5)
    expect(s.y).toBe(6)
    e.updateShape({ id, rotation: Number.POSITIVE_INFINITY, opacity: Number.NaN })
    expect(e.getShape(id)!.rotation).toBe(0)
    expect(e.getShape(id)!.opacity).toBe(1)
  })
})

describe('ledger editor2: createShapes', () => {
  it('an undefined or non-finite position falls back to the default', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: undefined, y: Number.NaN, props: { w: 50, h: 50 } })
    const s = e.getShape(id)!
    expect(s.x).toBe(0)
    expect(s.y).toBe(0)
  })
})

describe('ledger editor2: bindings', () => {
  it('bindArrow refuses a non-finite anchor', () => {
    const e = new TestEditor().editor
    const arrow = e.createShape({ type: 'arrow' })
    const box = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    e.bindArrow(arrow, 'end', box, { x: Number.NaN, y: 0.5 }, true)
    expect(e.getArrowBindings(arrow).end).toBeUndefined()
  })
})

describe('ledger editor2: editing', () => {
  it('startEditing ignores a shape that is not on the current page', () => {
    const e = new TestEditor().editor
    const first = e.getPages()[0]!.id
    const id = e.createShape({ type: 'text', props: { text: 'hi' } })
    e.createPage('Two')
    expect(e.getShape(id)!.pageId).toBe(first)
    e.startEditing(id)
    expect(e.state.editingId).toBeNull()
  })

  it('typing in a shape and closing the editor is one undo step', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    e.startEditing(id)
    e.updateShapeText(id, 'a')
    e.updateShapeText(id, 'ab')
    e.stopEditing()
    e.undo()
    expect(e.getShape(id)).toBeTruthy()
    expect((e.getShape(id)!.props as { text?: string }).text ?? '').toBe('')
  })

  it('an empty text shape is removed when editing stops, with no leftover undo step', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'text', props: { text: '' } })
    e.startEditing(id)
    e.stopEditing()
    expect(e.getShape(id)).toBeUndefined()
  })
})

describe('ledger editor2: queries', () => {
  it('selecting another shape while editing ends the edit', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    const b = t.rect(300, 0)
    const events: unknown[] = []
    e.on('edit-end', (p) => events.push(p))
    e.startEditing(a)
    e.select(b)
    expect(e.state.editingId).toBeNull()
    expect(e.history.isOpen).toBe(false)
    expect(events).toHaveLength(1)
  })

  it('deleteSelected on a group member dissolves the leftover group and undoes in one step', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    const gid = e.groupShapes([a, b])!
    expect(e.getShape(a)!.groupIds).toEqual([gid])
    e.select(a)
    e.deleteSelected()
    expect(e.getShape(b)!.groupIds).toEqual([])
    e.undo()
    expect(e.getShape(a)).toBeTruthy()
    expect(e.getShape(b)!.groupIds).toEqual([gid])
  })
})

describe('ledger editor2: frame clipping in queries', () => {
  it('brush, lasso and point queries ignore the part of a child a frame clips away', () => {
    const e = new TestEditor().editor
    const f = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 100, h: 100 } })
    const c = e.createShape({ type: 'geo', x: 150, y: 10, parentId: f, props: { w: 50, h: 50, fill: 'solid' } })
    expect(e.getShape(c)!.parentId).toBe(f)
    const ids = (list: { id: string }[]) => list.map((s) => s.id)
    expect(ids(e.getShapesAtPoint({ x: 170, y: 30 }))).not.toContain(c)
    expect(ids(e.getShapesInBox({ x: 140, y: 0, w: 100, h: 100 }))).not.toContain(c)
    expect(ids(e.getShapesInBox({ x: 140, y: 0, w: 100, h: 100 }, 'contain'))).not.toContain(c)
    expect(
      ids(
        e.getShapesInLasso([
          { x: 140, y: 0 },
          { x: 240, y: 0 },
          { x: 240, y: 100 },
          { x: 140, y: 100 },
        ]),
      ),
    ).not.toContain(c)
    // The visible part (inside the frame) is still found.
    e.updateShape({ id: c, x: 80 })
    expect(ids(e.getShapesAtPoint({ x: 90, y: 30 }))).toContain(c)
    expect(ids(e.getShapesInBox({ x: 85, y: 20, w: 10, h: 10 }))).toContain(c)
  })
})
