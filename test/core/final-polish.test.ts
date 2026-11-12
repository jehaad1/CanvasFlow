import { describe, expect, it, vi } from 'vitest'
import { ARROW_GAP, ARROW_STUB } from '../../src/core/editor/arrows'
import { geoVertices } from '../../src/core/shapes/GeoShape'
import { Mat } from '../../src/core/math/mat'
import type { VecLike } from '../../src/core/math/vec'
import type { ArrowShape } from '../../src/core/shapes/ArrowShape'
import { memoryStorage, persistencePlugin, sanitizeSession } from '../../src/core/persistence'
import { createSvgPaintContext, nodeToSvg } from '../../src/core/render/svg'
import type { RenderNode } from '../../src/core/render/nodes'
import { TestEditor } from './helpers'

declare module '../../src/core/editor/types' {
  interface CustomEvents {
    'polish:ready': { count: number }
  }
}

const arrowAt = (t: TestEditor, props: Record<string, unknown> = {}) =>
  t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, ...props } })

const terminal = (t: TestEditor, id: string, k: 'start' | 'end'): VecLike => {
  const a = t.editor.getShape(id) as ArrowShape
  return Mat.applyToPoint(t.editor.getShapePageTransform(a), a.props[k])
}

describe('closed event names', () => {
  it('a typo in an event name does not compile', () => {
    const t = new TestEditor()
    // @ts-expect-error not an editor event
    const off = t.editor.on('chnage', () => {})
    // @ts-expect-error not an editor event
    t.editor.emit('chnage', undefined)
    off()
  })

  it('plugins use their own events through onCustom and emitCustom, typed when declared', () => {
    const t = new TestEditor()
    const seen: number[] = []
    const off = t.editor.onCustom('polish:ready', (p) => seen.push(p.count))
    t.editor.emitCustom('polish:ready', { count: 3 })
    off()
    t.editor.emitCustom('polish:ready', { count: 4 })
    expect(seen).toEqual([3])
  })

  it('undeclared custom names carry an unknown payload and never reach built-in listeners', () => {
    const t = new TestEditor()
    const custom: unknown[] = []
    const builtIn = vi.fn()
    t.editor.onCustom('my-plugin:thing', (p) => custom.push(p))
    t.editor.on('toast', builtIn)
    t.editor.emitCustom('my-plugin:thing', { a: 1 })
    t.editor.emitCustom('toast', { message: 'hi' })
    expect(custom).toEqual([{ a: 1 }])
    expect(builtIn).not.toHaveBeenCalled()
  })

  it('dispose drops custom listeners too', () => {
    const t = new TestEditor()
    const fn = vi.fn()
    t.editor.onCustom('x:y', fn)
    t.editor.dispose()
    t.editor.emitCustom('x:y', 1)
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('arrow bound to a mirrored target', () => {
  const setup = (geo: string, rotation = 0) => {
    const t = new TestEditor()
    const target = t.editor.createShape({ type: 'geo', x: 300, y: 100, rotation, props: { geo, w: 200, h: 100 } })
    const arrow = arrowAt(t)
    return { t, target, arrow }
  }
  /** Local coordinates of the arrow end in the target's frame. */
  const localEnd = (t: TestEditor, arrow: string, target: string) => Mat.applyToPoint(Mat.invert(t.editor.getShapePageTransform(t.editor.getShape(target)!)), terminal(t, arrow, 'end'))

  it('flipX keeps the end on the same point of a parallelogram', () => {
    const { t, target, arrow } = setup('parallelogram')
    const v = geoVertices('parallelogram', 200, 100)[0]!
    t.editor.bindArrow(arrow, 'end', target, { x: v.x / 200, y: v.y / 100 }, true)
    const before = terminal(t, arrow, 'end')
    t.editor.flipShapes([target], 'horizontal')
    // The vertex moved to the other side of the shape; the end went with it.
    const mirrored = geoVertices('parallelogram', 200, 100, { flipX: true })
    const local = localEnd(t, arrow, target)
    expect(mirrored.some((m) => Math.abs(m.x - local.x) < 1e-3 && Math.abs(m.y - local.y) < 1e-3)).toBe(true)
    expect(terminal(t, arrow, 'end').x).toBeCloseTo(2 * 400 - before.x, 3)
    expect(terminal(t, arrow, 'end').y).toBeCloseTo(before.y, 3)
  })

  it('flipY keeps the end on the same point of a triangle', () => {
    const { t, target, arrow } = setup('triangle')
    const v = geoVertices('triangle', 200, 100)[0]!
    t.editor.bindArrow(arrow, 'end', target, { x: v.x / 200, y: v.y / 100 }, true)
    const before = terminal(t, arrow, 'end')
    t.editor.flipShapes([target], 'vertical')
    const local = localEnd(t, arrow, target)
    const mirrored = geoVertices('triangle', 200, 100, { flipY: true })
    expect(mirrored.some((m) => Math.abs(m.x - local.x) < 1e-3 && Math.abs(m.y - local.y) < 1e-3)).toBe(true)
    expect(terminal(t, arrow, 'end').x).toBeCloseTo(before.x, 3)
    expect(terminal(t, arrow, 'end').y).toBeCloseTo(2 * 150 - before.y, 3)
  })

  it('a rotated geo mirrors across its own axis, not the page axis', () => {
    const { t, target, arrow } = setup('parallelogram', Math.PI / 6)
    const v = geoVertices('parallelogram', 200, 100)[0]!
    t.editor.bindArrow(arrow, 'end', target, { x: v.x / 200, y: v.y / 100 }, true)
    const T0 = t.editor.getShapePageTransform(t.editor.getShape(target)!)
    t.editor.flipShapes([target], 'horizontal')
    const T1 = t.editor.getShapePageTransform(t.editor.getShape(target)!)
    const expected = Mat.applyToPoint(T1, { x: 200 - v.x, y: v.y })
    const got = terminal(t, arrow, 'end')
    expect(got.x).toBeCloseTo(expected.x, 3)
    expect(got.y).toBeCloseTo(expected.y, 3)
    // And the shape itself did not move (it flips about its own center).
    expect(Mat.applyToPoint(T1, { x: 100, y: 50 }).x).toBeCloseTo(Mat.applyToPoint(T0, { x: 100, y: 50 }).x, 3)
  })

  it('a rotated triangle flipped vertically keeps the end on its tip', () => {
    const { t, target, arrow } = setup('triangle', -Math.PI / 5)
    const tip = geoVertices('triangle', 200, 100)[0]!
    t.editor.bindArrow(arrow, 'end', target, { x: tip.x / 200, y: tip.y / 100 }, true)
    t.editor.flipShapes([target], 'vertical')
    const T1 = t.editor.getShapePageTransform(t.editor.getShape(target)!)
    const expected = Mat.applyToPoint(T1, { x: tip.x, y: 100 - tip.y })
    const got = terminal(t, arrow, 'end')
    expect(got.x).toBeCloseTo(expected.x, 3)
    expect(got.y).toBeCloseTo(expected.y, 3)
  })

  it('flipping twice, or undoing the flip, brings the anchor back', () => {
    const { t, target, arrow } = setup('parallelogram')
    t.editor.bindArrow(arrow, 'end', target, { x: 0.2, y: 0.3 }, true)
    const before = terminal(t, arrow, 'end')
    t.editor.flipShapes([target], 'horizontal')
    expect(terminal(t, arrow, 'end').x).not.toBeCloseTo(before.x, 1)
    t.editor.undo()
    expect(t.editor.getArrowBindings(arrow).end!.props.anchor).toEqual({ x: 0.2, y: 0.3 })
    expect(terminal(t, arrow, 'end').x).toBeCloseTo(before.x, 3)
    t.editor.flipShapes([target], 'horizontal')
    t.editor.flipShapes([target], 'horizontal')
    expect(t.editor.getArrowBindings(arrow).end!.props.anchor.x).toBeCloseTo(0.2, 6)
  })

  it('dragging a handle across the opposite edge mirrors the anchor too', () => {
    const { t, target, arrow } = setup('parallelogram')
    t.editor.bindArrow(arrow, 'end', target, { x: 0.25, y: 0.5 }, true)
    t.editor.select(target)
    // Drag the right handle (x 500, y 150) far past the left edge (x 300).
    t.drag([500, 150], [200, 150])
    const shape = t.editor.getShape(target) as { props: { flipX?: boolean } }
    expect(shape.props.flipX).toBe(true)
    expect(t.editor.getArrowBindings(arrow).end!.props.anchor.x).toBeCloseTo(0.75, 6)
  })

  it('a shape that looks the same mirrored keeps its anchor, and a floating end stays at the center', () => {
    const { t, target, arrow } = setup('rectangle')
    t.editor.bindArrow(arrow, 'end', target, { x: 0.25, y: 0.5 }, true)
    t.editor.flipShapes([target], 'horizontal')
    expect(t.editor.getArrowBindings(arrow).end!.props.anchor).toEqual({ x: 0.25, y: 0.5 })
    const t2 = setup('triangle')
    t2.t.editor.bindArrow(t2.arrow, 'end', t2.target, { x: 0.5, y: 0.5 }, false)
    t2.t.editor.flipShapes([t2.target], 'vertical')
    expect(t2.t.editor.getArrowBindings(t2.arrow).end!.props.anchor).toEqual({ x: 0.5, y: 0.5 })
  })
})

describe('both ends floating on the same shape', () => {
  const dist = (a: VecLike, b: VecLike) => Math.hypot(a.x - b.x, a.y - b.y)

  for (const arrowKind of ['straight', 'curved', 'elbow']) {
    it(`${arrowKind}: draws a stub on the right side instead of a point at the center`, () => {
      const t = new TestEditor()
      const target = t.rect(300, 100, 200, 100)
      const arrow = arrowAt(t, { arrowKind })
      t.editor.bindArrow(arrow, 'start', target, { x: 0.5, y: 0.5 }, false)
      t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
      const s = terminal(t, arrow, 'start')
      const e = terminal(t, arrow, 'end')
      expect(dist(s, e)).toBeCloseTo(ARROW_STUB, 3)
      // The end touches the shape (one gap away from its right side) and the start is out in front of it.
      expect(e.x).toBeCloseTo(500 + ARROW_GAP, 3)
      expect(e.y).toBeCloseTo(150, 3)
      expect(s.x).toBeCloseTo(500 + ARROW_GAP + ARROW_STUB, 3)
    })
  }

  it('follows the shape when it moves or turns', () => {
    const t = new TestEditor()
    const target = t.rect(300, 100, 200, 100)
    const arrow = arrowAt(t)
    t.editor.bindArrow(arrow, 'start', target, { x: 0.5, y: 0.5 }, false)
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    t.editor.updateShape({ id: target, x: 0, y: 0 })
    expect(terminal(t, arrow, 'end').x).toBeCloseTo(200 + ARROW_GAP, 3)
    t.editor.updateShape({ id: target, rotation: Math.PI / 2 })
    // Turned a quarter: the shape's own right side now faces down the page.
    const e = terminal(t, arrow, 'end')
    const s = terminal(t, arrow, 'start')
    expect(dist(s, e)).toBeCloseTo(ARROW_STUB, 3)
    expect(s.y).toBeGreaterThan(e.y)
  })

  it('a middle point still decides the direction', () => {
    const t = new TestEditor()
    const target = t.rect(300, 100, 200, 100)
    const arrow = arrowAt(t, { mid: [{ x: 400, y: -200 }] })
    t.editor.bindArrow(arrow, 'start', target, { x: 0.5, y: 0.5 }, false)
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    // Both ends head for the point above the shape, so they leave through its top, not as a stub on the right.
    expect(terminal(t, arrow, 'start').y).toBeLessThan(100)
    expect(terminal(t, arrow, 'end').y).toBeLessThan(100)
  })
})

describe('a stale child cache is never patched', () => {
  it('a missed change forces a rebuild instead of patching the old cache', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.getCurrentPageRenderingShapes() // warm the caches
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const real = (t.editor as unknown as { patchTreeCaches: (...args: unknown[]) => boolean }).patchTreeCaches
    // The first change never reaches the cache patch (a listener failed): the cache is now one version behind.
    const host = t.editor as unknown as { patchTreeCaches: (...args: unknown[]) => boolean }
    const spy = vi.spyOn(host, 'patchTreeCaches').mockImplementationOnce(() => {
      throw new Error('lost')
    })
    t.editor.updateShape({ id: a, x: 500 })
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockImplementation(real)
    t.editor.updateShape({ id: b, x: 700 })
    err.mockRestore()
    const xs = new Map(t.editor.getCurrentPageRenderingShapes().map((s) => [s.id, s.x]))
    expect(xs.get(a)).toBe(500)
    expect(xs.get(b)).toBe(700)
  })
})

describe('restored session state is checked', () => {
  /** `session` may be a function of the editor's page id; `{ raw }` is stored as is (JSON can carry an own `__proto__` key). */
  const load = async (session: unknown, sessionKeys?: never) => {
    const storage = memoryStorage()
    let page = ''
    const encode = () => {
      const v = typeof session === 'function' ? (session as (p: string) => unknown)(page) : session
      return v && typeof v === 'object' && 'raw' in v ? String((v as { raw: string }).raw) : JSON.stringify(v)
    }
    // The session is read after the editor exists, so its page id is known by then.
    const base = storage.get
    storage.get = (k: string) => (k === 'canvasflow:session:doc' ? encode() : base(k))
    const plugin = persistencePlugin({ key: 'doc', storage, delay: 5, ...(sessionKeys ? { sessionKeys } : {}) })
    const t = new TestEditor({ plugins: [plugin] })
    page = t.editor.getCurrentPage().id
    await plugin.controller.loaded
    return { t, page }
  }

  it('keeps well-formed values', async () => {
    const { t, page } = await load(
      (p: string) => ({ cameras: { [p]: { x: 5, y: 6, z: 2 } }, theme: 'dark', grid: 'lines', gridSnap: true, wheelBehavior: 'zoom', styles: { size: 'l', color: 'blue', fontSize: 36 } }),
    )
    expect(t.editor.camera).toEqual({ x: 5, y: 6, z: 2 })
    expect(t.editor.state.theme).toBe('dark')
    expect(t.editor.state.grid).toBe('lines')
    expect(t.editor.state.gridSnap).toBe(true)
    expect(t.editor.state.wheelBehavior).toBe('zoom')
    expect(t.editor.state.styles).toMatchObject({ size: 'l', color: 'blue', fontSize: 36 })
    expect(page).toBeTruthy()
  })

  it('ignores every value of the wrong kind and keeps the defaults', async () => {
    const fresh = new TestEditor().editor.state
    const { t } = await load(() => ({
      currentPageId: { evil: true },
      cameras: [1, 2, 3],
      theme: 'neon',
      grid: 3,
      gridSnap: 'yes',
      objectSnap: 1,
      toolLocked: [],
      isPenMode: null,
      brushMode: {},
      wheelBehavior: 'spin',
      styles: 'red',
    }))
    const s = t.editor.state
    expect(s.cameras).toEqual(fresh.cameras)
    expect(s.theme).toBe(fresh.theme)
    expect(s.grid).toBe(fresh.grid)
    expect(s.gridSnap).toBe(fresh.gridSnap)
    expect(s.objectSnap).toBe(fresh.objectSnap)
    expect(s.toolLocked).toBe(fresh.toolLocked)
    expect(s.isPenMode).toBe(fresh.isPenMode)
    expect(s.brushMode).toBe(fresh.brushMode)
    expect(s.wheelBehavior).toBe(fresh.wheelBehavior)
    expect(s.styles).toEqual(fresh.styles)
  })

  it('drops bad camera entries and clamps the zoom', async () => {
    const { t, page } = await load((p: string) => ({
      raw: `{"cameras":{"${p}":{"x":1,"y":2,"z":1e308},"page:nope":{"x":1,"y":1,"z":1},"__proto__":{"x":1,"y":1,"z":1}}}`,
    }))
    expect(t.editor.state.cameras[page]).toEqual({ x: 1, y: 2, z: 16 })
    expect(Object.keys(t.editor.state.cameras)).toEqual([page])
    for (const bad of [{ x: 'a', y: 0, z: 1 }, { x: 0, y: null, z: 1 }, { x: 0, y: 0, z: -2 }, { x: 0, y: 0, z: 0 }, 'cam', null, [1, 2, 3]]) {
      const r = await load((p: string) => ({ cameras: { [p]: bad } }))
      expect(r.t.editor.state.cameras[r.page]).toBeUndefined()
    }
  })

  it('keeps only valid style values, field by field', async () => {
    const { t } = await load({ styles: { color: 7, fill: 'bogus', size: 'xl', dash: 'dotted', fontSize: 'big', font: '', align: ['x'], arrowKind: 'elbow' } })
    expect(t.editor.state.styles).toMatchObject({ size: 'xl', dash: 'dotted', arrowKind: 'elbow', fill: 'none', fontSize: 24, align: 'middle' })
    expect(t.editor.state.styles.color).not.toBe(7)
    expect(t.editor.state.styles.font).not.toBe('')
  })

  it('selection ids must be strings that exist, and non-array values are ignored', async () => {
    const storage = memoryStorage()
    const first = persistencePlugin({ key: 'doc', storage, delay: 5 })
    const a = new TestEditor({ plugins: [first] })
    await first.controller.loaded
    const id = a.rect(0, 0)
    await first.controller.flush()
    const page = a.editor.getCurrentPage().id
    const keys = ['selectedIds', 'selections', 'focusedGroupId'] as never
    const run = async (session: unknown) => {
      storage.data.set('canvasflow:session:doc', JSON.stringify(session))
      const p = persistencePlugin({ key: 'doc', storage, delay: 5, sessionKeys: keys })
      const t = new TestEditor({ plugins: [p] })
      await p.controller.loaded
      return t.editor.state
    }
    const ok = await run({ selectedIds: [id, 'shape:ghost', 5, null, { id }], selections: { [page]: [id, 9], 'page:ghost': [id] }, focusedGroupId: 7 })
    expect(ok.selectedIds).toEqual([id])
    expect(ok.selections).toEqual({ [page]: [id] })
    expect(ok.focusedGroupId).toBeNull()
    const bad = await run({ selectedIds: 'abc', selections: 'x', focusedGroupId: { a: 1 } })
    expect(bad.selectedIds).toEqual([])
    // Nothing selected on the page, and no other page named. (The stored board and a new editor share the first page's id,
    // `page:first`, so loading switches no page and need not write an empty entry for it.)
    expect(bad.selections[page] ?? []).toEqual([])
    expect(Object.keys(bad.selections).filter((k) => k !== page)).toEqual([])
    expect(bad.focusedGroupId).toBeNull()
  })

  it('survives a session that is not an object at all', async () => {
    for (const junk of [null, 5, 'text', [1, 2], true]) {
      const { t } = await load(junk)
      expect(t.editor.state.theme).toBe('light')
    }
  })

  it('sanitizeSession ignores names that only exist on Object.prototype', () => {
    const t = new TestEditor()
    const stored = JSON.parse('{"__proto__":{"x":1},"constructor":1,"toString":"a","hasOwnProperty":[],"theme":"dark"}')
    expect(sanitizeSession(t.editor, stored)).toEqual({ theme: 'dark' })
  })

  it('ignores keys the plugin does not manage', async () => {
    const { t } = await load({ readonly: true, toolId: 'draw', direction: 'rtl', theme: 'dark' })
    expect(t.editor.state.readonly).toBe(false)
    expect(t.editor.state.toolId).not.toBe('draw')
    expect(t.editor.state.theme).toBe('dark')
  })
})

describe('pattern fills in the string export', () => {
  const rect = (fill: unknown): RenderNode => ({ type: 'rect', x: 0, y: 0, w: 10, h: 10, fill } as unknown as RenderNode)
  const render = (fills: unknown[]) => {
    const ctx = createSvgPaintContext((c) => c, (f) => f)
    fills.forEach((f) => nodeToSvg(rect(f), ctx))
    return ctx.defs
  }

  it('caps the gap and shares one pattern between values that draw the same', () => {
    const huge = render([
      { pattern: 'dots', color: 'red', gap: 1e9 },
      { pattern: 'dots', color: 'red', gap: 5e8 },
      { pattern: 'dots', color: 'red', gap: 512 },
    ])
    expect(huge).toHaveLength(1)
    expect(huge[0]).toContain('width="512"')
    const unusable = render([
      { pattern: 'dots', color: 'red' },
      { pattern: 'dots', color: 'red', gap: NaN },
      { pattern: 'dots', color: 'red', gap: Infinity },
      { pattern: 'dots', color: 'red', gap: -3 },
      { pattern: 'dots', color: 'red', gap: 0 },
      { pattern: 'dots', color: 'red', gap: '<x>' },
      { pattern: 'dots', color: 'red', gap: 8 },
    ])
    expect(unusable).toHaveLength(1)
    expect(unusable[0]).toContain('width="8"')
  })

  it('an unknown kind is drawn (and shared) as hachure and never reaches the markup', () => {
    const defs = render([{ pattern: 'hachure', color: 'red' }, { pattern: 'evil"><script>', color: 'red' }, { pattern: 7, color: 'red' }])
    expect(defs).toHaveLength(1)
    expect(defs.join('')).not.toContain('script')
  })

  it('different colors or gaps are different patterns', () => {
    expect(render([{ pattern: 'dots', color: 'red', gap: 8 }, { pattern: 'dots', color: 'blue', gap: 8 }, { pattern: 'dots', color: 'red', gap: 9 }])).toHaveLength(3)
  })
})
