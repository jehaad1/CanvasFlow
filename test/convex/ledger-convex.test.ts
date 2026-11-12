import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SyncDocState } from '../../src/core'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'
import type { Message } from '../../src/collab/protocol'
import { fakeConvex, stateOf } from './fake-convex'

afterEach(() => vi.useRealTimers())

describe('ledger: compaction ignores ops whose ids collide with Object.prototype', () => {
  it('folds the rest of the log when an entry names toString, constructor or __proto__ without a valid stamp', async () => {
    const cx = fakeConvex({ compactEvery: 1_000_000 })
    await cx.push(JSON.stringify(stateOf('a', 3, 50)))
    // None of these ops is valid (no usable stamp), so the replica never holds a record under these ids.
    const junk = [
      { t: 'del', id: 'toString' },
      { t: 'del', id: 'constructor', stamp: { c: -1, id: 'x' } },
      { t: 'patch', id: '__proto__', fields: {} },
      { t: 'patch', id: 'hasOwnProperty', fields: { x: [1, 'nope'] } },
      { t: 'put', id: 'valueOf', create: { c: 'z', id: 'x' }, fields: {} },
    ]
    await cx.push(JSON.stringify(junk), 'ops')
    await cx.push(JSON.stringify(stateOf('b', 2, 50)))
    // A wedged step would throw on every call and leave the log growing for good.
    await expect(cx.drain()).resolves.toBeGreaterThan(0)
    expect(cx.rows('cf_log')).toHaveLength(0)
    const { state } = await cx.loadAll()
    expect(Object.keys((state as SyncDocState).records).sort()).toEqual(['shape:a0', 'shape:a1', 'shape:a2', 'shape:b0', 'shape:b1'])
  })
})

describe('ledger: ConvexTransport keeps retrying a failed load', () => {
  it('does not report online (nor stop retrying) while the socket is up but the board has not loaded', async () => {
    vi.useFakeTimers()
    const cx = fakeConvex()
    await cx.push(JSON.stringify(stateOf('a', 2, 50)))
    let failing = true
    let loads = 0
    const base = cx.client()
    const client: ConvexClientLike = {
      ...base,
      query: (fn, args) => {
        if (fn === cx.fns.load) {
          loads++
          if (failing) return Promise.reject(new Error('boom'))
        }
        return base.query(fn, args)
      },
      connectionState: () => ({ isWebSocketConnected: true }),
    }
    const t = new ConvexTransport(client, cx.fns as never, 'r', { onError: () => {} })
    const got: Message[] = []
    t.onMessage((m) => got.push(m))
    t.connect()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(t.status).not.toBe('online')
    expect(loads).toBeGreaterThan(2)
    failing = false
    await vi.advanceTimersByTimeAsync(40_000)
    expect(t.status).toBe('online')
    expect(got.some((m) => m.t === 'state')).toBe(true)
    t.disconnect()
  })
})
