import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { CanvasFlowContent } from '../../src/core/editor/content'

const content = (shapes: unknown[], assets: unknown[] = []): CanvasFlowContent =>
  ({ kind: 'canvasflow/content', version: 1, shapes, bindings: [], assets }) as unknown as CanvasFlowContent

describe('ledger editor3: putContent', () => {
  it('content without a usable shape leaves selection, assets and history alone', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    const before = t.editor.history.canUndo
    const ids = t.editor.putContent(content([null, 5, { id: 1 }], [{ id: 'asset:x', props: { src: 'a' } }]))
    expect(ids).toEqual([])
    expect(t.editor.state.selectedIds).toEqual([a])
    expect(t.editor.store.has('asset:x')).toBe(false)
    expect(t.editor.history.canUndo).toBe(before)
  })

  it('content that is not a list of shapes pastes nothing and does not throw', () => {
    const t = new TestEditor()
    expect(t.editor.putContent({ kind: 'canvasflow/content', version: 1 } as unknown as CanvasFlowContent)).toEqual([])
    expect(t.editor.paste({ shapes: 'nope' } as unknown as CanvasFlowContent)).toEqual([])
  })

  it('a non-finite point or offset never writes NaN coordinates', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const c = t.editor.getContent([a])!
    const p = t.editor.putContent(c, { point: { x: NaN, y: 10 } })
    const o = t.editor.putContent(c, { offset: { x: Infinity, y: 0 } })
    for (const id of [...p, ...o]) {
      const s = t.editor.getShape(id)!
      expect(Number.isFinite(s.x) && Number.isFinite(s.y)).toBe(true)
    }
  })

  it('a shape whose outline cannot be computed still pastes', () => {
    const t = new TestEditor()
    const bad = { id: 'shape:bad', typeName: 'shape', type: 'draw', x: 5, y: 5, props: { segments: [null, 3] }, meta: {} }
    let ids: string[] = []
    expect(() => (ids = t.editor.putContent(content([bad])))).not.toThrow()
    expect(ids).toHaveLength(1)
  })
})

describe('ledger editor3: layer order', () => {
  it('moveShapeToIndex with a fractional position lands between neighbors', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(0, 0)
    const c = t.rect(0, 0)
    const d = t.rect(0, 0)
    t.editor.moveShapeToIndex(d, t.editor.state.currentPageId, 1.5)
    const order = t.editor.getSortedChildren(t.editor.state.currentPageId).map((s) => s.id)
    expect(order.indexOf(d)).toBeGreaterThan(0)
    expect(order.indexOf(d)).toBeLessThan(3)
    expect(new Set(order)).toEqual(new Set([a, b, c, d]))
  })
})

describe('ledger editor3: input state', () => {
  it('interrupt while panning does not leave the grabbing cursor behind', () => {
    const t = new TestEditor()
    t.keyDown(' ')
    t.pointerDown(10, 10)
    expect(t.editor.state.cursor.type).toBe('grabbing')
    t.editor.interrupt()
    expect(t.editor.state.cursor.type).not.toBe('grabbing')
    expect(t.editor.state.cursor.type).not.toBe('grab')
  })

  it('a tool that throws on pointer up does not leave the editor pointing', () => {
    const t = new TestEditor()
    t.pointerDown(10, 10)
    const root = (t.editor as unknown as { root: { handleEvent: (e: unknown) => void } }).root
    const orig = root.handleEvent.bind(root)
    root.handleEvent = (e) => {
      if ((e as { name?: string }).name === 'pointer_up') throw new Error('boom')
      orig(e)
    }
    expect(() => t.pointerUp(10, 10)).toThrow('boom')
    expect(t.editor.inputs.isPointing).toBe(false)
  })
})

describe('ledger editor3: structure operations', () => {
  it('duplicating a group keeps the copy grouped under a fresh group id', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(200, 0)
    const gid = t.editor.groupShapes([a, b])!
    const copies = t.editor.duplicateShapes([a, b])
    expect(copies).toHaveLength(2)
    const g = t.editor.getShape(copies[0]!)!.groupIds
    expect(g).toHaveLength(1)
    expect(g[0]).not.toBe(gid)
    expect(t.editor.getShape(copies[1]!)!.groupIds).toEqual(g)
    expect(t.editor.getShape(a)!.groupIds).toEqual([gid])
  })

  it('a locked shape is not moved by align, distribute, stack or nudge', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 40)
    const c = t.rect(700, 90)
    t.editor.toggleLock([b])
    t.editor.alignShapes([a, b, c], 'top')
    t.editor.distributeShapes([a, b, c], 'horizontal')
    t.editor.stackShapes([a, b, c], 'vertical')
    t.editor.nudgeShapes([b], 5, 5)
    expect(t.editor.getShape(b)!.x).toBe(300)
    expect(t.editor.getShape(b)!.y).toBe(40)
  })

  it('grouping then undoing is one step and restores the previous stack order', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(10, 0)
    const c = t.rect(20, 0)
    const before = t.editor.getSortedChildren(t.editor.state.currentPageId).map((s) => s.id)
    t.editor.groupShapes([a, c])
    expect(t.editor.getShape(a)!.groupIds).toHaveLength(1)
    t.editor.undo()
    expect(t.editor.getShape(a)!.groupIds).toEqual([])
    expect(t.editor.getSortedChildren(t.editor.state.currentPageId).map((s) => s.id)).toEqual(before)
    expect(b).toBeTruthy()
  })

  it('loading a snapshot clears the stack-based duplicate memory and selection', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    t.editor.select(a)
    const snap = t.editor.getSnapshot()
    t.editor.duplicateShapes([a])
    t.editor.loadSnapshot(snap)
    expect(t.editor.state.selectedIds).toEqual([])
    expect(t.editor.history.canUndo).toBe(false)
  })
})
