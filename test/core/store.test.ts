import { describe, expect, it } from 'vitest'
import { Store } from '../../src/core/store/Store'
import { History } from '../../src/core/store/History'
import { invertDiff, rebaseUpdate, squashDiffs } from '../../src/core/store/diff'
import type { BaseRecord } from '../../src/core/store/records'

interface R extends BaseRecord {
  v: number
  props?: Record<string, unknown>
}

const rec = (id: string, v: number, props?: Record<string, unknown>): R => ({ id, typeName: 't', v, props })

describe('store', () => {
  it('batches a transaction into one diff', () => {
    const s = new Store<R>()
    const seen: number[] = []
    s.listen((c) => seen.push(Object.keys(c.diff.added).length + Object.keys(c.diff.updated).length))
    s.transact(() => {
      s.put([rec('a', 1)])
      s.put([rec('a', 2)])
      s.put([rec('b', 1)])
    })
    expect(seen).toEqual([2])
    expect(s.get('a')!.v).toBe(2)
  })

  it('skips no-op updates', () => {
    const s = new Store<R>()
    s.put([rec('a', 1)])
    let calls = 0
    s.listen(() => calls++)
    s.put([rec('a', 1)])
    expect(calls).toBe(0)
  })

  it('runs side effects and vetoes', () => {
    const s = new Store<R>()
    s.registerSideEffects('t', { beforeCreate: (r) => ({ ...r, v: r.v * 10 }), beforeDelete: (r) => r.id !== 'keep' })
    s.put([rec('a', 1), rec('keep', 1)])
    expect(s.get('a')!.v).toBe(10)
    s.remove(['a', 'keep'])
    expect(s.has('a')).toBe(false)
    expect(s.has('keep')).toBe(true)
  })

  it('squash and invert diffs', () => {
    const a1 = rec('a', 1)
    const a2 = rec('a', 2)
    const d = squashDiffs<R>([
      { added: { a: a1 }, updated: {}, removed: {} },
      { added: {}, updated: { a: [a1, a2] }, removed: {} },
    ])
    expect(d.added.a).toBe(a2)
    const inv = invertDiff(d)
    expect(inv.removed.a).toBe(a2)
    const gone = squashDiffs<R>([d, { added: {}, updated: {}, removed: { a: a2 } }])
    expect(Object.keys(gone.added)).toHaveLength(0)
    expect(Object.keys(gone.removed)).toHaveLength(0)
  })

  it('rebase only touches changed fields', () => {
    const from = rec('a', 1, { x: 1, y: 1 })
    const to = rec('a', 1, { x: 2, y: 1 })
    const current = rec('a', 5, { x: 9, y: 7 })
    expect(rebaseUpdate(current, from, to)).toEqual(rec('a', 5, { x: 2, y: 7 }))
  })
})

describe('history', () => {
  function setup() {
    const s = new Store<R>()
    let sel: string[] = []
    const h = new History<R>(
      (diff) => s.applyDiff(diff, { rebase: true }),
      () => ({ selectedIds: sel, pageId: 'p' }),
    )
    s.listen((c) => h.record(c.diff))
    return { s, h, setSel: (x: string[]) => (sel = x) }
  }

  it('undo and redo', () => {
    const { s, h } = setup()
    s.put([rec('a', 1)])
    s.put([rec('a', 2)])
    expect(h.undos).toHaveLength(2)
    h.undo()
    expect(s.get('a')!.v).toBe(1)
    h.undo()
    expect(s.has('a')).toBe(false)
    h.redo()
    h.redo()
    expect(s.get('a')!.v).toBe(2)
  })

  it('begin/end groups changes into one step', () => {
    const { s, h } = setup()
    h.begin('drag')
    for (let i = 0; i < 10; i++) s.put([rec('a', i)])
    h.end()
    expect(h.undos).toHaveLength(1)
    h.undo()
    expect(s.has('a')).toBe(false)
  })

  it('bail reverts the open step', () => {
    const { s, h } = setup()
    s.put([rec('a', 1)])
    h.begin('drag')
    s.put([rec('a', 50)])
    h.bail()
    expect(s.get('a')!.v).toBe(1)
    expect(h.undos).toHaveLength(1)
    expect(h.canRedo).toBe(false)
  })

  it('new change clears redo', () => {
    const { s, h } = setup()
    s.put([rec('a', 1)])
    h.undo()
    s.put([rec('b', 1)])
    expect(h.canRedo).toBe(false)
  })

  it('merges entries with the same key within the window', () => {
    let now = 0
    const s = new Store<R>()
    const h = new History<R>((d) => s.applyDiff(d), () => ({ selectedIds: [], pageId: '' }), { now: () => now })
    s.listen((c) => h.record(c.diff))
    for (let i = 0; i < 5; i++) {
      now += 100
      h.begin('nudge', 'nudge')
      s.put([rec('a', i)])
      h.end()
    }
    expect(h.undos).toHaveLength(1)
  })

  it('is bounded', () => {
    const s = new Store<R>()
    const h = new History<R>((d) => s.applyDiff(d), () => ({ selectedIds: [], pageId: '' }), { limit: 5 })
    s.listen((c) => h.record(c.diff))
    for (let i = 0; i < 20; i++) s.put([rec('a', i)])
    expect(h.undos).toHaveLength(5)
  })
})
