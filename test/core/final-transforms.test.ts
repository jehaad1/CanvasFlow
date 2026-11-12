import { describe, expect, it } from 'vitest'
import { remapContent } from '../../src/core/editor/content'
import { captureTransform, computeResize, rotateShapes } from '../../src/core/editor/transforms'
import { TestEditor } from './helpers'

const noSnap = { initialState: { objectSnap: false } }
type P = Record<string, unknown>

function peerSet(t: TestEditor, id: string, patch: { props?: P; opacity?: number }) {
  const s = t.editor.getShape(id)!
  t.editor.mergeRemoteChanges(() => {
    t.editor.store.put([{ ...s, ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}), props: { ...s.props, ...(patch.props ?? {}) } } as never])
  })
}
const props = (t: TestEditor, id: string) => t.editor.getShape(id)!.props as { w: number; h: number; color: string }

describe('peer edits survive our resize and rotate', () => {
  it('resize keeps a color a peer set mid-gesture', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(100, 100).pointerMove(150, 150)
    expect(t.editor.state.toolPath).toBe('select.resizing')
    peerSet(t, a, { props: { color: 'red' } })
    t.pointerMove(200, 200)
    expect(props(t, a).color).toBe('red')
    expect(props(t, a).w).toBe(200)
    t.pointerUp(200, 200)
    expect(props(t, a).color).toBe('red')
    expect(props(t, a).w).toBe(200)
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('resize of several shapes keeps each peer edit', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(400, 100).pointerMove(430, 130)
    peerSet(t, b, { props: { color: 'blue' }, opacity: 0.5 })
    t.pointerMove(460, 160)
    t.pointerUp(460, 160)
    expect(props(t, b).color).toBe('blue')
    expect(t.editor.getShape(b)!.opacity).toBe(0.5)
  })

  it('resize is one undo step and Escape restores the original size', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(100, 100).pointerMove(150, 150)
    peerSet(t, a, { props: { color: 'red' } })
    t.pointerMove(200, 200)
    t.key('Escape')
    expect(props(t, a).w).toBe(100)
    expect(props(t, a).h).toBe(100)
    expect(t.editor.getShape(a)!.x).toBe(0)
    expect(t.editor.history.isOpen).toBe(false)

    t.pointerDown(100, 100).pointerMove(200, 200).pointerUp(200, 200)
    expect(props(t, a).w).toBe(200)
    t.editor.undo()
    expect(props(t, a).w).toBe(100)
    expect(props(t, a).h).toBe(100)
  })

  it('rotate keeps a color and opacity a peer set mid-gesture', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(200, -26).pointerMove(260, -26)
    expect(t.editor.state.toolPath).toBe('select.rotating')
    peerSet(t, a, { props: { color: 'green' }, opacity: 0.4 })
    t.pointerMove(300, 0)
    expect(t.editor.getShape(a)!.rotation).not.toBe(0)
    t.pointerUp(300, 0)
    expect(props(t, a).color).toBe('green')
    expect(t.editor.getShape(a)!.opacity).toBe(0.4)
    expect(t.editor.getShape(a)!.rotation).not.toBe(0)
  })

  it('rotate Escape restores the original pose', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(200, -26).pointerMove(260, -26)
    peerSet(t, a, { props: { color: 'green' } })
    t.pointerMove(300, 0)
    t.key('Escape')
    expect(t.editor.getShape(a)!.rotation).toBe(0)
    expect(t.editor.getShape(a)!.x).toBe(0)
    expect(t.editor.getShape(b)!.x).toBe(300)
  })
})

describe('distribute keeps the true outer extent', () => {
  it('does not shrink when the last unit by center is not the furthest', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 50, 20)
    const b = t.rect(100, 0, 300, 20)
    const c = t.rect(330, 0, 40, 20)
    t.editor.distributeShapes([a, b, c], 'horizontal')
    const bounds = t.editor.getShapesPageBounds([a, b, c].map((id) => t.editor.getShape(id)!))!
    expect(bounds.x).toBeCloseTo(0)
    expect(bounds.x + bounds.w).toBeCloseTo(400)
    const g1 = t.editor.getShape(b)!.x - 50
    const g2 = t.editor.getShape(c)!.x - (t.editor.getShape(b)!.x + 300)
    expect(g1).toBeCloseTo(g2)
  })

  it('keeps the result for equal sizes, vertically too', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(100, 10)
    const c = t.rect(500, 0)
    t.editor.distributeShapes([a, b, c], 'horizontal')
    expect([a, b, c].map((id) => t.editor.getShape(id)!.x)).toEqual([0, 250, 500])
    const d = t.rect(0, 1000)
    const e = t.rect(0, 1100)
    const f = t.rect(0, 1500)
    t.editor.distributeShapes([d, e, f], 'vertical')
    expect([d, e, f].map((id) => t.editor.getShape(id)!.y)).toEqual([1000, 1250, 1500])
  })

  it('leaves locked shapes where they are', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(100, 0)
    const l = t.rect(150, 0)
    const c = t.rect(500, 0)
    t.editor.updateShape({ id: l, locked: true })
    t.editor.distributeShapes([a, b, l, c], 'horizontal')
    expect(t.editor.getShape(l)!.x).toBe(150)
    expect([a, b, c].map((id) => t.editor.getShape(id)!.x)).toEqual([0, 250, 500])
  })
})

describe('computeResize edge cases', () => {
  const snapOf = (w: number, h: number) => ({ ids: [], shapes: new Map(), bounds: { x: 0, y: 0, w, h }, rotation: 0, center: { x: w / 2, y: h / 2 } })

  it('a uniform side-handle drag cannot collapse the other axis', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const snap = captureTransform(t.editor, [a])!
    const res = computeResize(snap, 'right', { x: 100, y: 50 }, { x: 0.1, y: 50 }, { uniform: true, fromCenter: false })
    expect(Math.abs(res.scaleX) * 100).toBeGreaterThanOrEqual(1 - 1e-9)
    expect(Math.abs(res.scaleY) * 100).toBeGreaterThanOrEqual(1 - 1e-9)
    expect(Math.abs(res.scaleX)).toBeCloseTo(Math.abs(res.scaleY))
  })

  it('a uniform corner drag on a flat selection follows the axis that has size', () => {
    const res = computeResize(snapOf(100, 0), 'bottom_right', { x: 100, y: 0 }, { x: 50, y: 0 }, { uniform: true, fromCenter: false })
    expect(res.scaleX).toBeCloseTo(0.5)
    expect(Number.isFinite(res.scaleY)).toBe(true)
  })

  it('a non-finite pointer never yields NaN scales', () => {
    const res = computeResize(snapOf(100, 100), 'bottom_right', { x: 100, y: 100 }, { x: Number.NaN, y: 5 }, { uniform: false, fromCenter: false })
    expect(Number.isFinite(res.scaleX)).toBe(true)
    expect(Number.isFinite(res.scaleY)).toBe(true)
  })

  it('a non-finite rotation delta leaves shapes where they are', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(10, 20)
    const snap = captureTransform(t.editor, [a])!
    const [r] = rotateShapes(t.editor, snap, Number.NaN)
    expect(Number.isFinite(r!.x) && Number.isFinite(r!.y) && Number.isFinite(r!.rotation)).toBe(true)
    expect(r!.x).toBeCloseTo(10)
    expect(r!.rotation).toBe(0)
  })
})

describe('selections with frames and mirrored shapes', () => {
  it('rotating a selection that holds a frame carries the frame children along', () => {
    const t = new TestEditor(noSnap)
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 200 } })
    const kid = t.editor.createShape({ type: 'geo', x: 50, y: 50, parentId: frame, props: { w: 40, h: 40 } })
    expect(t.editor.getShape(kid)!.parentId).toBe(frame)
    const other = t.rect(400, 0)
    const before = { fx: t.editor.getShape(frame)!.x, fy: t.editor.getShape(frame)!.y, kx: 50, ky: 50 }
    t.editor.rotateShapesBy([frame, other], Math.PI / 2)
    const f = t.editor.getShape(frame)!
    const k = t.editor.getShape(kid)!
    expect(f.rotation).toBe(0)
    expect(k.x - f.x).toBeCloseTo(before.kx - before.fx)
    expect(k.y - f.y).toBeCloseTo(before.ky - before.fy)
  })

  it('flipping mixed-rotation shapes keeps rotation normalized', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.updateShape({ id: a, rotation: 0.3 })
    t.editor.updateShape({ id: b, rotation: 1 })
    t.editor.flipShapes([a, b], 'vertical')
    for (const id of [a, b]) {
      const r = t.editor.getShape(id)!.rotation
      expect(r).toBeGreaterThanOrEqual(0)
      expect(r).toBeLessThan(Math.PI * 2)
    }
  })
})

describe('content from outside', () => {
  it('coerces non-numeric geometry fields so a paste cannot move shapes to NaN or concatenate strings', () => {
    const bad = { id: 'shape:x', typeName: 'shape', type: 'geo', pageId: 'p', parentId: 'p', index: 'a1', x: '5', y: null, rotation: Number.NaN, opacity: 'x', locked: 'no', hidden: 1, groupIds: [], props: { w: 10, h: 10 }, meta: {} }
    const { shapes } = remapContent({ kind: 'canvasflow/content', version: 1, shapes: [bad as never], bindings: [], assets: [] }, 'page:1')
    const s = shapes[0]!
    expect(s.x).toBe(0)
    expect(s.y).toBe(0)
    expect(s.rotation).toBe(0)
    expect(s.opacity).toBe(1)
    expect(s.locked).toBe(false)
    expect(s.hidden).toBe(false)
  })

  it('pasting such content places it at finite coordinates', () => {
    const t = new TestEditor()
    const bad = { id: 'shape:x', typeName: 'shape', type: 'geo', pageId: 'p', parentId: 'p', index: 'a1', x: '5', y: 7, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { geo: 'rectangle', w: 10, h: 10 }, meta: {} }
    const [id] = t.editor.putContent({ kind: 'canvasflow/content', version: 1, shapes: [bad as never], bindings: [], assets: [] }, { offset: { x: 10, y: 10 } })
    const s = t.editor.getShape(id!)!
    expect(s.x).toBe(10)
    expect(s.y).toBe(17)
  })
})

describe('snapping with odd settings', () => {
  it('an infinite grid size never snaps to NaN', () => {
    const t = new TestEditor()
    t.editor.updateDocument({ gridSize: Number.POSITIVE_INFINITY })
    const r = t.editor.snaps.snapPoint({ x: 3, y: 4 }, [], { objects: false, grid: true })
    expect(r.point.x).toBe(3)
    expect(r.point.y).toBe(4)
    const b = t.editor.snaps.snapBox({ x: 3, y: 4, w: 10, h: 10 }, [], { objects: false, grid: true })
    expect(b.offset).toEqual({ x: 0, y: 0 })
  })
})
