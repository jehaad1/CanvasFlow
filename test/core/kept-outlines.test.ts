import { describe, expect, it } from 'vitest'
import { GeoShapeUtil, Geometry, createEditor, defaultShapeUtils, rectVertices } from '../../src/core/index'
import type { AnyRecord, Editor, GeoShape, RecordsDiff, ShapeRecord } from '../../src/core/index'

// The outline of a shape outlives a move. It must never outlive anything it depends on.
const geometry = (e: Editor, id: string) => e.getShapeGeometry(e.getShape(id)!)
const known = (e: Editor) => (e as unknown as { measured: Map<string, unknown> }).measured

describe('outlines kept across moves', () => {
  it('keeps the outline when only x, y, rotation or meta change, and moves the bounds', () => {
    const e = createEditor()
    const id = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 50 } })
    const before = geometry(e, id)
    e.updateShape({ id, x: 40, y: 5 })
    expect(geometry(e, id)).toBe(before)
    expect(e.getShapePageBounds(id)).toMatchObject({ x: 40, y: 5, w: 100, h: 50 })
    e.updateShape({ id, rotation: Math.PI / 2 })
    expect(geometry(e, id)).toBe(before)
    expect(e.getShapePageBounds(id)!.w).toBeCloseTo(50)
  })

  it('makes a new outline when props or the type change, also when nobody asked in between', () => {
    const e = createEditor()
    const id = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 50 } })
    geometry(e, id)
    e.updateShape({ id, x: 5 })
    e.updateShape({ id, props: { w: 300 } })
    e.updateShape({ id, x: 0 })
    expect(e.getShapePageBounds(id)!.w).toBe(300)
    const s = e.getShape(id)!
    e.store.put([{ ...s, type: 'nothing-known' } as ShapeRecord])
    const other = geometry(e, id)
    e.store.put([{ ...e.getShape(id)!, type: 'geo' } as ShapeRecord])
    expect(geometry(e, id)).not.toBe(other)
  })

  it('answers for the record it is asked about, not for the one in the document', () => {
    const e = createEditor()
    const id = e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 50 } })
    const old = e.getShape(id)!
    e.getShapePageBounds(old)
    e.updateShape({ id, x: 500, props: { w: 10 } })
    expect(e.getShapePageBounds(id)).toMatchObject({ x: 500, w: 10 })
    expect(e.getShapePageBounds(old)).toMatchObject({ x: 0, w: 100 })
    expect(e.getShapePageBounds({ ...old, x: 7 })).toMatchObject({ x: 7, w: 100 })
    expect(e.getShapePageBounds(id)).toMatchObject({ x: 500, w: 10 })
  })

  it('does not trust a subclass that did not say its outline comes from props alone', () => {
    class Tall extends GeoShapeUtil {
      static override type = 'tall' as never
      override getGeometry(s: GeoShape) {
        return new Geometry(rectVertices(s.props.w, (s.meta as { tall?: number }).tall ?? 10), { isClosed: true, isFilled: true })
      }
    }
    const e = createEditor({ shapes: [...defaultShapeUtils, Tall as never] })
    const id = e.createShape({ type: 'tall', x: 0, y: 0, props: { w: 100, h: 50 } })
    expect(e.getShapePageBounds(id)!.h).toBe(10)
    e.updateShape({ id, meta: { tall: 80 } })
    expect(e.getShapePageBounds(id)!.h).toBe(80)
  })

  it('does not keep the route of an elbow arrow, which depends on the shapes it is attached to', () => {
    const e = createEditor()
    const [a, b] = e.createShapes([{ type: 'geo', x: 0, y: 0, props: { w: 80, h: 80 } }, { type: 'geo', x: 300, y: 250, props: { w: 80, h: 80 } }])
    const arrow = e.createShape({ type: 'arrow', x: 0, y: 0, props: { arrowKind: 'elbow', start: { x: 40, y: 40 }, end: { x: 340, y: 290 } } })
    e.bindArrow(arrow, 'start', a!, { x: 0.5, y: 0.5 }, true)
    e.bindArrow(arrow, 'end', b!, { x: 0.5, y: 0.5 }, true)
    const before = geometry(e, arrow).vertices
    // A quarter turn around its center: the end stays where it is (same props), but the arrow now leaves by another side.
    e.updateShape({ id: b!, x: 380, y: 250, rotation: Math.PI / 2 })
    e.updateShape({ id: arrow, meta: { touched: true } })
    const after = geometry(e, arrow).vertices
    e.invalidateGeometry()
    expect(after).toEqual(geometry(e, arrow).vertices)
    expect(after).not.toEqual(before)
  })

  it('forgets outlines when the text measurer or the direction changes', () => {
    const e = createEditor()
    const id = e.createShape({ type: 'text', x: 0, y: 0, props: { text: 'hello' } })
    const before = geometry(e, id)
    e.invalidateGeometry()
    expect(geometry(e, id)).not.toBe(before)
    const again = geometry(e, id)
    e.setDirection('rtl')
    expect(geometry(e, id)).not.toBe(again)
    // Set as plain state, the direction still reaches a shape at its next move.
    const rtl = geometry(e, id)
    e.updateState({ direction: 'ltr' })
    e.nudgeShapes([id], 1, 0)
    expect(geometry(e, id)).not.toBe(rtl)
  })

  it('holds nothing for shapes that are gone, and nothing old in the undo history', () => {
    const e = createEditor()
    const ids = e.createShapes(Array.from({ length: 50 }, (_, i) => ({ type: 'geo', x: i, y: 0 })))
    for (const id of ids) e.getShapePageBounds(id)
    for (let i = 0; i < 5; i++) {
      e.nudgeShapes(ids, 1, 0)
      for (const id of ids) e.getShapePageBounds(id)
    }
    expect(known(e).size).toBe(50)
    e.deleteShapes(ids)
    expect(known(e).size).toBe(0)
    e.undo()
    for (const id of ids) e.getShapePageBounds(id)
    expect(known(e).size).toBe(50)
    e.store.load([])
    expect(known(e).size).toBe(0)
  })
})

describe('undo steps', () => {
  const copy = (d: RecordsDiff<AnyRecord>) => JSON.stringify(d)

  it('never change a diff that was delivered to a listener', () => {
    const e = createEditor()
    const seen: { diff: RecordsDiff<AnyRecord>; text: string }[] = []
    e.store.listen((c) => seen.push({ diff: c.diff, text: copy(c.diff) }))
    const ids = e.createShapes([{ type: 'geo', x: 0, y: 0 }, { type: 'geo', x: 200, y: 0 }])
    // Merged steps, a gesture with several writes, a write that comes back to where it was.
    for (let i = 0; i < 4; i++) e.nudgeShapes(ids, i % 2 ? -3 : 3, 0)
    e.history.begin('drag')
    for (const x of [5, 9, 0]) e.updateShape({ id: ids[0]!, x })
    e.deleteShapes([ids[1]!])
    e.history.end()
    e.history.begin('dropped')
    e.updateShape({ id: ids[0]!, x: 77 })
    e.updateShape({ id: ids[0]!, x: 78 })
    e.history.bail()
    while (e.canUndo) e.undo()
    while (e.canRedo) e.redo()
    expect(seen.length).toBeGreaterThan(10)
    for (const s of seen) expect(copy(s.diff)).toBe(s.text)
  })

  it('restore the document whatever a change listener does to the diff it was given', () => {
    const run = (vandal: boolean) => {
      const e = createEditor()
      const doc = () => JSON.stringify(e.store.all().slice().sort((a, b) => (a.id < b.id ? -1 : 1)))
      const ids = ['shape:a', 'shape:b', 'shape:c']
      const wreck = (diff: RecordsDiff<AnyRecord>) => {
        const junk = { ...e.getShape(ids[0]!)!, id: 'shape:junk' } as AnyRecord
        for (const part of [diff.added, diff.removed]) {
          const [first, second] = Object.keys(part)
          if (first) delete part[first]
          if (second) part[second] = junk
          part['shape:junk'] = junk
        }
        const [first, second, third] = Object.keys(diff.updated)
        if (first) delete diff.updated[first]
        if (second) diff.updated[second] = [junk, junk]
        if (third) diff.updated[third]![0] = diff.updated[third]![1] = junk
      }
      if (vandal) {
        e.on('change', (c) => wreck(c.diff))
        e.store.listen((c) => wreck(c.diff))
      }
      const states: string[] = []
      e.createShapes(ids.map((id, i) => ({ id, type: 'geo', x: i * 200, y: 0, props: { seed: 1 } })))
      states.push(doc())
      e.updateShapes(ids.map((id) => ({ id, y: 50 })))
      states.push(doc())
      // One step made of several transactions, then two that merge, then a gesture that is called off.
      e.history.begin('drag')
      for (const x of [5, 9]) e.updateShapes(ids.map((id) => ({ id, x })))
      e.history.end()
      states.push(doc())
      e.nudgeShapes(ids, 1, 0)
      e.nudgeShapes(ids, 1, 0)
      states.push(doc())
      e.history.begin('called off')
      e.updateShapes(ids.map((id) => ({ id, x: 700 })))
      e.history.bail()
      states.push(doc())
      e.deleteShapes(ids)
      states.push(doc())
      for (let i = 0; i < 5; i++) states.push((e.undo(), doc()))
      for (let i = 0; i < 5; i++) states.push((e.redo(), doc()))
      return states
    }
    const clean = run(false)
    // The run says something: undo walks back through the same documents and redo forward again.
    expect(clean.slice(6, 10)).toEqual([clean[4], clean[2], clean[1], clean[0]])
    expect(clean.slice(11)).toEqual([clean[0], clean[1], clean[2], clean[4], clean[5]])
    expect(run(true)).toEqual(clean)
  })

  it('leave no step behind when writes in one transaction cancel out', () => {
    const e = createEditor()
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    e.history.clear()
    e.batch(() => {
      e.updateShape({ id, x: 10 })
      e.updateShape({ id, x: 0 })
    })
    expect(e.canUndo).toBe(false)
    e.batch(() => {
      const made = e.createShape({ type: 'geo', x: 1, y: 1 })
      // What was written so far is visible inside the transaction.
      expect(e.getCurrentPageShapes().some((s) => s.id === made)).toBe(true)
      e.deleteShapes([made])
    })
    expect(e.canUndo).toBe(false)
    expect(e.getCurrentPageShapes()).toHaveLength(1)
  })

  it('bring back every document on the way, forward and back', () => {
    for (let seed = 1; seed <= 25; seed++) {
      let n = seed * 7919
      const rnd = (k: number) => (n = (n * 48271) % 2147483647) % k
      const e = createEditor()
      const doc = () => JSON.stringify(e.store.all().slice().sort((a, b) => (a.id < b.id ? -1 : 1)))
      const states = [doc()]
      for (let i = 0; i < 30; i++) {
        const ids = e.getCurrentPageShapes().map((s) => s.id)
        const some = ids.filter(() => rnd(3) === 0)
        const step = () => {
          const k = ids.length ? rnd(5) : 0
          if (k === 0) e.createShapes(Array.from({ length: 1 + rnd(3) }, () => ({ type: 'geo', x: rnd(500), y: rnd(500) })))
          else if (k === 1) e.deleteShapes(some)
          else if (k === 2) e.updateShapes(some.map((id) => ({ id, x: rnd(500) })))
          else if (k === 3) e.updateShapes(ids.map((id) => ({ id, rotation: rnd(6) })))
          else e.bringToFront(some)
        }
        const writes = 1 + rnd(3)
        if (rnd(2)) {
          e.history.begin('gesture')
          for (let k = 0; k < writes; k++) step()
          e.history.end()
        } else e.batch(() => { for (let k = 0; k < writes; k++) step() })
        const now = doc()
        if (now !== states.at(-1)) states.push(now)
      }
      for (let i = states.length - 2; i >= 0; i--) {
        e.undo()
        expect(doc()).toBe(states[i])
      }
      expect(e.canUndo).toBe(false)
      for (let i = 1; i < states.length; i++) {
        e.redo()
        expect(doc()).toBe(states[i])
      }
    }
  })
})
