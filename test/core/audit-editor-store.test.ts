import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { BindingRecord } from '../../src/core/store/records'

const ids = (list: BindingRecord[]) => list.map((b) => b.id).sort()

describe('binding lookups', () => {
  const setup = () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    const arrow = e.createShape({ type: 'arrow', props: { start: { x: 50, y: 50 }, end: { x: 350, y: 50 } } })
    return { t, e, a, b, arrow }
  }

  it('follow creation, update and removal of a binding', () => {
    const { e, a, b, arrow } = setup()
    // Ask before any binding exists, so the index is built from nothing and has to follow later writes.
    expect(e.getBindingsToShape(a)).toEqual([])
    e.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    e.bindArrow(arrow, 'end', b, { x: 0.5, y: 0.5 }, false)
    expect(e.getBindingsFromShape(arrow)).toHaveLength(2)
    expect(e.getBindingsToShape(a)).toHaveLength(1)
    expect(e.getBindingsToShape(b)).toHaveLength(1)
    // Rebinding an end to the other shape moves it between the lists.
    e.bindArrow(arrow, 'start', b, { x: 0.5, y: 0.5 }, false)
    expect(e.getBindingsToShape(a)).toHaveLength(0)
    expect(e.getBindingsToShape(b)).toHaveLength(2)
    e.unbindArrow(arrow, 'end')
    expect(e.getBindingsFromShape(arrow)).toHaveLength(1)
    e.deleteShapes([b])
    expect(e.getBindingsFromShape(arrow)).toEqual([])
    expect(e.getBindingsToShape(b)).toEqual([])
  })

  it('follow undo, redo, a remote change and a reload (writes made without side effects)', () => {
    const { e, a, b, arrow } = setup()
    e.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    expect(e.getBindingsToShape(a)).toHaveLength(1)
    e.undo()
    expect(e.getBindingsToShape(a)).toHaveLength(0)
    e.redo()
    expect(e.getBindingsToShape(a)).toHaveLength(1)
    const mine = e.getBindingsFromShape(arrow)[0]!
    e.mergeRemoteChanges(() => e.store.put([{ ...mine, id: 'binding:remote', toId: b, props: { ...mine.props, terminal: 'end' } } as BindingRecord]))
    expect(ids(e.getBindingsFromShape(arrow))).toEqual([mine.id, 'binding:remote'].sort())
    expect(e.getBindingsToShape(b).map((x) => x.id)).toEqual(['binding:remote'])
    e.loadSnapshot(e.getSnapshot())
    expect(e.getBindingsFromShape(arrow)).toHaveLength(2)
    e.loadSnapshot({ ...e.getSnapshot(), records: e.getSnapshot().records.filter((r) => r.typeName !== 'binding') })
    expect(e.getBindingsFromShape(arrow)).toEqual([])
  })

  it('see a binding written earlier in the same transaction, and a list handed out stays as it was', () => {
    const { e, a, arrow } = setup()
    e.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    const before = e.getBindingsToShape(a)
    expect(before).toHaveLength(1)
    e.batch(() => {
      e.store.put([{ id: 'binding:extra', typeName: 'binding', type: 'arrow', fromId: arrow, toId: a, props: { terminal: 'end', anchor: { x: 0.5, y: 0.5 }, isPrecise: false }, meta: {} } as BindingRecord])
      expect(e.getBindingsToShape(a)).toHaveLength(2)
    })
    expect(before).toHaveLength(1)
  })
})
