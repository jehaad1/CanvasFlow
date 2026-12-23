import { describe, expect, it } from 'vitest'
import type { Editor } from '../../src/core/editor/Editor'
import { BoundsIndex } from '../../src/core/editor/spatial'
import { Box, type BoxLike } from '../../src/core/math/box'
import type { ShapeRecord } from '../../src/core/store/records'
import { TestEditor } from './helpers'

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** What 3.0.1 mounted: every shape of the page tested one by one. */
const everyShape = (e: Editor, box: BoxLike) => e.getCurrentPageRenderingShapes().filter((s) => !e.isShapeHidden(s) && Box.collides(e.getShapeVisualPageBounds(s)!, box))
const ids = (shapes: ShapeRecord[]) => shapes.map((s) => s.id)

describe('BoundsIndex', () => {
  it('answers like Box.collides over the whole list, in list order, through scans, grid lookups, moves, inserts and removals', () => {
    const r = rng(1)
    for (const spread of [300, 4000, 60_000]) {
      const boundsOf = new Map<ShapeRecord, BoxLike>()
      let n = 0
      const make = (): ShapeRecord => {
        const s = { id: `s${n++}` } as ShapeRecord
        const odd = r()
        const b = { x: (r() - 0.5) * spread, y: (r() - 0.5) * spread, w: r() * 200, h: r() * 200 }
        // Bounds that cover many cells, sit on cell borders, are empty, or are no numbers at all.
        if (odd < 0.02) b.w = 9000
        else if (odd < 0.04) (b.x = 256 * Math.round(b.x / 256)), (b.w = 256)
        else if (odd < 0.05) b.w = b.h = 0
        else if (odd < 0.055) b.x = NaN
        else if (odd < 0.06) b.w = Infinity
        else if (odd < 0.065) b.x = -1e15
        boundsOf.set(s, b)
        return s
      }
      let list = Array.from({ length: 1800 }, make)
      const index = new BoundsIndex()
      for (let step = 0; step < 48; step++) {
        const kind = step % 6
        list = list.slice()
        if (kind === 0) for (let i = 0; i < 5; i++) list[Math.floor(r() * list.length)] = make()
        else if (kind === 1) list.splice(Math.floor(r() * list.length), 1 + Math.floor(r() * 3))
        else if (kind === 2) list.splice(Math.floor(r() * list.length), 0, make())
        else if (kind === 3 && step % 4 === 3) list = list.map((s) => (r() < 0.6 ? make() : s))
        else if (kind === 4 && step === 40) list = list.slice(0, 30)
        else if (kind === 5 && step === 47) list = Array.from({ length: 1500 }, make)
        index.sync(list, (s) => boundsOf.get(s)!)
        for (let q = 0; q < 14; q++) {
          const size = [0, 10, 300, 2000, spread * 2][q % 5]!
          const box = q === 13 ? { x: NaN, y: 0, w: 1, h: 1 } : { x: (r() - 0.5) * spread, y: (r() - 0.5) * spread, w: size, h: size }
          expect(ids(index.query(box))).toEqual(ids(list.filter((s) => Box.collides(boundsOf.get(s)!, box))))
        }
      }
    }
  })

  it('starts over after reading bounds threw, also when the grid was built', () => {
    const at = (s: ShapeRecord): BoxLike => ({ x: Number(s.id) * 20, y: 0, w: 10, h: 10 })
    const list = Array.from({ length: 200 }, (_, i) => ({ id: `${i}` }) as ShapeRecord)
    const index = new BoundsIndex()
    index.sync(list, at)
    const box = { x: 95, y: 0, w: 60, h: 5 }
    for (let i = 0; i < 100; i++) expect(ids(index.query(box))).toEqual(['5', '6', '7'])
    const next = list.map((s) => ({ ...s }))
    expect(() =>
      index.sync(next, (s) => {
        if (s.id === '100') throw new Error('broken')
        return { ...at(s), y: 1000 }
      }),
    ).toThrow('broken')
    index.sync(next, at)
    for (let i = 0; i < 100; i++) expect(index.query(box)).toEqual(next.slice(5, 8))
  })
})

describe('getDrawnShapes', () => {
  it('stays exact when pages switch and shapes move between two queries', () => {
    const e = new TestEditor().editor
    const one = e.currentPageId
    const two = e.createPage('two', { switchTo: false })
    const ids = [one, two].map((page, p) => {
      e.setCurrentPage(page)
      return e.createShapes(Array.from({ length: 40 }, (_, i) => ({ type: 'geo', x: i * 200, y: p * 5000, props: { w: 50, h: 50 } })) as never)
    })
    const all = { x: -1e6, y: -1e6, w: 2e6, h: 2e6 }
    const check = () => {
      for (const b of [all, { x: 0, y: 0, w: 900, h: 900 }, { x: 0, y: 5000, w: 900, h: 900 }, { x: 7000, y: 7000, w: 600, h: 600 }]) expect(e.getDrawnShapes(b)).toEqual(everyShape(e, b))
    }
    for (let round = 0; round < 4; round++) {
      // Every order of switching, moving once or twice, moving a shape of the other page, and reading.
      e.setCurrentPage(round % 2 ? one : two)
      const here = ids[round % 2 ? 0 : 1]!
      const there = ids[round % 2 ? 1 : 0]!
      check()
      e.updateShapes([{ id: here[3], x: 7100, y: 7100 }] as never)
      check()
      e.setCurrentPage(round % 2 ? two : one)
      e.updateShapes([{ id: there[5], x: 100 + round, y: 100 }] as never)
      e.updateShapes([{ id: here[6], x: 7200, y: 7200 }] as never)
      e.updateShapes([{ id: there[7], x: 7300, y: 7300 + round }] as never)
      check()
      e.undo()
      check()
      e.store.listen(() => check())
    }
  })

  it.each([9, 10, 11, 12])('seed %i: is a plain scan after every step of a random session: create, delete, reorder, reparent, pages, undo, redo, remote changes, transactions, fonts, assets, bounds that are no numbers', (seed) => {
    const r = rng(seed)
    const e = new TestEditor().editor
    const pages = [e.currentPageId, e.createPage('two', { switchTo: false })]
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!
    const random = () => ({ x: r() * 6000 - 3000, y: r() * 6000 - 3000 })
    const box = () => ({ ...random(), w: r() * pick([50, 900, 9000]), h: r() * pick([50, 1500]) })
    let compared = 0
    const check = (what: string) => {
      for (let i = 0; i < 8; i++) {
        const b = box()
        const want = ids(everyShape(e, b))
        compared += want.length
        expect(ids(e.getDrawnShapes(b)), what).toEqual(want)
        // The public query may return more, never less, and keeps paint order.
        const near = ids(e.getShapesNear(b))
        expect(near.filter((id) => want.includes(id)), what).toEqual(want)
      }
    }
    const asset = e.createAsset({ type: 'image', src: 'data:image/png;base64,AAAA', w: 40, h: 30, name: 'a' } as never)
    const some = (n: number) => {
      const all = e.getCurrentPageShapes()
      return Array.from({ length: n }, () => pick(all))
    }
    const make = (n: number) => {
      const frames = e.getCurrentPageShapes().filter((s) => s.type === 'frame')
      return e.createShapes(
        Array.from({ length: n }, (_, i) => ({
          type: (['geo', 'text', 'arrow', 'image', 'frame'] as const)[i % 40 === 39 ? 4 : i % 4]!,
          ...random(),
          rotation: i % 3 ? 0 : r() * 6,
          parentId: i % 5 || !frames.length ? undefined : pick(frames).id,
          props: [{ w: 80, h: 50, text: i % 8 ? '' : 'inside' }, { text: `label ${i}` }, {}, { w: 60, h: 40, assetId: asset }][i % 4],
        })) as never,
      )
    }
    for (const p of pages) {
      e.setCurrentPage(p)
      make(160)
      make(160)
      check('filled')
    }
    const move = () => e.updateShapes(some(4).map((s) => ({ id: s.id, ...random() })) as never)
    const steps: Record<string, () => void> = {
      create: () => make(1 + Math.floor(r() * 4)),
      delete: () => e.deleteShapes(some(2).map((s) => s.id)),
      move,
      'move all': () => e.updateShapes(e.getCurrentPageShapes().map((s) => ({ id: s.id, x: s.x + 30 })) as never),
      hide: () => e.updateShapes(some(2).map((s) => ({ id: s.id, hidden: !s.hidden })) as never),
      front: () => e.bringToFront(some(2).map((s) => s.id)),
      back: () => e.sendToBack(some(2).map((s) => s.id)),
      reparent: () => {
        const frames = e.getCurrentPageShapes().filter((s) => s.type === 'frame')
        e.reparentShapes(some(3).filter((s) => s.type !== 'frame').map((s) => s.id), r() < 0.5 ? e.currentPageId : pick(frames).id)
      },
      page: () => e.setCurrentPage(pick(pages)),
      'to the other page': () => {
        const there = pages.find((p) => p !== e.currentPageId)!
        e.store.put(some(6).filter((s) => s.type !== 'frame').map((s) => ({ ...s, pageId: there, parentId: there })) as never)
      },
      undo: () => e.undo(),
      redo: () => e.redo(),
      remote: () =>
        e.store.transact(() => {
          const [a, b, c] = some(3)
          e.store.put([{ ...a!, ...random() } as never, { ...c!, id: `shape:remote${Math.floor(r() * 1e9)}`, ...random() } as never])
          e.store.remove([b!.id])
        }, 'remote'),
      // A change on the page that is not shown, which must be there when it is.
      'remote, other page': () => {
        const there = pages.find((p) => p !== e.currentPageId)!
        const s = [...e.store.ofType<ShapeRecord>('shape').values()].find((q) => q.pageId === there)
        if (s) e.store.put([{ ...s, ...random() } as never], 'remote')
      },
      transaction: () =>
        e.batch(() => {
          move()
          check('open transaction, moved')
          make(2)
          check('open transaction, created')
          e.deleteShapes(some(1).map((s) => s.id))
          check('open transaction, deleted')
        }),
      'transaction that throws': () => {
        try {
          e.batch(() => {
            move()
            check('open transaction to be rolled back')
            throw new Error('stop')
          })
        } catch {
          // Expected.
        }
      },
      fonts: () => {
        const k = 4 + r() * 10
        e.setTextMeasurer({ width: (text) => text.length * k })
      },
      'widths that are no numbers': () => e.setTextMeasurer({ width: () => pick([NaN, Infinity, -Infinity]) }),
      direction: () => e.setDirection(pick(['ltr', 'rtl'] as const)),
      asset: () => e.store.put([{ ...e.store.get(asset)!, w: 10 + r() * 90 } as never]),
    }
    const names = Object.keys(steps)
    for (let i = 0; i < 120; i++) {
      const name = i < names.length ? names[i]! : pick(names)
      steps[name]!()
      check(`seed ${seed}, step ${i}: ${name}`)
    }
    // The same without a query after every step: the index falls behind by several changes and pages, then catches up.
    for (let i = 0; i < 120; i++) {
      const name = pick(names)
      steps[name]!()
      if (r() < 0.3) check(`seed ${seed}, several steps, ${i}: ${name}`)
    }
    expect(compared).toBeGreaterThan(1500)
  })
})
