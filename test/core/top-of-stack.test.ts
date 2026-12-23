import { describe, expect, it, vi } from 'vitest'
import type { Editor } from '../../src/core/editor/Editor'
import type { ShapeRecord } from '../../src/core/store/records'
import { compareIndex } from '../../src/core/utils/fractional-index'
import { TestEditor } from './helpers'

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
type Inside = { lastChildIndex(parentId: string): string | null; getSortedChildren(parentId: string): ShapeRecord[] }

describe('the top of a stack', () => {
  it('is not looked for again for every shape made one by one in a batch', () => {
    const e = new TestEditor().editor
    e.createShapes([{ type: 'geo' }, { type: 'geo' }])
    const sorted = vi.spyOn(e as unknown as Inside, 'getSortedChildren')
    const made: string[] = []
    e.batch(() => {
      for (let i = 0; i < 200; i++) made.push(e.createShape({ type: 'geo', x: i }))
    })
    expect(sorted.mock.calls.length).toBeLessThan(5)
    expect(e.getCurrentPageShapes().slice(2).map((s) => s.id)).toEqual(made)
  })

  it.each([1, 2, 3, 4, 5, 6])('seed %i: is right after every step, also inside transactions, after rollbacks, undo, remote changes and loads', (seed) => {
    const r = rng(seed)
    const e: Editor = new TestEditor().editor
    const inside = e as unknown as Inside
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!
    const all = () => [...e.store.ofType<ShapeRecord>('shape').values()]
    let checks = 0
    const check = (what: string) => {
      const parents = new Set([...e.store.ofType('page').keys(), ...all().filter((s) => s.type === 'frame').map((s) => s.id)])
      for (const p of parents) {
        let want: string | null = null
        for (const s of all()) if (s.parentId === p && (want === null || compareIndex(s.index, want) > 0)) want = s.index
        expect(inside.lastChildIndex(p), `${what}: ${p}`).toBe(want)
        checks++
      }
    }
    const some = (n: number) => (all().length ? Array.from({ length: n }, () => pick(all()).id) : [])
    const snapshot = e.getSnapshot()
    const steps: (() => void)[] = [
      () => e.createShape({ type: 'geo' }),
      () => e.createShapes([{ type: 'frame' }, { type: 'geo' }]),
      () => {
        const f = all().find((s) => s.type === 'frame')
        if (f) e.createShape({ type: 'geo', parentId: f.id })
      },
      () => e.deleteShapes(some(2)),
      () => e.deleteShapes(e.getCurrentPageShapes().slice(-1).map((s) => s.id)),
      () => e.bringToFront(some(1)),
      () => e.sendToBack(some(2)),
      () => {
        const f = all().find((s) => s.type === 'frame')
        if (f) e.reparentShapes(some(2).filter((id) => id !== f.id), r() < 0.5 ? f.id : e.currentPageId)
      },
      () => void e.undo(),
      () => void e.redo(),
      () => e.store.put([{ ...(all()[0] ?? e.store.get(e.createShape({ type: 'geo' }))!), id: `shape:r${Math.floor(r() * 1e9)}`, index: `b${Math.floor(r() * 10)}` } as never], 'remote'),
      () => e.setCurrentPage(e.createPage()),
      () => {
        if (e.store.ofType('page').size > 1) e.deletePage(e.currentPageId)
      },
      () => {
        if (r() < 0.1) e.loadSnapshot(snapshot)
      },
    ]
    for (let i = 0; i < 150; i++) {
      const kind = r()
      if (kind < 0.6) pick(steps)()
      else if (kind < 0.8)
        e.batch(() => {
          for (let k = 0; k < 3; k++) {
            pick(steps.slice(0, 8))()
            check(`seed ${seed}, step ${i}, in a batch`)
          }
        })
      else
        try {
          e.batch(() => {
            pick(steps.slice(0, 8))()
            check(`seed ${seed}, step ${i}, before a rollback`)
            throw new Error('stop')
          })
        } catch (error) {
          if ((error as Error).message !== 'stop') throw error
        }
      check(`seed ${seed}, step ${i}`)
    }
    expect(checks).toBeGreaterThan(300)
  })
})
