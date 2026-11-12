import { describe, expect, it, vi } from 'vitest'
import { SyncDoc, type AnyRecord, type CanvasFlowContent, type Stamp, type SyncDocState, type SyncOp } from '../../src/core'
import { History, type HistoryState } from '../../src/core/store/History'
import { TestEditor } from './helpers'

const LIMIT = 2 ** 48

function prng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rec = (id: string, x: number): AnyRecord => ({ id, typeName: 'shape', x, y: 0, props: { w: 1 }, meta: {} }) as unknown as AnyRecord

describe('sync clocks stay inside the safe range', () => {
  const HUGE = [LIMIT, LIMIT + 1, 2 ** 53, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2, 1e300, Infinity, NaN, -1, 1.5]

  it('rejects a remote stamp at or above 2^48 on every entry path', () => {
    for (const c of HUGE) {
      const bad: Stamp = { c, id: 'evil' }
      const doc = new SyncDoc('me')
      const putOp: SyncOp = { t: 'put', id: 'shape:a', create: bad, fields: { x: [1, { c: 1, id: 'evil' }] } }
      expect(doc.applyRemote([putOp]).put).toHaveLength(0)
      const patch: SyncOp = { t: 'patch', id: 'shape:a', fields: { x: [1, bad] } }
      doc.applyRemote([patch])
      doc.applyRemote([{ t: 'del', id: 'shape:a', stamp: bad }])
      const state: SyncDocState = {
        clock: c,
        records: { 'shape:b': { values: { x: 1 }, stamps: { x: bad }, create: bad, deleted: bad } },
      }
      doc.mergeState(state)
      expect(doc.clock).toBeLessThan(LIMIT)
      expect(doc.getRecords()).toHaveLength(0)
      // Local edits still work and stamp inside the range.
      const ops = doc.fromLocalDiff({ added: { 'shape:l': rec('shape:l', 5) }, updated: {}, removed: {} })
      expect(ops).toHaveLength(1)
      expect(doc.getRecords().map((r) => r.id)).toEqual(['shape:l'])
      expect(doc.clock).toBeLessThan(LIMIT)
    }
  })

  it('a peer at the highest valid clock cannot push the local clock past the limit', () => {
    const doc = new SyncDoc('me')
    const top: Stamp = { c: LIMIT - 1, id: 'peer' }
    doc.applyRemote([{ t: 'put', id: 'shape:a', create: top, fields: { x: [1, top] } }])
    expect(doc.clock).toBe(LIMIT - 1)
    for (let i = 0; i < 5; i++) {
      const ops = doc.fromLocalDiff({ added: {}, updated: { 'shape:a': [rec('shape:a', i), rec('shape:a', i + 1)] }, removed: {} })
      for (const op of ops) {
        const stamps = op.t === 'del' ? [op.stamp] : Object.values(op.fields).map((f) => f[1])
        for (const s of stamps) {
          expect(Number.isSafeInteger(s.c)).toBe(true)
          expect(s.c).toBeLessThan(LIMIT)
        }
      }
      expect(doc.clock).toBeLessThan(LIMIT)
    }
  })

  it('a corrupted local clock repairs itself instead of producing invalid stamps', () => {
    for (const bad of [NaN, Infinity, -5, LIMIT * 4, 2.5]) {
      const doc = new SyncDoc('me')
      doc.clock = bad
      const ops = doc.fromLocalDiff({ added: { 'shape:l': rec('shape:l', 1) }, updated: {}, removed: {} })
      expect(ops).toHaveLength(1)
      expect(doc.getRecords()).toHaveLength(1)
      expect(Number.isSafeInteger(doc.clock) && doc.clock >= 0 && doc.clock < LIMIT).toBe(true)
    }
  })

  it('randomized: hostile stamps interleaved with local edits never freeze or reject local edits', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = prng(seed)
      const doc = new SyncDoc('me')
      const peer = new SyncDoc('peer')
      const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
      const hostile = (): Stamp => ({ c: rnd() < 0.5 ? pick(HUGE) : Math.floor(rnd() * LIMIT), id: pick(['peer', 'evil', 'zzz']) })
      for (let step = 0; step < 40; step++) {
        const r = rnd()
        if (r < 0.35) {
          const s = hostile()
          doc.applyRemote([{ t: 'patch', id: `shape:${step % 4}`, fields: { x: [step, s] } }])
        } else if (r < 0.5) {
          const s = hostile()
          doc.mergeState({ clock: s.c, records: { [`shape:${step % 4}`]: { values: { x: 1 }, stamps: { x: s }, create: hostile(), deleted: rnd() < 0.3 ? hostile() : undefined } } })
        } else if (r < 0.6) {
          doc.applyRemote(peer.fromLocalDiff({ added: { [`shape:p${step}`]: rec(`shape:p${step}`, step) }, updated: {}, removed: {} }))
        } else {
          const id = `shape:own${step}`
          const ops = doc.fromLocalDiff({ added: { [id]: rec(id, step) }, updated: {}, removed: {} })
          expect(ops).toHaveLength(1)
          // The edit landed locally and every stamp it carries is one a peer would accept.
          expect(doc.isAlive(id)).toBe(true)
          const fresh = new SyncDoc('other')
          expect(fresh.applyRemote(ops).put.map((p) => p.id)).toEqual([id])
        }
        expect(Number.isSafeInteger(doc.clock)).toBe(true)
        expect(doc.clock).toBeLessThan(LIMIT)
      }
      const state = doc.getState()
      expect(state.clock).toBeLessThan(LIMIT)
      for (const r of Object.values(state.records)) {
        for (const s of [r.create, r.deleted, ...Object.values(r.stamps)]) if (s) expect(s.c).toBeLessThan(LIMIT)
      }
    }
  })
})

describe('History keeps its stacks when apply throws', () => {
  function make(failOn: { n: number }) {
    const state: HistoryState = { selectedIds: [], pageId: 'p' }
    let calls = 0
    const h = new History<AnyRecord & { typeName: 'shape' }>(
      () => {
        if (++calls === failOn.n) throw new Error('apply failed')
      },
      () => state,
    )
    const rec1 = { id: 'shape:1', typeName: 'shape' } as AnyRecord & { typeName: 'shape' }
    h.record({ added: { 'shape:1': rec1 }, updated: {}, removed: {} })
    return h
  }

  it('undo that throws leaves the entry on the undo stack, and a retry works', () => {
    const h = make({ n: 1 })
    expect(h.undos).toHaveLength(1)
    expect(() => h.undo()).toThrow('apply failed')
    expect(h.undos).toHaveLength(1)
    expect(h.redos).toHaveLength(0)
    expect(h.canUndo).toBe(true)
    expect(h.undo()).toBeDefined()
    expect(h.undos).toHaveLength(0)
    expect(h.redos).toHaveLength(1)
    // Recording is not stuck in "ignore" mode after the throw.
    expect(h.isRecording).toBe(true)
  })

  it('redo that throws leaves the entry on the redo stack', () => {
    const h = make({ n: 2 })
    h.undo()
    expect(() => h.redo()).toThrow('apply failed')
    expect(h.redos).toHaveLength(1)
    expect(h.undos).toHaveLength(0)
    expect(h.redo()).toBeDefined()
    expect(h.undos).toHaveLength(1)
  })

  it('does not notify listeners of a change that did not happen', () => {
    const h = make({ n: 1 })
    const spy = vi.fn()
    h.onChange(spy)
    expect(() => h.undo()).toThrow()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('putContent with malformed shape props', () => {
  const base = (over: Record<string, unknown>) => ({ id: 'shape:x', typeName: 'shape', type: 'geo', pageId: 'p', parentId: 'p', index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: {}, meta: {}, ...over })
  const paste = (t: TestEditor, shapes: unknown[]) => t.editor.putContent({ kind: 'canvasflow/content', version: 1, shapes: shapes as never, bindings: [], assets: [] } as CanvasFlowContent, { select: false })

  it('fills a geo with no props from the default props', () => {
    const t = new TestEditor()
    const [id] = paste(t, [base({ props: {} })])
    const s = t.editor.getShape(id!)!
    const defaults = t.editor.getShapeUtil('geo').getDefaultProps() as Record<string, unknown>
    expect((s.props as Record<string, unknown>).geo).toBe(defaults.geo)
    expect(() => t.editor.getShapeUtil(s).getGeometry(s)).not.toThrow()
  })

  it('treats non-object props (string, number, array, null) as empty', () => {
    const t = new TestEditor()
    for (const props of ['oops', 5, [1, 2], null, undefined]) {
      const ids = paste(t, [base({ props })])
      expect(ids).toHaveLength(1)
      const s = t.editor.getShape(ids[0]!)!
      expect(typeof (s.props as { geo?: unknown }).geo).toBe('string')
      expect(() => t.editor.getShapeUtil(s).getGeometry(s)).not.toThrow()
    }
  })

  it('replaces values of the wrong kind with the default and keeps good ones', () => {
    const t = new TestEditor()
    const [id] = paste(t, [base({ props: { geo: 5, w: 'wide', h: Number.NaN, text: 12, fill: 'solid' } })])
    const p = t.editor.getShape(id!)!.props as Record<string, unknown>
    const defaults = t.editor.getShapeUtil('geo').getDefaultProps() as Record<string, unknown>
    expect(p.geo).toBe(defaults.geo)
    expect(p.w).toBe(defaults.w)
    expect(p.h).toBe(defaults.h)
    expect(p.text).toBe(defaults.text)
    expect(p.fill).toBe('solid')
  })

  it('does the same for text, draw and note shapes, and leaves unknown types alone', () => {
    const t = new TestEditor()
    const ids = paste(t, [base({ id: 'shape:a', type: 'text', props: 7 }), base({ id: 'shape:b', type: 'draw', props: {} }), base({ id: 'shape:c', type: 'note', props: [] }), base({ id: 'shape:d', type: 'from-a-plugin-we-lack', props: { custom: 1 } })])
    expect(ids).toHaveLength(4)
    for (const id of ids.slice(0, 3)) {
      const s = t.editor.getShape(id)!
      expect(() => t.editor.getShapeUtil(s).getGeometry(s)).not.toThrow()
    }
    expect((t.editor.getShape(ids[3]!)!.props as Record<string, unknown>).custom).toBe(1)
  })

  it('keeps unrelated extra props (forward compatibility)', () => {
    const t = new TestEditor()
    const [id] = paste(t, [base({ props: { geo: 'ellipse', w: 10, h: 10, futureProp: { a: 1 } } })])
    const p = t.editor.getShape(id!)!.props as Record<string, unknown>
    expect(p.futureProp).toEqual({ a: 1 })
    expect(p.geo).toBe('ellipse')
  })
})
