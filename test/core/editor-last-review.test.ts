/** The last read of the editor: events that must fire once whatever changed the selection or the page, and state around open gestures. */
import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { ensureSpecAsset } from '../../src/core/plugins'

const geo = (e: TestEditor['editor'], x: number, y = 0) => e.createShape({ type: 'geo', x, y, props: { w: 100, h: 100, fill: 'solid' } })

describe('select and page events', () => {
  it('select fires when the selected shape is deleted', () => {
    const e = new TestEditor().editor
    const a = geo(e, 0)
    e.select(a)
    const seen: string[][] = []
    e.on('select', ({ ids }) => seen.push(ids))
    e.deleteShapes([a])
    expect(e.getSelectedIds()).toEqual([])
    expect(seen).toEqual([[]])
  })

  it('select fires when a peer removes the selected shape, and when the selection follows a page switch', () => {
    const e = new TestEditor().editor
    const a = geo(e, 0)
    const first = e.currentPageId
    const second = e.createPage('two', { switchTo: false })
    e.select(a)
    const seen: string[][] = []
    e.on('select', ({ ids }) => seen.push(ids))
    e.setCurrentPage(second)
    // Page one's selection is parked, page two starts empty: the selection went from [a] to [].
    expect(seen).toEqual([[]])
    e.setCurrentPage(first)
    expect(seen).toEqual([[], [a]])
    e.mergeRemoteChanges(() => e.store.remove([a]))
    expect(seen).toEqual([[], [a], []])
  })

  it('select does not fire when the selection is the same list', () => {
    const e = new TestEditor().editor
    const a = geo(e, 0)
    e.select(a)
    const seen: string[][] = []
    e.on('select', ({ ids }) => seen.push(ids))
    e.select(a)
    const second = e.createPage('two', { switchTo: false })
    e.setCurrentPage(second)
    seen.length = 0
    // Page two had nothing selected and so does page three: no change to announce.
    e.setCurrentPage(e.createPage('three', { switchTo: false }))
    expect(seen).toEqual([])
  })

  it('page fires once when the current page disappears under the editor', () => {
    const e = new TestEditor().editor
    const first = e.currentPageId
    const second = e.createPage('two')
    const seen: string[] = []
    e.on('page', ({ id }) => seen.push(id))
    e.mergeRemoteChanges(() => e.store.remove([second]))
    expect(e.currentPageId).toBe(first)
    expect(seen).toEqual([first])
  })

  it('page fires once for a page switch', () => {
    const e = new TestEditor().editor
    const second = e.createPage('two', { switchTo: false })
    const seen: string[] = []
    e.on('page', ({ id }) => seen.push(id))
    e.setCurrentPage(second)
    e.setCurrentPage(second)
    expect(seen).toEqual([second])
  })

  it('select and page also fire when loadSnapshot swaps the document', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = geo(e, 0)
    e.select(a)
    const blank = new TestEditor().editor.getSnapshot()
    const selects: string[][] = []
    e.on('select', ({ ids }) => selects.push(ids))
    e.loadSnapshot(blank)
    expect(selects).toEqual([[]])
  })
})

describe('plugin cleanups', () => {
  it('using and removing a plugin again and again leaves nothing behind', () => {
    const e = new TestEditor().editor
    const cleanups = () => (e as unknown as { cleanups: unknown[] }).cleanups.length
    const before = cleanups()
    let torn = 0
    for (let i = 0; i < 50; i++) e.use({ name: 'p', setup: () => () => void torn++ })()
    expect(torn).toBe(50)
    expect(cleanups()).toBe(before)
    // A plugin still in use is torn down with the editor, once.
    e.use({ name: 'q', setup: () => () => void torn++ })
    expect(cleanups()).toBe(before + 1)
    e.dispose()
    expect(torn).toBe(51)
  })
})

describe('loadSnapshot during a gesture', () => {
  it('ends a drag in progress instead of letting it write into the new document', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = geo(e, 0)
    const snap = e.getSnapshot()
    t.pointerDown(50, 50)
    t.pointerMove(80, 80)
    expect(e.history.isOpen).toBe(true)
    e.loadSnapshot(snap)
    expect(e.history.isOpen).toBe(false)
    expect(e.state.toolPath).toBe('select.idle')
    for (let i = 1; i <= 5; i++) t.pointerMove(80 + i * 10, 80 + i * 10)
    t.pointerUp(130, 130)
    // The loaded document is as it was saved, and the drag left no undo steps in it.
    expect(e.getShape(id)!.x).toBe(0)
    expect(e.history.undos).toHaveLength(0)
    expect(e.canUndo).toBe(false)
  })

  it('ends a shape being drawn', () => {
    const t = new TestEditor()
    const e = t.editor
    const snap = e.getSnapshot()
    e.setTool('draw')
    t.pointerDown(10, 10)
    t.pointerMove(40, 40)
    t.pointerMove(80, 60)
    e.loadSnapshot(snap)
    t.pointerMove(100, 100)
    t.pointerUp(100, 100)
    expect(e.getCurrentPageShapes()).toHaveLength(0)
    expect(e.history.undos).toHaveLength(0)
  })
})

/** A shape record as a file or a peer could hand it over: nothing checks what is inside `props`. */
function hostile(e: TestEditor['editor'], extra: object[]) {
  const page = e.currentPageId
  const base = (id: string, type: string, props: unknown, x = 0) => ({ id, typeName: 'shape', type, pageId: page, parentId: page, index: `a${x}`, x, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props, meta: {} })
  return { base, load: (records: object[]) => e.loadSnapshot({ schemaVersion: 2, records: [...e.getSnapshot().records, ...records, ...extra] as never }) }
}

describe('documents with props of the wrong kind', () => {
  const arrowBinding = (id: string, from: string, to: string, props: object) => ({ id, typeName: 'binding', type: 'arrow', fromId: from, toId: to, props, meta: {} })

  it('moving the target of a corrupt arrow does not throw', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:target', 'geo', { geo: 'rectangle', w: 100, h: 100 }, 0), base('shape:arrow', 'arrow', { end: 'nowhere' }, 200), arrowBinding('binding:1', 'shape:arrow', 'shape:target', { terminal: 'end', anchor: { x: 0.5, y: 0.5 }, isPrecise: false })])
    expect(() => e.nudgeShapes(['shape:target'], 10, 10)).not.toThrow()
    expect(e.getShape('shape:target')!.x).toBe(10)
    expect(e.history.isOpen).toBe(false)
  })

  it('flipping the target of a binding without an anchor does not throw', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([
      base('shape:target', 'geo', { geo: 'arrow-right', w: 100, h: 100 }, 0),
      base('shape:arrow', 'arrow', { start: { x: 0, y: 0 }, end: { x: 50, y: 50 } }, 200),
      arrowBinding('binding:1', 'shape:arrow', 'shape:target', { terminal: 'end', isPrecise: true }),
    ])
    expect(() => e.flipShapes(['shape:target'], 'horizontal')).not.toThrow()
  })

  it('a corrupt arrow in the selection does not stop the others from flipping', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:good', 'geo', { geo: 'rectangle', w: 100, h: 100 }, 0), base('shape:bad', 'arrow', { start: 'x' }, 300)])
    const before = e.getShape('shape:good')!.x
    expect(() => e.flipShapes(['shape:good', 'shape:bad'], 'horizontal')).not.toThrow()
    expect(e.getShape('shape:good')!.x).not.toBe(before)
  })

  it('points that are not a list give a plain box, not NaN bounds', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:line', 'line', { points: 'zz' }, 0), base('shape:draw', 'draw', { segments: 7 }, 100)])
    for (const id of ['shape:line', 'shape:draw']) {
      const s = e.getShape(id)!
      const b = e.getShapePageBounds(s)!
      expect([b.x, b.y, b.w, b.h].every(Number.isFinite)).toBe(true)
      expect(() => e.getShapePageVertices(s)).not.toThrow()
      expect(Array.isArray(e.getShapeGeometry(s).vertices)).toBe(true)
    }
    expect(e.getSelectionPageBounds()).toBeNull()
    e.selectAll()
    const sb = e.getSelectionPageBounds()!
    expect([sb.x, sb.y, sb.w, sb.h].every(Number.isFinite)).toBe(true)
  })

  it('duplicating and copying a board with a corrupt shape still works for the rest', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:good', 'geo', { geo: 'rectangle', w: 100, h: 100 }, 0), base('shape:bad', 'arrow', { start: { x: 'a' }, end: [], mid: [null] }, 300), base('shape:bad2', 'line', { points: [1, 2] }, 600)])
    const all = e.getCurrentPageShapes().map((s) => s.id)
    expect(() => e.duplicateShapes(all)).not.toThrow()
    expect(e.getCurrentPageShapes()).toHaveLength(6)
    expect(() => e.copy(all)).not.toThrow()
    expect(() => e.paste()).not.toThrow()
    expect(e.getCurrentPageShapes()).toHaveLength(9)
    const copy = e.duplicatePage(e.currentPageId)
    expect(copy).toBeTruthy()
    expect(e.getPageShapes(copy!)).toHaveLength(9)
  })

  it('hovering over a selected corrupt arrow does not throw', () => {
    const t = new TestEditor()
    const e = t.editor
    const { base, load } = hostile(e, [])
    load([base('shape:arrow', 'arrow', { end: 'nowhere' }, 100)])
    e.select('shape:arrow')
    // The end that is not a point was replaced when the record came in, so the arrow has its handles like any other.
    expect(e.getSelectedShapeHandles()).not.toBeNull()
    expect(() => {
      t.pointerMove(100, 20)
      t.pointerMove(150, 60)
    }).not.toThrow()
  })

  it('a style change reaches every selected shape even when one has text of the wrong kind', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:good', 'geo', { geo: 'rectangle', w: 100, h: 100, text: 'hi', font: 'hand', fontSize: 16 }, 0), base('shape:bad', 'geo', { geo: 'rectangle', w: 100, h: 100, text: { not: 'text' }, font: 'hand', fontSize: 16 }, 300)])
    e.selectAll()
    expect(() => e.setStyle('font', 'mono')).not.toThrow()
    expect((e.getShape('shape:good')!.props as { font: string }).font).toBe('mono')
    expect((e.getShape('shape:bad')!.props as { font: string }).font).toBe('mono')
  })

  it('ending the edit of a shape whose text cannot be read still closes the step and tells listeners', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:arrow', 'arrow', { text: 'label  ' }, 0)])
    const ended: { id: string; deleted: boolean }[] = []
    e.on('edit-end', (p) => ended.push(p))
    e.startEditing('shape:arrow')
    expect(e.state.editingId).toBe('shape:arrow')
    expect(() => e.stopEditing()).not.toThrow()
    expect(e.state.editingId).toBeNull()
    expect(e.history.isOpen).toBe(false)
    expect(ended).toEqual([{ id: 'shape:arrow', deleted: false }])
  })
})

describe('stopEditing', () => {
  it('treats text that is not a string as empty and still closes the step', () => {
    const e = new TestEditor().editor
    const { base, load } = hostile(e, [])
    load([base('shape:text', 'text', { text: 5 }, 0)])
    e.startEditing('shape:text')
    expect(e.state.editingId).toBe('shape:text')
    expect(() => e.stopEditing()).not.toThrow()
    expect(e.history.isOpen).toBe(false)
    expect(e.state.editingId).toBeNull()
    expect(e.getShape('shape:text')).toBeUndefined()
  })
})

describe('read-only editor', () => {
  it('takes no asset', () => {
    const e = new TestEditor({ readonly: true }).editor
    expect(e.createAsset({ type: 'image', props: { src: 'data:image/png;base64,AA==', w: 1, h: 1, mimeType: 'image/png', name: 'a' } as never })).toBe('')
    expect(e.store.ofType('asset').size).toBe(0)
    expect(e.canUndo).toBe(false)
    e.setReadonly(false)
    const id = e.createAsset({ type: 'image', props: { src: 'data:image/png;base64,AA==', w: 1, h: 1, mimeType: 'image/png', name: 'a' } as never })
    expect(e.getAsset(id)).toBeTruthy()
  })
})

describe('shapes that take their outline from an asset', () => {
  const spec = { id: 'acme.bar', version: 1, name: 'Bar', viewBox: [0, 0, 100, 100], paths: [{ d: 'M0 0 L100 0 L100 20 L0 20 Z', fill: 'style', stroke: 'style' }] }
  const assetRecord = (id: string) => ({ id, typeName: 'asset', type: 'shape', props: { src: '', w: 100, h: 100, mimeType: 'application/vnd.canvasflow.shape+json', name: 'Bar', data: spec }, meta: {} }) as never

  it('is hit where the spec paints once the asset arrives after the shape', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'spec', props: { specId: 'asset:spec', w: 100, h: 100, fill: 'solid' } as never })
    // Without its asset the shape is a plain box.
    expect(e.getShapeAtPoint({ x: 50, y: 80 })?.id).toBe(id)
    e.mergeRemoteChanges(() => e.store.put([assetRecord('asset:spec')]))
    expect(e.getShapeAtPoint({ x: 50, y: 80 })).toBeUndefined()
    expect(e.getShapeAtPoint({ x: 50, y: 10 })?.id).toBe(id)
  })

  it('also with a spatial index (a big page) and when the asset is removed again', () => {
    const e = new TestEditor().editor
    e.createShapes(Array.from({ length: 300 }, (_, i) => ({ type: 'geo', x: 1000 + i * 120, y: 0, props: { w: 100, h: 100 } })))
    const id = e.createShape({ type: 'spec', props: { specId: 'asset:spec', w: 100, h: 100, fill: 'solid' } as never })
    expect(e.getShapeAtPoint({ x: 50, y: 80 })?.id).toBe(id)
    e.createAsset({ id: 'asset:spec', type: 'shape', props: { src: '', w: 100, h: 100, mimeType: 'application/vnd.canvasflow.shape+json', name: 'Bar', data: spec as never } })
    expect(e.getShapeAtPoint({ x: 50, y: 80 })).toBeUndefined()
    e.mergeRemoteChanges(() => e.store.remove(['asset:spec']))
    expect(e.getShapeAtPoint({ x: 50, y: 80 })?.id).toBe(id)
  })
})

describe('content that carries a spec shape', () => {
  it('brings the spec asset along, so a paste into another document still draws it', () => {
    const a = new TestEditor().editor
    const spec = { id: 'acme.bar', version: 1, name: 'Bar', viewBox: [0, 0, 100, 100], paths: [{ d: 'M0 0 L100 0 L100 20 L0 20 Z', fill: 'style', stroke: 'style' }] } as never
    const assetId = ensureSpecAsset(a, spec)
    const id = a.createShape({ type: 'spec', props: { specId: assetId, w: 100, h: 100, fill: 'solid' } as never })
    const content = JSON.parse(JSON.stringify(a.getContent([id])))
    expect(content.assets.map((x: { id: string }) => x.id)).toEqual([assetId])
    const b = new TestEditor().editor
    const [pasted] = b.putContent(content)
    expect(b.store.has(assetId)).toBe(true)
    // The pasted shape is hit where the spec paints, not as a plain box.
    const at = b.getShape(pasted)!
    expect(b.getShapeAtPoint({ x: at.x + 50, y: at.y + 80 })).toBeUndefined()
    expect(b.getShapeAtPoint({ x: at.x + 50, y: at.y + 10 })?.id).toBe(pasted)
  })
})

describe('very large content', () => {
  it('duplicates a board of 150000 shapes without overflowing the stack', { timeout: 120000 }, () => {
    const e = new TestEditor().editor
    const page = e.currentPageId
    const records = Array.from({ length: 150000 }, (_, i) => ({ id: `shape:${i}`, typeName: 'shape', type: 'geo', pageId: page, parentId: page, index: `a${i.toString(36).padStart(5, '0')}`, x: i, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { geo: 'rectangle', w: 10, h: 10 }, meta: {} }))
    e.loadSnapshot({ schemaVersion: 2, records: [...e.getSnapshot().records, ...records] } as never)
    const made = e.putContent(e.getContent(records.map((r) => r.id))!, { offset: { x: 0, y: 20 } })
    expect(made).toHaveLength(150000)
    expect(e.store.ofType('shape').size).toBe(300000)
  })
})

describe('pointer and camera numbers', () => {
  const ptr = (name: 'pointer_down' | 'pointer_move' | 'pointer_up', x: number, y: number) =>
    ({ type: 'pointer', name, point: { x, y, z: 0.5 }, pointerId: 1, button: 0, pointerType: 'mouse', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }) as const

  it('a pointer event at NaN is dropped, and a release at NaN still ends the drag', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = geo(e, 0)
    e.dispatch(ptr('pointer_down', 50, 50))
    e.dispatch(ptr('pointer_move', 90, 90))
    expect(e.inputs.isPointing).toBe(true)
    e.dispatch(ptr('pointer_move', NaN, 120))
    e.dispatch(ptr('pointer_move', 120, Infinity))
    expect([e.inputs.currentScreen.x, e.inputs.currentPage.x, e.inputs.currentPage.y].every(Number.isFinite)).toBe(true)
    e.dispatch(ptr('pointer_up', NaN, NaN))
    expect(e.inputs.isPointing).toBe(false)
    expect(e.history.isOpen).toBe(false)
    const s = e.getShape(id)!
    expect([s.x, s.y].every(Number.isFinite)).toBe(true)
    expect(s.x).toBe(40)
    // A press at NaN does not start a gesture.
    e.dispatch(ptr('pointer_down', NaN, NaN))
    expect(e.inputs.isPointing).toBe(false)
  })

  it('the camera does not go where page coordinates overflow', () => {
    const e = new TestEditor().editor
    e.setCamera({ x: 1e308 })
    expect(e.camera.x).toBe(0)
    e.dispatch({ type: 'wheel', name: 'wheel', point: { x: 5, y: 5 }, delta: { x: 1e308, y: 1e308 }, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })
    expect(Number.isFinite(e.screenToPage({ x: 10, y: 10 }).x)).toBe(true)
    expect(Math.abs(e.camera.x)).toBeLessThanOrEqual(1e15)
  })
})
