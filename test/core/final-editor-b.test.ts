import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

const geo = (e: ReturnType<typeof mk>, x: number, y = 0, extra: object = {}) =>
  e.createShape({ type: 'geo', x, y, props: { w: 50, h: 50, fill: 'none' }, ...extra })
const mk = () => new TestEditor().editor

describe('groupShapes', () => {
  it('keeps the group on members whose z-order changes', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    const c = geo(e, 200)
    const d = geo(e, 300)
    const gid = e.groupShapes([a, c])!
    // Order becomes b, a, c, d: `a` moved, and must still carry the group.
    expect(e.getShape(a)!.groupIds).toEqual([gid])
    expect(e.getShape(c)!.groupIds).toEqual([gid])
    expect(e.getShape(b)!.groupIds).toEqual([])
    expect(e.getShape(d)!.groupIds).toEqual([])
  })

  it('duplicate ids do not make a one-member group', () => {
    const e = mk()
    const a = geo(e, 0)
    expect(e.groupShapes([a, a])).toBeNull()
    expect(e.getShape(a)!.groupIds).toEqual([])
  })

  it('skips locked shapes', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100, 0, { locked: true })
    expect(e.groupShapes([a, b])).toBeNull()
  })
})

describe('duplicate and paste', () => {
  it('a duplicate of a frame child stays in the frame', () => {
    const e = mk()
    const frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 400, h: 400 } })
    const child = geo(e, 10, 10, { parentId: frame })
    const [dup] = e.duplicateShapes([child])
    expect(e.getShape(dup!)!.parentId).toBe(frame)
  })

  it('duplicating one member of a group does not create a one-member group', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    e.groupShapes([a, b])
    const [dup] = e.duplicateShapes([a])
    expect(e.getShape(dup!)!.groupIds).toEqual([])
  })

  it('duplicating a whole group keeps the new group', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    e.groupShapes([a, b])
    const ids = e.duplicateShapes([a, b])
    const g = e.getShape(ids[0]!)!.groupIds
    expect(g.length).toBe(1)
    expect(e.getShape(ids[1]!)!.groupIds).toEqual(g)
  })

  it('two pastes inside one batch get distinct indexes', () => {
    const e = mk()
    const a = geo(e, 0)
    const content = e.getContent([a])!
    let ids: string[] = []
    e.batch(() => {
      ids = [...e.putContent(content, { select: false }), ...e.putContent(content, { select: false })]
    })
    const idx = ids.map((id) => e.getShape(id)!.index)
    expect(new Set(idx).size).toBe(2)
    expect(idx[1]! > idx[0]!).toBe(true)
  })

  it('cut leaves locked shapes in place and out of the clipboard', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100, 0, { locked: true })
    e.cut([a, b])
    expect(e.getShape(a)).toBeUndefined()
    expect(e.getShape(b)).toBeDefined()
    expect(e.clipboard!.shapes.map((s) => s.id)).toEqual([a])
  })
})

describe('moveShapeToIndex', () => {
  it('does not reorder a shape when the move into the target is refused', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    const c = geo(e, 200)
    e.moveShapeToIndex(c, 'shape:does-not-exist', 0)
    expect(e.getSortedChildren(e.getShape(a)!.parentId).map((s) => s.id)).toEqual([a, b, c])
  })

  it('ignores a non-finite position', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    const c = geo(e, 200)
    e.moveShapeToIndex(c, e.getShape(a)!.parentId, Number.NaN)
    const order = e.getSortedChildren(e.getShape(a)!.parentId).map((s) => s.id)
    expect(order).toEqual([a, b, c])
  })

  it('refuses to move a frame into its own descendant', () => {
    const e = mk()
    const outer = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 400, h: 400 } })
    const inner = e.createShape({ type: 'frame', x: 10, y: 10, parentId: outer, props: { w: 100, h: 100 } })
    e.moveShapeToIndex(outer, inner, 0)
    expect(e.getSortedChildren(e.getShape(outer)!.parentId).map((s) => s.id)).toEqual([outer])
    expect(e.getShape(outer)!.parentId).toBe(e.getShape(outer)!.pageId)
    expect(e.getShape(inner)!.parentId).toBe(outer)
  })
})

describe('reparentShapes', () => {
  it('a child listed with its parent is not pulled back under it by the parent subtree', () => {
    const e = mk()
    const frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 400, h: 400 } })
    const child = geo(e, 10, 10, { parentId: frame })
    const page2 = e.createPage('Two')
    e.reparentShapes([child, frame], page2)
    expect(e.getShape(frame)!.parentId).toBe(page2)
    expect(e.getShape(child)!.parentId).toBe(page2)
  })
})

describe('non-finite inputs', () => {
  it('nudge and stack ignore NaN', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    e.nudgeShapes([a], Number.NaN, 5)
    expect(Number.isFinite(e.getShape(a)!.x)).toBe(true)
    e.stackShapes([a, b], 'horizontal', Number.NaN)
    expect(Number.isFinite(e.getShape(b)!.x)).toBe(true)
    e.rotateShapesBy([a], Number.NaN)
    expect(Number.isFinite(e.getShape(a)!.rotation)).toBe(true)
  })
})

describe('locked shapes in the selection', () => {
  it('style, opacity and paste styles skip locked shapes', () => {
    const e = mk()
    const a = geo(e, 0, 0, { locked: true })
    e.select(a)
    e.setStyle('color', 'red')
    expect((e.getShape(a)!.props as { color: string }).color).not.toBe('red')
    e.setOpacity(0.3)
    expect(e.getShape(a)!.opacity).toBe(1)
  })
})

describe('read-only', () => {
  it('bindArrow, unbindArrow and updateShapeText do nothing', () => {
    const e = mk()
    const a = geo(e, 0)
    const arrow = e.createShape({ type: 'arrow', x: 0, y: 0 })
    const text = e.createShape({ type: 'text', x: 0, y: 200, props: { text: 'hi' } })
    e.setReadonly(true)
    e.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    expect(e.getBindingsFromShape(arrow).length).toBe(0)
    e.updateShapeText(text, 'changed')
    expect((e.getShape(text)!.props as { text: string }).text).toBe('hi')
  })
})

describe('editing', () => {
  it('removing an emptied text dissolves a group it leaves with one member', () => {
    const e = mk()
    const a = geo(e, 0)
    const t = e.createShape({ type: 'text', x: 100, y: 0, props: { text: '' } })
    e.groupShapes([a, t])
    e.startEditing(t)
    e.stopEditing()
    expect(e.getShape(t)).toBeUndefined()
    expect(e.getShape(a)!.groupIds).toEqual([])
  })
})

describe('loadSnapshot', () => {
  it('drops a focused group that is not in the loaded document', () => {
    const e = mk()
    const a = geo(e, 0)
    const b = geo(e, 100)
    const gid = e.groupShapes([a, b])!
    e.updateState({ focusedGroupId: gid } as never)
    const snap = e.getSnapshot()
    const e2 = mk()
    e2.updateState({ focusedGroupId: 'group:stale', hoveredId: 'shape:stale' } as never)
    e2.loadSnapshot(snap)
    expect(e2.state.focusedGroupId).not.toBe('group:stale')
    expect(e2.state.hoveredId).toBeNull()
  })
})

describe('reorder and locked shapes', () => {
  it('bring to front / send to back leave a locked shape in place', () => {
    const e = new TestEditor().editor
    const a = e.createShape({ type: 'geo', x: 0, y: 0 })
    const b = e.createShape({ type: 'geo', x: 10, y: 0 })
    e.updateShape({ id: a, locked: true })
    e.bringToFront([a])
    expect(e.getCurrentPageShapes().map((s) => s.id)).toEqual([a, b])
    e.sendToBack([b])
    expect(e.getCurrentPageShapes().map((s) => s.id)).toEqual([b, a])
  })
})

describe('arrow bindings from outside', () => {
  it('a binding with no props or a bad terminal is ignored instead of throwing', () => {
    const e = new TestEditor().editor
    const arrow = e.createShape({ type: 'arrow', x: 0, y: 0 })
    const box = e.createShape({ type: 'geo', x: 200, y: 0 })
    e.store.put([
      { id: 'binding:bad1', typeName: 'binding', type: 'arrow', fromId: arrow, toId: box, props: null, meta: {} } as never,
      { id: 'binding:bad2', typeName: 'binding', type: 'arrow', fromId: arrow, toId: box, props: { terminal: 'middle' }, meta: {} } as never,
    ])
    expect(() => e.getArrowBindings(arrow)).not.toThrow()
    expect(e.getArrowBindings(arrow)).toEqual({})
    expect(() => e.updateShapes([{ id: box, x: 250 }])).not.toThrow()
  })
})

describe('clearPage and locked shapes', () => {
  it('keeps locked shapes and says so', () => {
    const e = new TestEditor().editor
    const a = e.createShape({ type: 'geo', x: 0, y: 0 })
    const b = e.createShape({ type: 'geo', x: 200, y: 0 })
    e.updateShape({ id: b, locked: true })
    const toasts: string[] = []
    e.on('toast', (t) => toasts.push(t.message))
    e.clearPage()
    expect(e.getCurrentPageShapes().map((s) => s.id)).toEqual([b])
    expect(e.getShape(a)).toBeUndefined()
    expect(toasts[0]).toBe('Canvas cleared, 1 locked shape kept')
  })
})

describe('reparenting across pages', () => {
  it('drops arrow bindings the move split between pages, and keeps the rest', () => {
    const e = new TestEditor().editor
    const page1 = e.state.currentPageId
    const page2 = e.createPage('two', { switchTo: false })
    const arrow = e.createShape({ type: 'arrow', x: 0, y: 0 })
    const target = e.createShape({ type: 'geo', x: 200, y: 0 })
    const other = e.createShape({ type: 'geo', x: 400, y: 0 })
    e.bindArrow(arrow, 'start', target, { x: 0.5, y: 0.5 }, true)
    e.bindArrow(arrow, 'end', other, { x: 0.5, y: 0.5 }, true)
    e.reparentShapes([target], page2)
    expect(e.getShape(target)!.pageId).toBe(page2)
    expect(e.getShape(arrow)!.pageId).toBe(page1)
    const b = e.getArrowBindings(arrow)
    expect(b.start).toBeUndefined()
    expect(b.end?.toId).toBe(other)
    // Together on the new page the binding survives.
    e.reparentShapes([arrow, other], page2)
    e.bindArrow(arrow, 'start', target, { x: 0.5, y: 0.5 }, true)
    expect(e.getArrowBindings(arrow).start?.toId).toBe(target)
  })
})
