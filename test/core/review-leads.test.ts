import { describe, expect, it, vi } from 'vitest'
import { Geometry, defineShape, g, rectVertices } from '../../src/core'
import { StateNode } from '../../src/core/editor/StateNode'
import { Box } from '../../src/core/math/box'
import { compareIndex } from '../../src/core/utils/fractional-index'
import type { ShapeRecord } from '../../src/core/store/records'
import { TestEditor } from './helpers'

/** Small deterministic generator so a failing board can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
  return { next, int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p }
}

describe('state events are delivered in order, also when a listener changes state', () => {
  it('a listener that changes state does not run its event inside the outer one', () => {
    const e = new TestEditor().editor
    const log: string[] = []
    let nested = false
    e.on('state', ({ prev, next, keys }) => {
      log.push(`first:${keys.join(',')}:${String(prev.toolLocked)}>${String(next.toolLocked)}`)
      if (keys.includes('toolLocked') && !nested) {
        nested = true
        e.updateState({ cursor: { type: 'cross', rotation: 0 } })
      }
    })
    e.on('state', ({ prev, next, keys }) => log.push(`second:${keys.join(',')}:${String(prev.toolLocked)}>${String(next.toolLocked)}`))
    e.updateState({ toolLocked: true })
    // Without ordering the second listener heard the cursor change before the lock that caused it.
    expect(log).toEqual(['first:toolLocked:false>true', 'second:toolLocked:false>true', 'first:cursor:true>true', 'second:cursor:true>true'])
    // The nested change landed at once.
    expect(e.state.cursor.type).toBe('cross')
  })

  it('select and page listeners hear each change once, in order, with the right ids', () => {
    const t = new TestEditor()
    const e = t.editor
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    const seen: string[][] = []
    e.on('select', ({ ids }) => {
      if (ids[0] === a) e.setSelectedIds([b])
    })
    e.on('select', ({ ids }) => seen.push(ids))
    e.setSelectedIds([a])
    expect(seen).toEqual([[a], [b]])
    expect(e.getSelectedIds()).toEqual([b])

    const p2 = e.createPage('Two')
    const pages: string[] = []
    const first = e.getPages()[0]!.id
    e.setCurrentPage(first)
    e.on('page', ({ id }) => {
      if (id === p2) e.setCurrentPage(first)
    })
    e.on('page', ({ id }) => pages.push(id))
    e.setCurrentPage(p2)
    expect(pages).toEqual([p2, first])
  })

  it('subscribers see each update once and in order', () => {
    const e = new TestEditor().editor
    const heard: boolean[] = []
    let bounced = false
    e.subscribe(() => {
      if (!bounced) {
        bounced = true
        e.updateState({ toolLocked: false })
      }
    })
    e.subscribe(() => heard.push(e.state.toolLocked))
    e.updateState({ toolLocked: true })
    expect(heard).toEqual([false, false])
  })

  it('a subscriber that throws does not wedge later updates or drop queued ones', () => {
    const e = new TestEditor().editor
    const log: string[] = []
    let boom = true
    e.on('state', ({ keys }) => log.push(keys.join(',')))
    e.subscribe(() => {
      if (boom) {
        boom = false
        e.updateState({ cursor: { type: 'cross', rotation: 0 } })
        throw new Error('subscriber')
      }
    })
    expect(() => e.updateState({ toolLocked: true })).toThrow('subscriber')
    expect(log).toEqual(['toolLocked', 'cursor'])
    e.updateState({ toolLocked: false })
    expect(log).toEqual(['toolLocked', 'cursor', 'toolLocked'])
  })
})

/** The step the engine took before it was made near-linear, kept as the reference. */
function oldStep(e: TestEditor['editor'], parentId: string, ids: string[], dir: 'forward' | 'backward'): string[] {
  const moving = new Set(ids)
  const order = e.getSortedChildren(parentId).slice()
  const bounds = (i: number) => e.getShapePageBounds(order[i]!)!
  if (dir === 'forward') {
    for (let i = order.length - 2; i >= 0; i--) {
      if (!moving.has(order[i]!.id)) continue
      const b = bounds(i)
      let j = i + 1
      while (j < order.length && moving.has(order[j]!.id)) j++
      if (j >= order.length) continue
      let k = j
      while (k < order.length && (moving.has(order[k]!.id) || !Box.collides(bounds(k), b))) k++
      const target = k < order.length ? k : j
      const [item] = order.splice(i, 1)
      order.splice(target, 0, item!)
    }
  } else {
    for (let i = 1; i < order.length; i++) {
      if (!moving.has(order[i]!.id)) continue
      const b = bounds(i)
      let j = i - 1
      while (j >= 0 && moving.has(order[j]!.id)) j--
      if (j < 0) continue
      let k = j
      while (k >= 0 && (moving.has(order[k]!.id) || !Box.collides(bounds(k), b))) k--
      const target = k >= 0 ? k : j
      const [item] = order.splice(i, 1)
      order.splice(target, 0, item!)
    }
  }
  return order.map((s) => s.id)
}

function board(seed: number, n: number, spread: number) {
  const r = rng(seed)
  const t = new TestEditor()
  const ids: string[] = []
  t.editor.batch(() => {
    for (let i = 0; i < n; i++) ids.push(t.rect(r.int(spread), r.int(spread), 5 + r.int(120), 5 + r.int(120)))
  })
  return { t, ids, r }
}

describe('bringForward / sendBackward', () => {
  it('give the same stack as the one-by-one step on random boards', () => {
    let cases = 0
    for (let seed = 1; seed <= 120; seed++) {
      const n = 1 + (seed % 7 === 0 ? 150 + (seed % 50) : seed % 40)
      // Dense boards overlap a lot, sparse ones almost never (the far search, the grid).
      const spread = seed % 3 === 0 ? 30000 : seed % 3 === 1 ? 700 : 3000
      const { t, ids, r } = board(seed, n, spread)
      const e = t.editor
      const p = e.currentPageId
      const pick = ids.filter(() => r.chance(0.1 + (seed % 5) * 0.15))
      for (const dir of ['forward', 'backward'] as const) {
        const want = oldStep(e, p, pick, dir)
        if (dir === 'forward') e.bringForward(pick)
        else e.sendBackward(pick)
        expect(e.getSortedChildren(p).map((s) => s.id), `seed ${seed} ${dir}`).toEqual(want)
        cases++
      }
    }
    expect(cases).toBe(240)
  })

  it('a large selection does not test every shape against every other', () => {
    const n = 6000
    const t = new TestEditor()
    const e = t.editor
    const ids: string[] = []
    // A grid of boxes that never touch: nothing overlaps, so the old walk went to the end of the stack for every shape.
    e.batch(() => {
      for (let i = 0; i < n; i++) ids.push(t.rect((i % 100) * 200, Math.floor(i / 100) * 200, 50, 50))
    })
    const pick = ids.filter((_, i) => i % 2 === 0)
    const spy = vi.spyOn(Box, 'collides')
    e.bringForward(pick)
    e.sendBackward(pick)
    const calls = spy.mock.calls.length
    spy.mockRestore()
    expect(calls).toBeLessThan(n * 60)
    // Still exactly one undo step each.
    e.undo()
    e.undo()
    expect(e.getSortedChildren(e.currentPageId).map((s) => s.id)).toEqual(ids)
    // Counts calls, not time: the generous timeout is for building 6000 shapes on a loaded machine.
  }, 30_000)
})

describe('dispose in the middle of a gesture', () => {
  it('ends a drag so no undo step is left open and the shape is back', () => {
    const t = new TestEditor()
    const id = t.rect(100, 100, 100, 100)
    t.pointerDown(150, 150)
    t.pointerMove(200, 200)
    t.pointerMove(260, 260)
    expect(t.editor.history.isOpen).toBe(true)
    expect(t.editor.getShape(id)!.x).not.toBe(100)
    t.editor.dispose()
    expect(t.editor.history.isOpen).toBe(false)
    expect(t.editor.getShape(id)!.x).toBe(100)
  })

  it('ends a shape being drawn', () => {
    const t = new TestEditor()
    t.editor.setTool('rectangle')
    t.pointerDown(10, 10)
    t.pointerMove(120, 120)
    expect(t.editor.history.isOpen).toBe(true)
    t.editor.dispose()
    expect(t.editor.history.isOpen).toBe(false)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('commits the text of an edit in progress', () => {
    const t = new TestEditor()
    const id = t.rect(0, 0)
    t.editor.startEditing(id)
    t.editor.updateShapeText(id, 'kept')
    expect(t.editor.history.isOpen).toBe(true)
    t.editor.dispose()
    expect(t.editor.history.isOpen).toBe(false)
    expect((t.editor.getShape(id)!.props as { text: string }).text).toBe('kept')
  })
})

describe('editor.use cleanup', () => {
  const Badge = defineShape({
    type: 'review-badge',
    props: () => ({ w: 40, h: 40 }),
    geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }),
    render: () => g([]),
  })
  class Stamp extends StateNode {
    static override id = 'review-stamp'
  }

  it('unregisters the tools and shape utils the plugin added, and keeps its shapes drawable', () => {
    const t = new TestEditor()
    const e = t.editor
    const off = e.use({ name: 'kit', shapes: [Badge], tools: [Stamp] })
    expect(e.hasShapeUtil('review-badge')).toBe(true)
    expect(e.root.children!['review-stamp']).toBeDefined()
    const id = e.createShape({ type: 'review-badge' })
    e.setTool('review-stamp')
    expect(e.state.toolId).toBe('review-stamp')
    off()
    // The tool in use was left first.
    expect(e.state.toolId).toBe('select')
    expect(e.root.children!['review-stamp']).toBeUndefined()
    expect(e.hasShapeUtil('review-badge')).toBe(false)
    // The shape stays in the document and still has geometry and a render (the placeholder), like on a client without the plugin.
    const s = e.getShape(id)!
    expect(() => e.getShapeGeometry(s)).not.toThrow()
    expect(e.getShapePageBounds(s)).toBeTruthy()
    expect(() => e.getShapeUtil(s).render(s, { isEditing: false } as never)).not.toThrow()
    // The cleanup is safe to call again, and the plugin can come back.
    expect(() => off()).not.toThrow()
    e.use({ name: 'kit', shapes: [Badge], tools: [Stamp] })
    expect(e.hasShapeUtil('review-badge')).toBe(true)
  })

  it('hands back what the plugin replaced, and leaves what someone else registered since', () => {
    const e = new TestEditor().editor
    const before = e.getShapeUtil('geo')
    class Other extends StateNode {
      static override id = 'select'
    }
    const selectBefore = e.root.children!.select!.constructor
    const off = e.use({ name: 'override', tools: [Other] })
    expect(e.root.children!.select).toBeInstanceOf(Other)
    off()
    expect(e.root.children!.select!.constructor).toBe(selectBefore)
    expect(e.getShapeUtil('geo')).toBe(before)

    const off2 = e.use({ name: 'a', shapes: [Badge] })
    const util = e.getShapeUtil('review-badge')
    const Later = defineShape({ type: 'review-badge', props: () => ({ w: 1, h: 1 }), geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }), render: () => g([]) })
    e.registerShapeUtil(Later)
    off2()
    expect(e.hasShapeUtil('review-badge')).toBe(true)
    expect(e.getShapeUtil('review-badge')).not.toBe(util)
  })

  it('removes what a plugin added when its setup throws', () => {
    const e = new TestEditor().editor
    expect(() =>
      e.use({
        name: 'broken',
        shapes: [Badge],
        tools: [Stamp],
        setup() {
          throw new Error('nope')
        },
      }),
    ).toThrow('nope')
    expect(e.hasShapeUtil('review-badge')).toBe(false)
    expect(e.root.children!['review-stamp']).toBeUndefined()
  })

  it('removes them on dispose too', () => {
    const e = new TestEditor().editor
    e.use({ name: 'kit', shapes: [Badge], tools: [Stamp] })
    e.dispose()
    expect(e.hasShapeUtil('review-badge')).toBe(false)
  })
})

/** The child lists a fresh scan of the store would give. */
function scanned(e: TestEditor['editor']) {
  const map = new Map<string, string[]>()
  const all = Array.from(e.store.ofType<ShapeRecord>('shape').values())
  all.sort((a, b) => compareIndex(a.index, b.index) || (a.id < b.id ? -1 : 1))
  for (const s of all) (map.get(s.parentId) ?? map.set(s.parentId, []).get(s.parentId)!).push(s.id)
  return map
}

describe('child index', () => {
  it('is patched when shapes are removed or added, not rebuilt from every shape', () => {
    const t = new TestEditor()
    const e = t.editor
    const ids = Array.from({ length: 30 }, (_, i) => t.rect(i * 10, 0))
    const p = e.currentPageId
    expect(e.getSortedChildren(p)).toHaveLength(30)
    const scan = vi.spyOn(e.store, 'ofType')
    e.deleteShapes([ids[3]!, ids[10]!])
    scan.mockClear()
    expect(e.getSortedChildren(p).map((s) => s.id)).toEqual(ids.filter((_, i) => i !== 3 && i !== 10))
    expect(scan).not.toHaveBeenCalled()
    const added = t.rect(5, 5)
    scan.mockClear()
    expect(e.getSortedChildren(p).at(-1)!.id).toBe(added)
    expect(scan).not.toHaveBeenCalled()
    scan.mockRestore()
  })

  it('always equals a fresh scan, through random edits, reparenting, reordering and undo', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed * 7919)
      const t = new TestEditor()
      const e = t.editor
      const p = e.currentPageId
      const frames = [e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 800, h: 800 } }), e.createShape({ type: 'frame', x: 900, y: 0, props: { w: 800, h: 800 } })]
      const live = () => Array.from(e.store.ofType<ShapeRecord>('shape').keys())
      const pickSome = () => live().filter(() => r.chance(0.15))
      for (let step = 0; step < 40; step++) {
        const op = r.int(7)
        if (op === 0 || live().length < 5) for (let i = 0; i < 1 + r.int(4); i++) t.rect(r.int(1600), r.int(700), 20 + r.int(60), 20 + r.int(60))
        else if (op === 1) e.deleteShapes(pickSome())
        else if (op === 2) e.reparentShapes(pickSome().filter((id) => !frames.includes(id)).slice(0, 4), r.chance(0.5) ? frames[r.int(2)]! : p)
        else if (op === 3) r.chance(0.5) ? e.bringToFront(pickSome()) : e.sendToBack(pickSome())
        else if (op === 4) r.chance(0.5) ? e.bringForward(pickSome()) : e.sendBackward(pickSome())
        else if (op === 5) e.nudgeShapes(pickSome(), 3, 4)
        else r.chance(0.5) ? e.undo() : e.redo()
        const got = new Map<string, string[]>()
        for (const parent of new Set([p, ...frames, ...Array.from(e.store.ofType<ShapeRecord>('shape').values()).map((s) => s.parentId)])) {
          const kids = e.getSortedChildren(parent).map((s) => s.id)
          if (kids.length) got.set(parent, kids)
        }
        expect(got, `seed ${seed} step ${step}`).toEqual(scanned(e))
        // The records held in the lists are the current ones, not stale copies.
        for (const parent of got.keys()) for (const s of e.getSortedChildren(parent)) expect(s).toBe(e.store.get(s.id))
      }
    }
  })
})

describe('line and arrow props that arrive from outside', () => {
  const rec = (page: string, type: string, props: unknown) => ({ id: `shape:${type}`, typeName: 'shape', type, pageId: page, parentId: page, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], meta: {}, props }) as unknown as ShapeRecord
  const hostile: [string, string, unknown][] = [
    ['line', 'points missing', {}],
    ['line', 'a null point', { points: [null, { x: 1, y: 2 }, { x: 5, y: 5 }] }],
    ['line', 'points not a list', { points: 'abc' }],
    ['arrow', 'start missing', {}],
    ['arrow', 'start null', { start: null, end: { x: 1, y: 1 } }],
    ['arrow', 'a null middle point', { start: { x: 0, y: 0 }, end: { x: 9, y: 9 }, mid: [null, { x: 3, y: 3 }] }],
    ['arrow', 'mid not a list', { start: { x: 0, y: 0 }, end: { x: 9, y: 9 }, mid: 'a' }],
    ['draw', 'points missing', {}],
    ['highlight', 'a null point', { points: [null, { x: 1, y: 1 }] }],
  ]
  const use = (e: TestEditor['editor'], id: string) => {
    const s = e.getShape(id)!
    const util = e.getShapeUtil(s)
    expect(() => util.getHandles?.(s)).not.toThrow()
    expect(() => util.render(s, { isEditing: false } as never)).not.toThrow()
    expect(() => util.getTextEditInfo?.(s)).not.toThrow()
    expect(() => e.startEditing(id)).not.toThrow()
    expect(() => e.stopEditing()).not.toThrow()
    expect(() => e.updateShapeText(id, 'label')).not.toThrow()
    expect(() => e.getShapeGeometry(s)).not.toThrow()
  }

  for (const [type, what, props] of hostile) {
    it(`${type} with ${what}: peer records are made safe`, () => {
      const e = new TestEditor().editor
      const page = e.currentPageId
      const r = rec(page, type, props)
      e.mergeRemoteChanges(() => e.store.put(e.cleanRemoteRecords([r]) as never))
      use(e, r.id)
    })
    it(`${type} with ${what}: a loaded snapshot is made safe`, () => {
      const e = new TestEditor().editor
      const snap = e.getSnapshot()
      const r = rec(e.currentPageId, type, props)
      e.loadSnapshot({ ...snap, records: [...snap.records, r] } as never)
      use(e, r.id)
    })
    it(`${type} with ${what}: pasted content is made safe`, () => {
      const e = new TestEditor().editor
      const [id] = e.putContent({ kind: 'canvasflow/content', version: 1, shapes: [rec(e.currentPageId, type, props)], bindings: [], assets: [] })
      use(e, id!)
    })
  }

  it('keeps the good points and the identity of props that were already fine', () => {
    const e = new TestEditor().editor
    const good = { points: [{ x: 0, y: 0 }, { x: 4, y: 4 }] }
    const filled = e.putContent({ kind: 'canvasflow/content', version: 1, shapes: [rec(e.currentPageId, 'line', { points: [null, { x: 1, y: 2 }, { x: 5, y: 5 }] })], bindings: [], assets: [] })
    expect((e.getShape(filled[0]!)!.props as { points: unknown }).points).toEqual([{ x: 1, y: 2 }, { x: 5, y: 5 }])
    const r = rec(e.currentPageId, 'line', { ...e.getShapeUtil('line').getDefaultProps(), ...good })
    const [clean] = e.cleanRemoteRecords([r as never]) as ShapeRecord[]
    expect(clean!.props).toBe(r.props)
  })

  it('ArrowShape.setText itself does not need the ends (it only copies props)', () => {
    const e = new TestEditor().editor
    const util = e.getShapeUtil('arrow')
    expect(() => util.setText!({ props: {} } as never, 'x')).not.toThrow()
  })
})
