import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { CanvasFlowSnapshot } from '../../src/core/editor/migrations'
import { SCHEMA_VERSION } from '../../src/core/editor/migrations'

const snapshotWith = (records: unknown[]): CanvasFlowSnapshot => ({ schemaVersion: SCHEMA_VERSION, records: records as CanvasFlowSnapshot['records'] })
const page = { id: 'page:1', typeName: 'page', name: 'One', index: 'a0', background: '', meta: {} }

describe('loading a document with a damaged document or page record', () => {
  it('a document record under another id is replaced by a usable one', () => {
    const t = new TestEditor({ snapshot: snapshotWith([{ id: 'doc-x', typeName: 'document', name: 'Old', gridSize: 20, meta: {} }, page]) })
    const doc = t.editor.getDocument()
    expect(doc).toBeDefined()
    expect(doc.gridSize).toBe(20)
    expect(() => t.editor.snaps.snapBox({ x: 1, y: 1, w: 10, h: 10 }, [], { objects: false, grid: true })).not.toThrow()
  })

  it('getDocument still answers when a peer removed the document record', () => {
    const t = new TestEditor()
    const e = t.editor
    e.mergeRemoteChanges(() => e.store.remove(['document']))
    expect(e.getDocument().gridSize).toBe(20)
    e.updateDocument({ name: 'Back' })
    expect(e.getDocument().name).toBe('Back')
    expect(e.store.get('document')).toBeDefined()
  })

  it('a document whose grid is not a number gets the default grid', () => {
    const t = new TestEditor({ snapshot: snapshotWith([{ id: 'document', typeName: 'document', name: 'D', gridSize: 'big', meta: {} }, page]) })
    expect(t.editor.getDocument().gridSize).toBe(20)
  })

  it('a page without a name or index loads with both', () => {
    const t = new TestEditor({ snapshot: snapshotWith([{ id: 'page:1', typeName: 'page' }]) })
    const p = t.editor.getPages()[0]!
    expect(typeof p.name).toBe('string')
    expect(typeof p.index).toBe('string')
    expect(() => t.editor.createPage()).not.toThrow()
  })
})

describe('a document that loses its last page', () => {
  it('gets a fresh page when peers remove every page', () => {
    const t = new TestEditor()
    const e = t.editor
    const p1 = e.currentPageId
    const p2 = e.createPage('two')
    t.rect(0, 0)
    const steps = e.history.undos.length
    const changes: string[] = []
    e.on('change', (c) => {
      for (const id in c.diff.added) if (c.diff.added[id]!.typeName === 'page') changes.push(c.source)
    })
    e.mergeRemoteChanges(() => e.store.remove([p1, p2]))
    expect(e.getPages()).toHaveLength(1)
    expect(e.getCurrentPage().id).toBe(e.currentPageId)
    expect(e.getCurrentPage().name).toBe('Page 1')
    // The repair is not an undo step, and goes out like any local change so peers converge on it.
    expect(e.history.undos.length).toBe(steps)
    expect(changes).toEqual(['user'])
    const id = e.createShape({ type: 'geo' })
    expect(e.getShape(id)!.pageId).toBe(e.currentPageId)
    expect(e.state.isEmpty).toBe(false)
  })

  it('undoing the creation of a page after the first one was removed leaves a page', () => {
    const t = new TestEditor()
    const e = t.editor
    const p1 = e.currentPageId
    e.createPage('two')
    e.mergeRemoteChanges(() => e.store.remove([p1]))
    e.undo()
    expect(e.getPages()).toHaveLength(1)
    expect(e.getCurrentPage()).toBeDefined()
  })

  it('two peers that both repair end with the same page record', () => {
    const a = new TestEditor().editor
    const b = new TestEditor().editor
    const ida = a.currentPageId
    const idb = b.currentPageId
    a.mergeRemoteChanges(() => a.store.remove([ida]))
    b.mergeRemoteChanges(() => b.store.remove([idb]))
    expect(a.getPages()[0]!.id).toBe(b.getPages()[0]!.id)
  })
})
