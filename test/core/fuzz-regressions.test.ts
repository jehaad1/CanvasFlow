/**
 * Minimized regressions for the violations the model-based fuzzer (fuzz-editor.test.ts) found.
 * Each test names the invariant that was broken.
 */
import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { ShapeRecord } from '../../src/core/store/records'

const geo = (id: string, pageId: string, extra: Partial<ShapeRecord> = {}) =>
  ({ id, typeName: 'shape', type: 'geo', pageId, parentId: pageId, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { geo: 'rectangle', w: 100, h: 100 }, meta: {}, ...extra }) as ShapeRecord

function everyShapeHasAPage(t: TestEditor) {
  const e = t.editor
  for (const s of e.store.ofType<ShapeRecord>('shape').values()) {
    expect(e.store.get(s.pageId)?.typeName, `page of ${s.id}`).toBe('page')
    if (s.parentId !== s.pageId) expect(e.getShape(s.parentId)?.pageId, `parent page of ${s.id}`).toBe(s.pageId)
  }
}

describe('fuzz regressions: where shapes land', () => {
  it('createShapes ignores a page that does not exist', () => {
    const t = new TestEditor()
    const [id] = t.editor.createShapes([{ type: 'geo', pageId: 'page_nope' }])
    expect(t.editor.getShape(id)!.pageId).toBe(t.editor.currentPageId)
    expect(t.editor.getShape(id)!.parentId).toBe(t.editor.currentPageId)
  })

  it('createShapes puts a shape on the page of its parent, whatever pageId says', () => {
    const t = new TestEditor()
    const e = t.editor
    const first = e.currentPageId
    const second = e.createPage('two', { switchTo: false })
    const frame = e.createShape({ type: 'frame' })
    const [child] = e.createShapes([{ type: 'geo', parentId: frame, pageId: second }])
    expect(e.getShape(child)!.pageId).toBe(first)
    // A parent that is a page of its own decides the page too.
    const [onSecond] = e.createShapes([{ type: 'geo', parentId: second }])
    expect(e.getShape(onSecond)!.pageId).toBe(second)
    expect(e.getShape(onSecond)!.parentId).toBe(second)
    everyShapeHasAPage(t)
  })

  it('createShapes does not make a non-container shape a parent', () => {
    const t = new TestEditor()
    const e = t.editor
    const rect = t.rect(0, 0)
    const [child] = e.createShapes([{ type: 'geo', parentId: rect }])
    expect(e.getShape(child)!.parentId).toBe(e.currentPageId)
    // Neither an asset nor the shape itself.
    const [a] = e.createShapes([{ type: 'geo', parentId: 'document' }])
    expect(e.getShape(a)!.parentId).toBe(e.currentPageId)
    const [b] = e.createShapes([{ type: 'geo', id: 'self', parentId: 'self' }])
    expect(e.getShape(b)!.parentId).toBe(e.currentPageId)
  })

  it('reparentShapes refuses a parent that is not a container', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    e.reparentShapes([a], b)
    expect(e.getShape(a)!.parentId).toBe(e.currentPageId)
  })

  it('putContent into a page that does not exist pastes nothing', () => {
    const t = new TestEditor()
    const e = t.editor
    t.rect(0, 0)
    const content = e.getContent(e.getCurrentPageShapes().map((s) => s.id))!
    const before = e.store.ofType('shape').size
    expect(e.putContent(content, { pageId: 'page_nope' })).toEqual([])
    expect(e.store.ofType('shape').size).toBe(before)
  })
})

describe('fuzz regressions: numbers that must stay usable', () => {
  it('updateShapes keeps the old prop when the new one is NaN, Infinity or undefined', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(0, 0, 100, 60)
    e.updateShapes([{ id, props: { w: NaN, h: Infinity } }])
    expect(e.getShape(id)!.props).toMatchObject({ w: 100, h: 60 })
    e.updateShapes([{ id, props: { w: undefined, color: undefined } }])
    expect(e.getShape(id)!.props).toMatchObject({ w: 100, color: 'black' })
  })

  it('a point prop needs both coordinates and finite ones', () => {
    const t = new TestEditor()
    const e = t.editor
    const [id] = e.createShapes([{ type: 'arrow' }])
    const before = e.getShape(id)!.props.start
    e.updateShapes([{ id, props: { start: { x: 5 } as never } }])
    e.updateShapes([{ id, props: { end: { x: 1, y: NaN } } }])
    e.updateShapes([{ id, props: { mid: [{ x: 1, y: 2 }, { x: Infinity, y: 0 }] } }])
    const s = e.getShape(id)!
    expect(s.props.start).toEqual(before)
    expect(s.props.end).toEqual({ x: 100, y: 0 })
    expect(s.props.mid).toEqual([])
    expect(e.getShapePageBounds(s)!.w).toBeGreaterThan(0)
  })

  it('createShapes starts from the default when a prop is not a usable number', () => {
    const t = new TestEditor()
    const [id] = t.editor.createShapes([{ type: 'geo', props: { w: NaN, h: 1e300 } as never }])
    expect(t.editor.getShape(id)!.props).toMatchObject({ w: 160, h: 100 })
  })

  it('opacity is clamped into 0..1 and positions beyond the limit are refused', () => {
    const t = new TestEditor()
    const e = t.editor
    const [id] = e.createShapes([{ type: 'geo', opacity: -5, x: 10 }])
    expect(e.getShape(id)!.opacity).toBe(0)
    e.updateShapes([{ id, opacity: 7 }])
    expect(e.getShape(id)!.opacity).toBe(1)
    e.updateShapes([{ id, x: 1e308 }])
    expect(e.getShape(id)!.x).toBe(10)
  })

  it('a move that would overflow leaves the shape where it was', () => {
    const t = new TestEditor()
    const e = t.editor
    const [id] = e.createShapes([{ type: 'geo', x: 1e15 }])
    e.nudgeShapes([id], 16, 0)
    expect(Number.isFinite(e.getShape(id)!.x)).toBe(true)
    expect(e.getShape(id)!.x).toBeLessThanOrEqual(1e15)
    // A duplicate is written without side effects: it is held to the same limit.
    e.select(id)
    const [copy] = e.duplicateShapes()
    expect(e.getShape(copy)!.x).toBeLessThanOrEqual(1e15)
  })

  it('a huge prop (a stroke scale) cannot push bounds to Infinity', () => {
    const t = new TestEditor()
    const e = t.editor
    const [id] = e.createShapes([{ type: 'highlight', props: { points: [{ x: 0, y: 0, z: 0.5 }, { x: 10, y: 10, z: 0.5 }] } }])
    e.updateShapes([{ id, props: { scale: 1e308 } }])
    const b = e.getShapeVisualPageBounds(id)!
    expect(Number.isFinite(b.w) && Number.isFinite(b.h)).toBe(true)
  })

  it('records from a peer or a file get the same guard', () => {
    const t = new TestEditor()
    const e = t.editor
    const bad = geo('peer', e.currentPageId, { x: 1e308, opacity: 4, props: { geo: 'rectangle', w: 1e308, h: 40 } as never })
    const [clean] = e.cleanRemoteRecords([bad]) as ShapeRecord[]
    expect(clean!.x).toBe(0)
    expect(clean!.opacity).toBe(1)
    expect(clean!.props).toMatchObject({ w: 160, h: 40 })
  })

  it('an arrow bound with an absurd anchor to a very thin shape stays finite', () => {
    const t = new TestEditor()
    const e = t.editor
    const target = t.rect(0, 0, 100, 0.5)
    const [arrow] = e.createShapes([{ type: 'arrow', x: 300, y: 0 }])
    e.bindArrow(arrow, 'start', target, { x: 0, y: -1e308 }, true)
    e.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, true)
    const p = e.getShape(arrow)!.props as { start: { x: number; y: number }; end: { x: number; y: number } }
    for (const v of [p.start.x, p.start.y, p.end.x, p.end.y]) expect(Number.isFinite(v)).toBe(true)
  })

  it('an arrow ~1e14 away from the origin does not chase its own rounding error forever', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(167.2, 155.9, 100, 100)
    const b = t.rect(110813260130453.98, 177.59, 100, 100)
    const [arrow] = e.createShapes([
      { type: 'arrow', x: 110813260130031.62, y: 275.68, rotation: 1.5667181054906538, props: { arrowKind: 'curved', start: { x: 277.97, y: 465.97 }, end: { x: 134.85, y: 294.77 } } as never },
    ])
    // Each write moved the end by one float step at this magnitude, which triggered the next write without end (stack overflow).
    expect(() => {
      e.bindArrow(arrow, 'start', a, { x: 0.5845532718042625, y: 0.6502569916892131 }, true)
      e.bindArrow(arrow, 'end', b, { x: 0.7668254379028573, y: 0.5855653288706976 }, false)
      e.updateShapes([{ id: b, x: 110813260130031.62 + 358.2 }])
    }).not.toThrow()
  })
})

describe('fuzz regressions: editor state must point at what exists', () => {
  it('focusGroup ignores a group nobody belongs to', () => {
    const t = new TestEditor()
    const e = t.editor
    e.focusGroup('group_nope')
    expect(e.state.focusedGroupId).toBeNull()
  })

  it('the entered group is left when an undo dissolves it', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    const gid = e.groupShapes([a, b])!
    e.focusGroup(gid)
    expect(e.state.focusedGroupId).toBe(gid)
    e.undo()
    expect(e.state.focusedGroupId).toBeNull()
  })

  it('a shape moved to another page leaves the selection and the hover', () => {
    const t = new TestEditor()
    const e = t.editor
    const other = e.createPage('two', { switchTo: false })
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    e.select(a, b)
    e.updateState({ hoveredId: a })
    e.reparentShapes([a], other)
    expect(e.getSelectedIds()).toEqual([b])
    expect(e.state.hoveredId).toBeNull()
  })

  it('deleting a shape clears the drop and binding highlights that pointed at it', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    e.updateState({ dropTargetId: a, bindingTargetId: a })
    e.deleteShapes([a])
    expect(e.state.dropTargetId).toBeNull()
    expect(e.state.bindingTargetId).toBeNull()
  })

  it('startEditing does not leave an edit open on a shape the tool change rolled back', () => {
    const t = new TestEditor()
    const e = t.editor
    e.setTool('arrow')
    t.pointerDown(100, 100).pointerUp(100, 100)
    expect(e.state.toolPath).toBe('arrow.placing')
    // Made inside the open gesture, so leaving the tool takes it away again.
    const id = e.createShape({ type: 'geo' })
    e.startEditing(id)
    const editing = e.state.editingId
    expect(editing === null || !!e.getShape(editing)).toBe(true)
  })

  it('erasing: ids marked for erasing are dropped with the shape and cleared when the tool changes', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0, 100, 100)
    const b = t.rect(300, 0, 100, 100)
    e.setTool('eraser')
    t.pointerDown(50, 50)
    expect(e.state.erasingIds).toEqual([a])
    e.deleteShapes([a])
    t.pointerMove(350, 50)
    expect(e.state.erasingIds.every((id) => !!e.getShape(id))).toBe(true)
    expect(e.state.erasingIds).toEqual([b])
    e.setTool('note')
    expect(e.state.erasingIds).toEqual([])
  })
})

describe('fuzz regressions: groups live on one page', () => {
  it('groupShapes leaves out shapes of another page', () => {
    const t = new TestEditor()
    const e = t.editor
    const here = t.rect(0, 0)
    const other = e.createPage('two', { switchTo: false })
    e.store.put([geo('elsewhere', other)])
    expect(e.groupShapes([here, 'elsewhere'])).toBeNull()
    expect(e.getShape('elsewhere')!.groupIds).toEqual([])
  })

  it('moving one member to another page takes it out of the group, and a lone member dissolves it', () => {
    const t = new TestEditor()
    const e = t.editor
    const other = e.createPage('two', { switchTo: false })
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    e.groupShapes([a, b])
    e.reparentShapes([a], other)
    expect(e.getShape(a)!.groupIds).toEqual([])
    expect(e.getShape(b)!.groupIds).toEqual([])
  })

  it('moving a whole group to another page keeps it together', () => {
    const t = new TestEditor()
    const e = t.editor
    const other = e.createPage('two', { switchTo: false })
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    const gid = e.groupShapes([a, b])!
    e.reparentShapes([a, b], other)
    expect(e.getShape(a)!.groupIds).toEqual([gid])
    expect(e.getShape(b)!.groupIds).toEqual([gid])
  })
})

describe('fuzz regressions: gestures and history', () => {
  it('turning read-only on in the middle of a drag cancels the drag', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(100, 100, 100, 100)
    t.pointerDown(150, 150).pointerMove(200, 200).pointerMove(260, 260)
    expect(e.state.toolPath).toBe('select.translating')
    e.setReadonly(true)
    t.pointerMove(400, 400).pointerUp(400, 400)
    expect(e.getShape(id)!.x).toBe(100)
    expect(e.getShape(id)!.y).toBe(100)
    expect(e.history.isOpen).toBe(false)
  })

  it('undo after a peer added a shape to the page that is being un-created does not leave it on a missing page', () => {
    const t = new TestEditor()
    const e = t.editor
    const page = e.createPage('mine')
    e.mergeRemoteChanges(() => e.store.put([geo('peer', page)]))
    e.undo()
    expect(e.store.has(page)).toBe(false)
    everyShapeHasAPage(t)
    expect(e.store.has('peer')).toBe(false)
  })

  it('redo does not bring back a binding to a shape a peer deleted', () => {
    const t = new TestEditor()
    const e = t.editor
    const target = t.rect(0, 0, 100, 100)
    const [arrow] = e.createShapes([{ type: 'arrow', x: 300, y: 0 }])
    e.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, true)
    e.undo()
    e.mergeRemoteChanges(() => e.store.remove([target]))
    e.redo()
    for (const b of e.store.ofType('binding').values()) {
      expect(e.getShape((b as { toId: string }).toId)).toBeTruthy()
    }
  })
  it('a change made while a gesture step is open ends the redo line, so redo cannot restore stale sibling indexes', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    e.sendToBack([b])
    e.undo()
    expect(e.canRedo).toBe(true)
    // A gesture (a line being placed) keeps its step open while the document changes: a new top shape takes the index the
    // undone reorder is about to restore.
    e.history.begin('gesture')
    const [c] = e.createShapes([{ type: 'geo', x: 400, y: 0 }])
    expect(e.canRedo).toBe(false)
    e.redo()
    e.history.end()
    const idx = [a, b, c].map((id) => e.getShape(id)!.index)
    expect(new Set(idx).size).toBe(3)
    expect(e.canRedo).toBe(false)
  })

  it('a canceled gesture step gives the redo line back', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    e.nudgeShapes([a], 10, 0)
    e.undo()
    e.history.begin('drag')
    e.nudgeShapes([a], 0, 30)
    expect(e.canRedo).toBe(false)
    e.history.bail()
    expect(e.canRedo).toBe(true)
    e.redo()
    expect(e.getShape(a)!.x).toBe(10)
  })
})
