import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { PageRecord } from '../../src/core/store/records'

describe('editor methods given an id of the wrong kind', () => {
  it('renamePage leaves a shape or the document alone', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(0, 0)
    const shape = e.getShape(id)
    const doc = e.getDocument()
    e.renamePage(id, 'x')
    e.renamePage(doc.id, 'x')
    expect(e.getShape(id)).toBe(shape)
    expect(e.getDocument()).toBe(doc)
  })

  it('movePage leaves a shape alone (its index is its place in the stack)', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(0, 0)
    const shape = e.getShape(id)
    e.movePage(id, 0)
    expect(e.getShape(id)).toBe(shape)
  })

  it('duplicatePage of a shape or the document adds nothing', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(0, 0)
    const size = e.store.size
    expect(e.duplicatePage(id)).toBeUndefined()
    expect(e.duplicatePage(e.getDocument().id)).toBeUndefined()
    expect(e.store.size).toBe(size)
    expect(e.getPages()).toHaveLength(1)
  })

  it('createShape never replaces a page or the document that has the id it was given', () => {
    const t = new TestEditor()
    const e = t.editor
    const page = e.getCurrentPage()
    const doc = e.getDocument()
    const a = e.createShape({ type: 'geo', id: page.id })
    const b = e.createShape({ type: 'geo', id: doc.id })
    expect(e.store.get(page.id)).toBe(page)
    expect(e.store.get(doc.id)).toBe(doc)
    expect(a).not.toBe(page.id)
    expect(b).not.toBe(doc.id)
    expect(e.getShape(a)).toBeDefined()
    expect(e.getShape(b)).toBeDefined()
    expect((e.store.get(page.id) as PageRecord).typeName).toBe('page')
  })
})

describe('renameShape', () => {
  it('clearing a name removes the key, and does nothing to a shape with no name', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = t.rect(0, 0)
    const steps = e.history.undos.length
    e.renameShape(id, '')
    expect(e.history.undos.length).toBe(steps)
    e.renameShape(id, 'Box')
    expect(e.getShape(id)!.meta.name).toBe('Box')
    e.renameShape(id, '')
    expect('name' in e.getShape(id)!.meta).toBe(false)
  })
})
