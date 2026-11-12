import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

describe('ledger editor1: pages', () => {
  it('deletePage ignores an id that is not a page', () => {
    const e = new TestEditor().editor
    e.createPage('Two')
    const shapeId = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    e.setCurrentPage(e.getPages()[0]!.id)
    const other = e.createShape({ type: 'geo', props: { w: 10, h: 10 } })
    e.deletePage(other)
    e.deletePage('document')
    expect(e.getShape(other)).toBeTruthy()
    expect(e.getShape(shapeId)).toBeTruthy()
    expect(e.getDocument()).toBeTruthy()
    expect(e.getPages()).toHaveLength(2)
  })

  it('createPage with a blank name falls back to the numbered default', () => {
    const e = new TestEditor().editor
    const id = e.createPage('   ')
    expect((e.store.get(id) as { name: string }).name).toBe('Page 2')
    const id2 = e.createPage('')
    expect((e.store.get(id2) as { name: string }).name).toBe('Page 3')
  })
})

describe('ledger editor1: plugins', () => {
  it('use() rolls back its actions when setup throws', () => {
    const e = new TestEditor().editor
    expect(() =>
      e.use({
        name: 'bad',
        actions: [{ id: 'ledger.bad', label: 'Bad', run: () => {} } as never],
        setup: () => {
          throw new Error('boom')
        },
      }),
    ).toThrow('boom')
    expect(e.actions.get('ledger.bad')).toBeUndefined()
  })
})

describe('ledger editor1: removals', () => {
  it('a removal keeps the selection of a shape whose id matches an Object.prototype key', () => {
    const e = new TestEditor().editor
    const odd = e.createShape({ id: 'constructor', type: 'geo', props: { w: 50, h: 50 } })
    const other = e.createShape({ type: 'geo', x: 300, props: { w: 50, h: 50 } })
    expect(odd).toBe('constructor')
    e.setSelectedIds([odd])
    e.batch(() => e.store.remove([other]))
    expect(e.state.selectedIds).toEqual([odd])
  })
})
