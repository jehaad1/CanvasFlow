import { describe, expect, it, vi } from 'vitest'
import { createEditor } from '../../src/core/index'
import type { Editor, ShapeRecord } from '../../src/core/index'

/** Every shape is found at its own bounds: what the bounds index holds and what is measured of a shape never part. */
function expectFound(e: Editor) {
  for (const s of e.getCurrentPageRenderingShapes()) {
    const b = e.getShapeVisualPageBounds(s)!
    for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]] as const) {
      expect(e.getShapesNear({ x, y, w: 0, h: 0 }).map((n) => n.id), `${s.type} at ${x},${y}`).toContain(s.id)
    }
  }
}

/** An elbow arrow leaves the turned box by a side its own props do not tell. */
function board() {
  const e = createEditor()
  e.createShapes([
    { id: 'shape:a', type: 'geo', x: 0, y: 0, rotation: Math.PI / 2, props: { w: 100, h: 40 } },
    { id: 'shape:b', type: 'geo', x: 400, y: 60, rotation: 0.9, props: { w: 100, h: 200 } },
    { id: 'shape:arrow', type: 'arrow', x: 0, y: 0, props: { arrowKind: 'elbow', start: { x: 0, y: 0 }, end: { x: 400, y: 60 } } },
  ])
  e.bindArrow('shape:arrow', 'start', 'shape:a', { x: 0.5, y: 0.5 }, false)
  e.bindArrow('shape:arrow', 'end', 'shape:b', { x: 0.5, y: 0.5 }, false)
  return e
}

describe('the bounds index beside what is measured', () => {
  it('an elbow arrow that comes back as the very same record, with other bindings', () => {
    const e = board()
    expectFound(e)
    const arrow = e.getShape('shape:arrow') as ShapeRecord
    const bindings = e.store.ofType('binding')
    const ids = [...bindings.keys()]
    const wide = { ...e.getShapeVisualPageBounds(arrow)! }
    e.store.withoutSideEffects(() => {
      e.store.transact(() => {
        e.store.remove([arrow.id, ...ids])
        e.store.put([arrow])
      })
    })
    expect(e.getShape(arrow.id)).toBe(arrow)
    // One record, one outline: as before this index existed.
    expect(e.getShapeVisualPageBounds(arrow)).toEqual(wide)
    expectFound(e)
  })

  it('an elbow arrow that changes and changes back between two looks', () => {
    const e = board()
    expectFound(e)
    const arrow = e.getShape('shape:arrow') as ShapeRecord
    const ids = [...e.store.ofType('binding').keys()]
    e.store.withoutSideEffects(() => {
      e.store.put([{ ...arrow, props: { ...arrow.props, end: { x: 50, y: 500 } } }])
      e.getShapeVisualPageBounds(arrow.id)
      e.store.remove(ids)
      e.store.put([arrow])
    })
    expectFound(e)
  })
})

describe('undo', () => {
  const kinds: [string, (e: Editor, ids: string[]) => void][] = [
    ['a delete', (e, ids) => e.deleteShapes(ids)],
    ['a new width', (e, ids) => e.updateShapes(ids.map((id) => ({ id, props: { w: 150 } })))],
    ['a restyle', (e, ids) => e.updateShapes(ids.map((id) => ({ id, props: { size: 'xl' } })))],
  ]
  it.each(kinds)('of %s brings shapes back without measuring them again', (_, edit) => {
    const e = createEditor()
    e.createShapes(Array.from({ length: 30 }, (_, i) => ({ type: 'geo', x: i * 120, y: 0, props: { w: 100, h: 80, text: `n ${i}` } })))
    const ids = e.getCurrentPageShapes().map((s) => s.id)
    const before = ids.map((id) => ({ ...e.getShapeVisualPageBounds(id)! }))
    edit(e, ids)
    for (const s of e.getCurrentPageShapes()) e.getShapeVisualPageBounds(s)
    const util = e.getShapeUtil('geo')
    const getGeometry = vi.spyOn(util, 'getGeometry')
    e.undo()
    expect(ids.map((id) => e.getShapeVisualPageBounds(id))).toEqual(before)
    expect(getGeometry).not.toHaveBeenCalled()
    expectFound(e)
  })
})
