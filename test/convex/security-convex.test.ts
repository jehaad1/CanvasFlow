/**
 * What one writer can do to a room on Convex: text that no byte budget counted (record ids, client ids, rows with no data) could push
 * every later read past Convex's limits, and a stamp with an extra field could make the document one the schema refuses.
 */
import { describe, expect, it, vi } from 'vitest'
import { SyncDoc, type SyncDocState, type SyncOp } from '../../src/core'
import { MIB, fakeConvex, stateOf } from './fake-convex'

const REAL = { readBytes: 16 * MIB, readDocs: 16_384, writeDocs: 8192, writeBytes: 16 * MIB }
const del = (id: string, c = 1): SyncOp => ({ t: 'del', id, stamp: { c, id: 'x' } })

describe('convex: every byte a reader pays for is counted', () => {
  it('records that are all id and no data load in pages that fit', async () => {
    const cx = fakeConvex({ compactEvery: 1 }, undefined, REAL)
    for (let i = 0; i < 30; i++) await cx.push(JSON.stringify([del(`${i}-`.padEnd(800_000, 'i'))]), 'ops')
    await cx.drain()
    expect(cx.rows('cf_records')).toHaveLength(30)
    const { state } = await cx.loadAll('r')
    expect(Object.keys(state.records)).toHaveLength(30)
  })

  it('tens of thousands of empty records load in pages that fit', async () => {
    const cx = fakeConvex({ compactEvery: 1 }, undefined, REAL)
    for (let k = 0; k < 4; k++) await cx.push(JSON.stringify(Array.from({ length: 5000 }, (_, i) => del(`t${k}-${i}`))), 'ops')
    await cx.drain()
    expect(cx.rows('cf_records')).toHaveLength(20_000)
    const { state } = await cx.loadAll('r')
    expect(Object.keys(state.records)).toHaveLength(20_000)
  }, 30_000)

  it('a client id is stored whatever its length, and a log full of huge ones is still read and folded', async () => {
    const cx = fakeConvex({ compactEvery: 1000 }, undefined, REAL)
    for (let i = 0; i < 30; i++) await cx.call('push', { room: 'r', clientId: `${i}-`.padEnd(800_000, 'x'), kind: 'ops', payload: JSON.stringify([del(`d${i}`)]) })
    const seen: number[] = []
    for (let after = 0; ; after = seen[seen.length - 1]!) {
      const { entries } = await cx.call('pull', { room: 'r', after })
      if (!entries.length) break
      seen.push(...entries.map((e: { seq: number }) => e.seq))
    }
    expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
    for (let i = 0; i < 50 && !(await cx.call('compact', { room: 'r' })).done; i++);
    expect(cx.rows('cf_log')).toHaveLength(0)
    expect(cx.rows('cf_records')).toHaveLength(30)
  })

  it('presence rows with huge ids stop neither the presence of a room nor a newcomer', async () => {
    const cx = fakeConvex({}, undefined, REAL)
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000_000)
      for (let i = 0; i < 30; i++) await cx.call('setPresence', { room: 'r', clientId: `${i}-`.padEnd(800_000, 'x'), presence: '{}' })
      expect((await cx.call('presence', { room: 'r' })).length).toBeGreaterThan(0)
      // Much later the rows are stale: each newcomer sweeps some, until none is left.
      now.mockReturnValue(9_000_000)
      for (let i = 0; i < 30; i++) await cx.call('setPresence', { room: 'r', clientId: `new${i}`, presence: '{}' })
      expect(cx.rows('cf_presence').map((r) => r.clientId)).toEqual(Array.from({ length: 30 }, (_, i) => `new${i}`))
      expect(await cx.call('presence', { room: 'r' })).toHaveLength(30)
    } finally {
      now.mockRestore()
    }
  })
})

describe('convex: what is stored', () => {
  const extra = { c: 3, id: 'x', note: 1 }

  it('a stamp with an extra field is stored as the two fields the schema has', async () => {
    const cx = fakeConvex({ compactEvery: 1 })
    await cx.push(JSON.stringify([{ t: 'put', id: 'a', create: extra, fields: { x: [1, extra] } }, { t: 'del', id: 'b', stamp: extra }]), 'ops')
    await cx.drain()
    const rows = cx.rows('cf_records')
    expect(rows.map((r) => [r.recordId, r.create, r.deleted])).toEqual([['a', { c: 3, id: 'x' }, undefined], ['b', undefined, { c: 3, id: 'x' }]])
    expect(rows[0]!.data).toBe('{"values":{"x":1},"stamps":{"x":{"c":3,"id":"x"}}}')
  })

  it('a page is the same JSON the records would be written as, for whole, split and deleted records', async () => {
    const cx = fakeConvex({ compactEvery: 1, snapshotChunkBytes: 1500 })
    const doc = new SyncDoc('x')
    const add = (s: SyncDocState) => (doc.mergeState(s), cx.push(JSON.stringify(s)))
    await add(stateOf('small', 3, 100))
    await add(stateOf('big', 2, 5000))
    const ops: SyncOp[] = [{ t: 'patch', id: 'sm"al\\l', fields: { 'props.t': ['"}é\u2028', { c: 9, id: 'x' }], 7: [null, { c: 9, id: 'x' }] } }, del('small0', 99), del('gone', 99)]
    doc.applyRemote(ops)
    await cx.push(JSON.stringify(ops), 'ops')
    await cx.drain()
    expect(new Set(cx.rows('cf_records').map((r) => r.part)).size).toBeGreaterThan(1)
    const text = (await cx.call('load', { room: 'r' })).state as string
    const state = JSON.parse(text) as SyncDocState
    expect(JSON.stringify(state)).toBe(text)
    expect(state.records).toEqual(JSON.parse(JSON.stringify(doc.getState().records)))
  })

  it('a push the records already hold writes no record', async () => {
    const cx = fakeConvex({ compactEvery: 1 })
    const payload = JSON.stringify(stateOf('s', 5, 100))
    await cx.push(payload)
    await cx.drain()
    const before = JSON.stringify(cx.rows('cf_records'))
    const inserted = cx.stats.insertedBytes
    await cx.push(payload)
    await cx.drain()
    expect(JSON.stringify(cx.rows('cf_records'))).toBe(before)
    // The log entry itself, and nothing else.
    expect(cx.stats.insertedBytes - inserted).toBeLessThan(payload.length * 1.5)
  })
})
