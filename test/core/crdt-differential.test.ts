/**
 * The replica was rewritten to merge faster. It must decide exactly what 3.0.1 decided, for well-formed and hostile traffic alike, so
 * both run side by side here on the same random messages. The two intended differences are set apart in their own tests: what a stamp
 * carries besides `c` and `id` is dropped, and a record nothing was accepted for is not kept.
 */
import { describe, expect, it } from 'vitest'
import type { AnyRecord } from '../../src/core'
import { SyncDoc, type SyncDocState, type SyncOp } from '../../src/core'
import { flattenRecord, unflattenRecord } from '../../src/core/sync/crdt'
import * as old from './crdt-3.0.1'

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const IDS = ['a', 'b', 'c', 'd', 'constructor', 'toString', '__proto__', '']
const KEYS = ['typeName', 'x', 'y', 'props', 'meta', 'props.w', 'props.h', 'props.', 'props.constructor', 'props.__proto__', 'meta.name', 'meta.a.b', 'propsish', 'id', '__proto__', 'toString', 'plugin.x']
const deep = (n: number): unknown => (n ? [deep(n - 1)] : 1)

function traffic(seed: number) {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const value = (): unknown => pick<unknown>([1, 2, 1.5, 'x', 'y', '', true, false, null, undefined, { __cfNull: true }, { __cfNull: { v: { __cfNull: true } } }, { a: 1 }, [1, 2], {}, '{}', deep(70)])
  const stamp = (): unknown => (r() < 0.06 ? pick<unknown>([null, undefined, 1, 'a', [], { c: -1, id: 'p' }, { c: 1.5, id: 'p' }, { c: 1 }, { c: 2 ** 48, id: 'p' }, { c: NaN, id: '' }, { c: -1, id: '' }]) : { c: Math.floor(r() * 12), id: pick(['p', 'q', 'r']) })
  const fields = () => {
    if (r() < 0.03) return pick<unknown>([null, 'x', 3, undefined])
    const shared = stamp()
    const out: Record<string, unknown> = {}
    const n = Math.floor(r() * 9)
    for (let i = 0; i < n; i++) {
      const f = r() < 0.05 ? pick<unknown>([null, 'x', {}, [], [1]]) : [value(), r() < 0.7 ? shared : stamp()]
      Object.defineProperty(out, pick(KEYS), { value: f, enumerable: true, configurable: true, writable: true })
    }
    return out
  }
  const op = (): unknown => {
    const id = r() < 0.03 ? pick<unknown>([1, null, undefined]) : pick(IDS)
    const t = r()
    if (t < 0.03) return pick<unknown>([null, 'x', 4, {}, { t: 'nope', id }])
    return t < 0.45 ? { t: 'put', id, create: stamp(), fields: fields() } : t < 0.8 ? { t: 'patch', id, fields: fields() } : { t: 'del', id, stamp: stamp() }
  }
  const state = (): unknown => {
    const records: Record<string, unknown> = {}
    for (let i = Math.floor(r() * 5); i >= 0; i--) {
      const values: Record<string, unknown> = {}
      const stamps: Record<string, unknown> = {}
      for (let k = Math.floor(r() * 6); k > 0; k--) {
        const key = pick(KEYS)
        Object.defineProperty(values, key, { value: value(), enumerable: true, configurable: true, writable: true })
        if (r() < 0.9) Object.defineProperty(stamps, key, { value: stamp(), enumerable: true, configurable: true, writable: true })
      }
      const rec = r() < 0.05 ? pick<unknown>([null, 1, { values }, { stamps }]) : { values, stamps, ...(r() < 0.7 ? { create: stamp() } : {}), ...(r() < 0.3 ? { deleted: stamp() } : {}), deletedSeen: Math.floor(r() * 9) }
      Object.defineProperty(records, pick(IDS), { value: rec, enumerable: true, configurable: true, writable: true })
    }
    return { records, clock: pick<unknown>([0, 5, 20, -1, NaN, 'x', undefined]) }
  }
  return { r, op, state, pick }
}

const byId = (x: { id: string }, y: { id: string }) => (x.id < y.id ? -1 : 1)

/**
 * A whole replica, less the records that hold nothing (3.0.1 remembered those), in id order (a record first heard of through nothing
 * acceptable took its place in 3.0.1's list then, and takes it now with its first real field). The order of fields is kept.
 */
function dump(state: { records: Record<string, unknown>; clock: number }) {
  const records = Object.fromEntries(Object.entries(state.records).sort(([x], [y]) => (x < y ? -1 : 1)).filter(([, x]) => {
    const rec = x as { values: object; create?: unknown; deleted?: unknown }
    return rec.create || rec.deleted || Object.keys(rec.values).length
  }))
  return { ...state, records }
}

describe('SyncDoc beside the one 3.0.1 shipped', () => {
  it('merges random ops and states to the same records, stamps, clock and answers', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const { r, op, state } = traffic(seed)
      const a = new SyncDoc('me')
      const b = new old.SyncDoc('me')
      let t = 0
      a.now = b.now = () => t
      for (let i = 0; i < 14; i++) {
        t++
        if (r() < 0.7) {
          const ops = Array.from({ length: 1 + Math.floor(r() * 5) }, op) as SyncOp[]
          expect(a.applyRemote(structuredClone(ops)), `seed ${seed}`).toEqual(b.applyRemote(structuredClone(ops)))
        } else {
          const s = state() as SyncDocState
          const trustSeen = r() < 0.3
          expect(a.mergeState(structuredClone(s), { trustSeen }), `seed ${seed}`).toEqual(b.mergeState(structuredClone(s), { trustSeen }))
        }
        expect(a.clock).toBe(b.clock)
        expect(dump(a.getState({ seen: true })), `seed ${seed}`).toEqual(dump(b.getState({ seen: true })))
        expect(a.getRecords().sort(byId)).toEqual(b.getRecords().sort(byId))
        for (const id of IDS) expect([a.isAlive(id), a.isDeleted(id), a.getRecord(id)]).toEqual([b.isAlive(id), b.isDeleted(id), b.getRecord(id)])
      }
    }
  })

  it('turns random local edits into the very same ops', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { r, op, pick } = traffic(seed + 5000)
      const a = new SyncDoc('me')
      const b = new old.SyncDoc('me')
      const rec = (id: string) => ({ id, typeName: 'shape', x: Math.floor(r() * 4), props: { w: pick([1, 2, null, undefined, { a: 1 }]), ...(r() < 0.5 ? { h: deep(pick([1, 70])) } : {}) }, meta: r() < 0.5 ? { name: 'n' } : {} }) as unknown as AnyRecord
      for (let i = 0; i < 12; i++) {
        const id = pick(['a', 'b', 'c', 'd'])
        const roll = r()
        const diff = roll < 0.4 ? { added: { [id]: rec(id) }, updated: {}, removed: {} } : roll < 0.8 ? { added: {}, updated: { [id]: [rec(id), rec(id)] as [AnyRecord, AnyRecord] }, removed: {} } : { added: {}, updated: {}, removed: { [id]: rec(id) } }
        expect(JSON.stringify(a.fromLocalDiff(diff)), `seed ${seed}`).toBe(JSON.stringify(b.fromLocalDiff(diff)))
        const ops = [op()] as SyncOp[]
        expect(a.applyRemote(structuredClone(ops))).toEqual(b.applyRemote(structuredClone(ops)))
        expect(JSON.stringify(dump(a.getState()))).toBe(JSON.stringify(dump(b.getState())))
      }
    }
  })

  it('flattens and rebuilds records the same, past the size of its key tables too', () => {
    for (let i = 0; i < 5000; i += 7) {
      const r = { id: 'a', typeName: 'shape', x: i, [`k${i}`]: null, props: { w: 1, [`p${i}`]: { a: i }, '': 3 }, meta: { [`m${i}`]: null, 'a.b': 1 } } as unknown as AnyRecord
      const flat = flattenRecord(r)
      expect(flat).toEqual(old.flattenRecord(r))
      expect(unflattenRecord('a', flat)).toEqual(old.unflattenRecord('a', flat))
      expect(unflattenRecord('a', flat)).toEqual(r)
    }
  })
})

describe('SyncDoc: what 3.0.1 let a peer store', () => {
  it('keeps only the clock and the id of a stamp', () => {
    const junk = { c: 1, id: 'p', note: 'x'.repeat(1000), nest: deep(200) }
    const doc = new SyncDoc('me')
    doc.applyRemote([{ t: 'put', id: 'a', create: junk, fields: { x: [1, junk] } }, { t: 'patch', id: 'a', fields: { y: [1, { ...junk, c: 2 }] } }, { t: 'del', id: 'b', stamp: { ...junk, c: 3 } }] as SyncOp[])
    doc.mergeState({ records: { c: { values: { x: 1 }, stamps: { x: { ...junk, c: 4 } }, create: { ...junk, c: 4 }, deleted: { ...junk, c: 5 } } }, clock: 0 } as SyncDocState)
    const at = (c: number) => ({ c, id: 'p' })
    expect(doc.getState().records).toEqual({
      a: { values: { x: 1, y: 1 }, stamps: { x: at(1), y: at(2) }, create: at(1), deleted: undefined },
      b: { values: {}, stamps: {}, create: undefined, deleted: at(3) },
      c: { values: { x: 1 }, stamps: { x: at(4) }, create: at(4), deleted: at(5) },
    })
  })

  it('does not remember a record that nothing was accepted for', () => {
    const doc = new SyncDoc('me')
    const records = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`r${i}`, { values: {}, stamps: {} }]))
    expect(doc.mergeState({ records, clock: 0 })).toEqual({ put: [], remove: [] })
    expect(doc.applyRemote([{ t: 'patch', id: 'p', fields: {} }, { t: 'patch', id: 'q', fields: { x: [1, { c: -1, id: 'p' }] } }] as SyncOp[])).toEqual({ put: [], remove: [] })
    expect(doc.getState()).toEqual({ records: {}, clock: 0 })
  })
})
