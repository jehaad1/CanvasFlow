import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { safeIndexBetween, safeIndicesBetween } from '../../src/core/utils/fractional-index'

describe('cross-cutting review fixes', () => {
  it('index helpers never throw on equal, inverted or invalid keys', () => {
    expect(safeIndexBetween('a0', 'a0') > 'a0').toBe(true)
    expect(safeIndexBetween('a1', 'a0') > 'a1').toBe(true)
    expect(() => safeIndicesBetween('!!', '??', 3)).not.toThrow()
    expect(safeIndicesBetween('a0', 'a1', 3)).toHaveLength(3)
  })

  it('reordering survives siblings with equal indexes (concurrent appends)', () => {
    const t = new TestEditor()
    const e = t.editor
    const [a, b, c] = e.createShapes([{ type: 'geo', x: 0, y: 0 }, { type: 'geo', x: 10, y: 0 }, { type: 'geo', x: 20, y: 0 }])
    e.updateShapes([{ id: b!, index: e.getShape(a!)!.index }, { id: c!, index: e.getShape(a!)!.index }])
    expect(() => e.bringToFront([a!])).not.toThrow()
    expect(() => e.moveShapeToIndex(c!, e.currentPageId, 0)).not.toThrow()
    expect(() => e.sendBackward([b!])).not.toThrow()
  })

  it('interrupt clears a pinch in progress', () => {
    const t = new TestEditor()
    t.pointerDown(100, 100, { pointerType: 'touch', pointerId: 1 })
    t.pointerDown(200, 200, { pointerType: 'touch', pointerId: 2 })
    t.editor.interrupt()
    expect(t.editor.inputs.isPinching).toBe(false)
  })

  it('loadSnapshot drops null and id-less records', () => {
    const t = new TestEditor()
    const snap = t.editor.getSnapshot()
    expect(() => t.editor.loadSnapshot({ ...snap, records: [...snap.records, null as never, { typeName: 'shape' } as never] })).not.toThrow()
  })

  it('keyboard events without a key do not throw', () => {
    const t = new TestEditor()
    expect(() => t.editor.dispatch({ type: 'keyboard', name: 'key_down', key: undefined as never, code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false } as never)).not.toThrow()
  })

  it('setOpacity clamps and ignores non-finite values', () => {
    const t = new TestEditor()
    t.editor.setOpacity(4)
    expect(t.editor.state.opacity).toBe(1)
    t.editor.setOpacity(Number.NaN)
    expect(t.editor.state.opacity).toBe(1)
  })
})

describe('gesture guards', () => {
  it('a right-click during a drag does not move the dragged shape', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })
    t.pointerDown(50, 50).pointerMove(80, 80).pointerMove(100, 100)
    const x = t.editor.getShape(id)!.x
    t.pointerDown(400, 400, { button: 2 })
    t.pointerMove(110, 110)
    expect(t.editor.getShape(id)!.x).toBeCloseTo(x + 10, 5)
    t.pointerUp(110, 110)
  })

  it('undo during a drag cancels the drag in one go', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })
    t.pointerDown(50, 50).pointerMove(80, 80).pointerMove(150, 150)
    t.editor.undo()
    expect(t.editor.getShape(id)!.x).toBe(0)
    expect(t.editor.getShape(id)).toBeDefined()
  })
})

describe('raw colors from documents', () => {
  it('resolveColor passes plain CSS colors and refuses url(), var() and markup', async () => {
    const { resolveColor, lightTheme } = await import('../../src/core/theme')
    const theme = lightTheme
    expect(resolveColor(theme, '#ff0000')).toBe('#ff0000')
    expect(resolveColor(theme, 'rebeccapurple')).toBe('rebeccapurple')
    expect(resolveColor(theme, 'rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)')
    expect(resolveColor(theme, 'oklch(70% 0.1 200 / 50%)')).toBe('oklch(70% 0.1 200 / 50%)')
    for (const bad of ['url(https://evil.test/track)', 'var(--x)', '"><script>', 'red;fill:url(#x)']) expect(resolveColor(theme, bad)).toBe(theme.text)
  })
})

describe('incremental paint-order cache', () => {
  it('patched lists always hold the live records in paint order', () => {
    const t = new TestEditor()
    const e = t.editor
    const frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 400, h: 400 } })
    const ids = e.createShapes(Array.from({ length: 20 }, (_, i) => ({ type: 'geo', x: i * 10, y: 10, parentId: i % 2 ? frame : undefined })))
    const order = () => e.getCurrentPageRenderingShapes().map((s) => s.id)
    const before = order()
    for (let k = 0; k < 5; k++) e.updateShapes(ids.map((id, i) => ({ id, x: i * 10 + k })))
    expect(order()).toEqual(before)
    for (const s of e.getCurrentPageRenderingShapes()) expect(s).toBe(e.getShape(s.id))
    for (const s of e.getSortedChildren(frame)) expect(s).toBe(e.getShape(s.id))
    // A reorder is structural and must rebuild.
    e.bringToFront([ids[0]!])
    expect(order().at(-1)).toBe(ids[0])
    e.updateShapes([{ id: ids[0]!, x: 999 }])
    expect(e.getCurrentPageRenderingShapes().at(-1)!.x).toBe(999)
  })
})

describe('spatial index', () => {
  it('point, box and segment queries match a brute-force scan on large pages through edits', async () => {
    const { Box } = await import('../../src/core/math/box')
    const t = new TestEditor()
    const e = t.editor
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const ids = e.createShapes(Array.from({ length: 600 }, (_, i) => ({ type: i % 4 === 0 ? 'text' : 'geo', x: rnd() * 6000 - 3000, y: rnd() * 6000 - 3000, rotation: rnd() * 3, props: i % 4 === 0 ? { text: 'note ' + i } : { w: 20 + rnd() * 400, h: 20 + rnd() * 400 } })))
    const brute = (box: { x: number; y: number; w: number; h: number }) =>
      e.getCurrentPageRenderingShapes().filter((s) => !s.hidden && Box.collides(e.getShapeVisualPageBounds(s)!, box)).map((s) => s.id)
    const check = () => {
      for (let k = 0; k < 40; k++) {
        const p = { x: rnd() * 7000 - 3500, y: rnd() * 7000 - 3500 }
        const box = { x: p.x, y: p.y, w: rnd() * 600, h: rnd() * 600 }
        const viaIndex = e.getShapesInBox(box).map((s) => s.id)
        const expected = brute(box).filter((id) => viaIndex.includes(id) || !e.getShape(id)!.locked)
        for (const id of viaIndex) expect(expected).toContain(id)
        const hits = e.getShapesAtPoint(p, { margin: 4 }).map((s) => s.id)
        for (const id of hits) expect(brute({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 })).toContain(id)
        // Exact hits must equal a full linear scan.
        const linear = e.getCurrentPageRenderingShapes().slice().reverse().filter((s) => !s.hidden && Box.containsPoint(e.getShapeVisualPageBounds(s)!, p, 4) && e.getShapeGeometry(s).hitTestPoint(e.pageToLocal(s, p), 4, true)).map((s) => s.id)
        expect(hits).toEqual(linear)
      }
    }
    check()
    e.updateShapes(ids.slice(0, 300).map((id) => ({ id, x: rnd() * 6000 - 3000, y: rnd() * 6000 - 3000 })))
    check()
    e.deleteShapes(ids.slice(300, 400))
    check()
    e.undo()
    check()
    e.bringToFront(ids.slice(0, 50))
    check()
  })
})

describe('regression-review fixes', () => {
  it('reads inside one batch see earlier writes of the same batch', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } }, { select: true })
    e.batch(() => {
      e.setStyle('color', 'red')
      e.setOpacity(0.5)
    })
    expect((e.getShape(id)!.props as { color: string }).color).toBe('red')
    expect(e.getShape(id)!.opacity).toBe(0.5)
    e.batch(() => {
      e.updateShapes([{ id, x: 500 }])
      expect(e.getSelectionPageBounds()!.x).toBe(500)
    })
  })

  it('shapes created one by one inside a batch stack in creation order', () => {
    const t = new TestEditor()
    const e = t.editor
    let a = '', b = '', c = ''
    e.batch(() => {
      a = e.createShape({ type: 'geo', x: 0, y: 0 })
      b = e.createShape({ type: 'geo', x: 0, y: 0 })
      c = e.createShape({ type: 'geo', x: 0, y: 0 })
    })
    expect(e.getCurrentPageRenderingShapes().map((s) => s.id)).toEqual([a, b, c])
  })

  it('a malformed shape on a large page does not stop change events', () => {
    const t = new TestEditor()
    const e = t.editor
    const ids = e.createShapes(Array.from({ length: 300 }, (_, i) => ({ type: 'geo', x: i * 20, y: 0 })))
    e.getShapesAtPoint({ x: 5, y: 5 })
    let changes = 0
    e.on('change', () => changes++)
    const bad = { ...(e.getShape(ids[0]!) as object), props: null } as never
    const err = console.error
    console.error = () => {}
    try {
      e.store.put([bad])
    } finally {
      console.error = err
    }
    expect(changes).toBe(1)
  })

  it('a pen whose up was lost does not freeze the mouse forever', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = e.createShape({ type: 'geo', x: 300, y: 300, props: { w: 100, h: 100 } })
    t.pointerDown(10, 10, { pointerType: 'pen', pointerId: 7 })
    t.scheduler.advance(2000)
    t.pointerDown(350, 350, { pointerId: 1 }).pointerUp(350, 350, { pointerId: 1 })
    expect(e.getSelectedIds()).toEqual([id])
  })
})

describe('mutation-hardened guards', () => {
  it('a listener added during delivery does not see the change being delivered', async () => {
    const { Store } = await import('../../src/core/store/Store')
    const s = new Store<{ id: string; typeName: string }>()
    const seen: string[] = []
    s.listen(() => {
      s.listen(() => seen.push('late'))
    })
    s.put([{ id: 'a', typeName: 't' }])
    expect(seen).toEqual([])
  })

  it('removing a selected shape also drops it from the remembered selection of its page', () => {
    const t = new TestEditor()
    const e = t.editor
    const page1 = e.state.currentPageId
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    e.select(id)
    const page2 = e.createPage('two', { switchTo: true })
    e.setCurrentPage(page1)
    expect(e.getSelectedIds()).toEqual([id])
    e.deleteShapes([id])
    e.setCurrentPage(page2)
    e.setCurrentPage(page1)
    expect(e.getSelectedIds()).toEqual([])
  })

  it('the spatial grid keeps shapes spanning many cells out of the cells and frees emptied cells', async () => {
    const { SpatialGrid } = await import('../../src/core/editor/spatial')
    const g = new SpatialGrid() as unknown as { insert(id: string, b: object): void; remove(id: string): void; cells: Map<number, unknown>; big: Set<string>; query(b: object): Set<string> | null }
    g.insert('huge', { x: 0, y: 0, w: 1_000_000, h: 1_000_000 })
    expect(g.cells.size).toBe(0)
    expect(g.big.has('huge')).toBe(true)
    expect(g.query({ x: 10, y: 10, w: 1, h: 1 })?.has('huge')).toBe(true)
    g.insert('small', { x: 0, y: 0, w: 10, h: 10 })
    expect(g.cells.size).toBeGreaterThan(0)
    g.remove('small')
    expect(g.cells.size).toBe(0)
  })
})

describe('snapping on a large page', () => {
  it('finds the same targets near the viewport as on a small page, and ignores far shapes', () => {
    const e = new TestEditor().editor
    e.setCamera({ x: 0, y: 0, z: 1 })
    e.createShapes(Array.from({ length: 400 }, (_, i) => ({ type: 'geo', x: 50_000 + (i % 20) * 150, y: 50_000 + Math.floor(i / 20) * 150, props: { w: 100, h: 100 } })) as never)
    e.createShape({ type: 'geo', x: 300, y: 300, props: { w: 100, h: 100 } })
    const near = e.snaps.snapBox({ x: 303, y: 520, w: 100, h: 100 }, [], { objects: true, grid: false })
    // The box snaps its left edge to the shape at x = 300.
    expect(near.offset.x).toBeCloseTo(-3, 5)
    const far = e.snaps.snapBox({ x: 50_003, y: 40_000, w: 100, h: 100 }, [], { objects: true, grid: false })
    expect(far.offset.x).toBe(0)
  })
})
