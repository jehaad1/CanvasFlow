import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { GeoShape } from '../../src/core/shapes/GeoShape'
import { GroupGeometry } from '../../src/core/geometry/Geometry'

describe('delete + groups', () => {
  it('deleting one member of a group is a single undo step', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    const c = t.rect(400, 0)
    t.editor.groupShapes([a, b, c])
    const undosBefore = t.editor.history.undos.length
    t.editor.deleteShapes([a])
    // Two members remain grouped; delete a second one so the group dissolves.
    t.editor.deleteShapes([b])
    expect(t.editor.getShape(c)!.groupIds).toEqual([])
    expect(t.editor.history.undos.length).toBe(undosBefore + 2)
    t.editor.undo()
    expect(t.editor.getShape(b)).toBeDefined()
    expect(t.editor.getShape(c)!.groupIds).toHaveLength(1)
  })
})

describe('pages', () => {
  it('setCurrentPage ignores ids that are not pages', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const page = t.editor.currentPageId
    t.editor.setCurrentPage(a)
    expect(t.editor.currentPageId).toBe(page)
  })

  it('does not restore selections of shapes that vanished while on another page', () => {
    const t = new TestEditor()
    const first = t.editor.currentPageId
    const a = t.rect(0, 0)
    t.editor.select(a)
    const second = t.editor.createPage('Two')
    expect(t.editor.currentPageId).toBe(second)
    t.editor.mergeRemoteChanges(() => t.editor.store.remove([a]))
    t.editor.setCurrentPage(first)
    expect(t.editor.getSelectedIds()).toEqual([])
  })

  it('page mutations respect readonly', () => {
    const t = new TestEditor()
    t.editor.setReadonly(true)
    const before = t.editor.getPages().length
    t.editor.createPage('x')
    t.editor.duplicatePage(t.editor.currentPageId)
    expect(t.editor.getPages()).toHaveLength(before)
  })
})

describe('editing + remote changes', () => {
  it('a remote delete of the shape being edited closes the edit and its undo step', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'text', props: { text: 'hi' } })
    t.editor.startEditing(id)
    expect(t.editor.history.isOpen).toBe(true)
    let ended = 0
    t.editor.on('edit-end', () => ended++)
    t.editor.mergeRemoteChanges(() => t.editor.store.remove([id]))
    expect(t.editor.state.editingId).toBeNull()
    expect(t.editor.history.isOpen).toBe(false)
    expect(ended).toBe(1)
  })
})

describe('readonly side effects', () => {
  it('deleteSelected, clearPage and pasteStyles do nothing (and do not toast) in readonly', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 100, 100, { color: 'red' })
    const b = t.rect(200, 0)
    t.editor.select(a)
    t.editor.copyStyles()
    t.editor.select(b)
    t.editor.setReadonly(true)
    const toasts: string[] = []
    t.editor.on('toast', (m) => toasts.push(m.message))
    t.editor.deleteSelected()
    t.editor.clearPage()
    t.editor.pasteStyles()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(2)
    expect((t.editor.getShape(b) as GeoShape).props.color).not.toBe('red')
    expect(toasts).toEqual([])
  })
})

describe('direction', () => {
  it('switching document direction refreshes label geometry of neutral text', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'geo', props: { w: 300, h: 100, text: '123', align: 'start', dir: 'auto' } })
    const labelX = () => {
      const g = t.editor.getShapeGeometry(t.editor.getShape(id)!) as GroupGeometry
      return g.children.find((c) => c.isLabel)!.bounds.x
    }
    const ltr = labelX()
    t.editor.setDirection('rtl')
    expect(labelX()).toBeGreaterThan(ltr)
  })
})

describe('viewport', () => {
  it('setViewport with degenerate sizes does not re-emit state when nothing changed', () => {
    const t = new TestEditor()
    t.editor.setViewport(0, 0)
    let n = 0
    t.editor.on('state', () => n++)
    t.editor.setViewport(0, 0)
    t.editor.setViewport(-5, 0)
    expect(n).toBe(0)
    expect(t.editor.state.viewport).toEqual({ w: 1, h: 1 })
  })
})

describe('structure', () => {
  it('align, distribute and stack leave locked shapes alone', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 50)
    const c = t.rect(600, 100)
    t.editor.updateShape({ id: c, locked: true })
    t.editor.alignShapes([a, b, c], 'top')
    expect(t.editor.getShape(c)!.y).toBe(100)
    expect(t.editor.getShape(b)!.y).toBe(0)
    t.editor.stackShapes([a, b, c], 'horizontal')
    expect(t.editor.getShape(c)!.x).toBe(600)
  })

  it('frame membership keeps sibling indexes unique when applied inside one batch', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 800, h: 400 } })
    const ids = [t.rect(10, 10, 50, 50), t.rect(100, 10, 50, 50), t.rect(200, 10, 50, 50)]
    t.editor.batch(() => {
      for (const id of ids) t.editor.updateFrameMembership([id])
    })
    const kids = t.editor.getSortedChildren(frame)
    expect(kids.map((k) => k.id).sort()).toEqual([...ids].sort())
    expect(new Set(kids.map((k) => k.index)).size).toBe(3)
  })

  it('hit-testing respects every enclosing frame, not just the nearest', () => {
    const t = new TestEditor()
    const outer = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 200 } })
    const inner = t.editor.createShape({ type: 'frame', x: 100, y: 100, props: { w: 400, h: 400 } })
    const child = t.rect(150, 150, 300, 300)
    t.editor.reparentShapes([inner], outer)
    t.editor.reparentShapes([child], inner)
    // (400, 400) is inside the inner frame but clipped away by the outer one.
    expect(t.editor.getShapeAtPoint({ x: 400, y: 400 })?.id).not.toBe(child)
    expect(t.editor.getShapeAtPoint({ x: 180, y: 180 })?.id).toBe(child)
  })

  it('reparenting to another page moves descendants with it', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 200 } })
    const child = t.rect(10, 10, 50, 50)
    t.editor.reparentShapes([child], frame)
    const page1 = t.editor.currentPageId
    const page2 = t.editor.createPage('Two', { switchTo: false })
    const target = t.editor.createShape({ type: 'frame', pageId: page2, props: { w: 100, h: 100 } })
    t.editor.reparentShapes([frame], target)
    expect(t.editor.getShape(child)!.pageId).toBe(page2)
    expect(t.editor.getPageShapes(page1)).toHaveLength(0)
  })

  it('a new shape under a frame lands on the frame page', () => {
    const t = new TestEditor()
    const page2 = t.editor.createPage('Two', { switchTo: false })
    const frame = t.editor.createShape({ type: 'frame', pageId: page2, props: { w: 100, h: 100 } })
    const id = t.editor.createShape({ type: 'geo', parentId: frame })
    expect(t.editor.getShape(id)!.pageId).toBe(page2)
  })
})

describe('plugins', () => {
  it('a plugin cleanup runs once even when called and then disposed', () => {
    const t = new TestEditor()
    let n = 0
    const off = t.editor.use({ name: 'x', setup: () => () => n++ })
    off()
    off()
    t.editor.dispose()
    expect(n).toBe(1)
  })
})

describe('large selections', () => {
  it('selectAll and isSelected stay fast with thousands of shapes', () => {
    const t = new TestEditor()
    const partials = Array.from({ length: 5000 }, (_, i) => ({ type: 'geo', x: (i % 100) * 120, y: Math.floor(i / 100) * 120, props: { w: 100, h: 100 } }))
    t.editor.createShapes(partials)
    const start = Date.now()
    t.editor.selectAll()
    let n = 0
    for (const s of t.editor.getCurrentPageShapes()) if (t.editor.isSelected(s.id)) n++
    expect(n).toBe(5000)
    expect(Date.now() - start).toBeLessThan(1500)
  })

  it('single updates do not rebuild the page tree', () => {
    const t = new TestEditor()
    const ids = t.editor.createShapes(Array.from({ length: 3000 }, (_, i) => ({ type: 'geo', x: i * 10, y: 0, props: { w: 5, h: 5 } })))
    t.editor.getCurrentPageShapes()
    const start = Date.now()
    for (let i = 0; i < 100; i++) t.editor.updateShape({ id: ids[i]!, x: i + 0.5 })
    expect(Date.now() - start).toBeLessThan(1500)
  })
})
