import { describe, expect, it } from 'vitest'
import { fakeConvex, stateOf } from './fake-convex'

// `identify` binds a client id to the authenticated caller; a failing compaction never blocks a push.

type Ctx = { user?: string | null }
const as = (cx: ReturnType<typeof fakeConvex>, user: string | null | undefined, fn: 'push' | 'setPresence' | 'leave', args: Record<string, unknown>) =>
  cx.run(cx.fns[fn], { room: 'r', ...args }, { user } as Ctx)
const identify = (ctx: Ctx) => ctx.user as string

describe('convex identify', () => {
  it('refuses push, setPresence and leave under another caller\'s client id', async () => {
    const cx = fakeConvex({ identify })
    const payload = JSON.stringify(stateOf('a', 1, 10))
    await as(cx, 'alice', 'setPresence', { clientId: 'alice', presence: '{"x":1}' })
    await as(cx, 'bob', 'setPresence', { clientId: 'bob', presence: '{"x":2}' })

    await expect(as(cx, 'mallory', 'setPresence', { clientId: 'alice', presence: '{"x":99}' })).rejects.toThrow('does not belong')
    await expect(as(cx, 'mallory', 'leave', { clientId: 'alice' })).rejects.toThrow('does not belong')
    await expect(as(cx, 'mallory', 'push', { clientId: 'alice', kind: 'state', payload })).rejects.toThrow('does not belong')
    expect(cx.rows('cf_presence').map((r) => [r.clientId, r.presence]).sort()).toEqual([
      ['alice', '{"x":1}'],
      ['bob', '{"x":2}'],
    ])
    expect(cx.rows('cf_log')).toHaveLength(0)

    // The owner still can.
    await expect(as(cx, 'alice', 'push', { clientId: 'alice', kind: 'state', payload })).resolves.toBe(1)
    await as(cx, 'alice', 'setPresence', { clientId: 'alice', presence: '{"x":3}' })
    await as(cx, 'alice', 'leave', { clientId: 'alice' })
    expect(cx.rows('cf_presence').map((r) => r.clientId)).toEqual(['bob'])
    expect(cx.rows('cf_log')[0]!.clientId).toBe('alice')
  })

  it('refuses a caller identify gives no id (an unbound caller must not take a bound one\'s id)', async () => {
    const cx = fakeConvex({ identify })
    await expect(as(cx, null, 'setPresence', { clientId: 'alice', presence: '{}' })).rejects.toThrow('no client id')
    await expect(as(cx, '', 'leave', { clientId: 'alice' })).rejects.toThrow('no client id')
  })

  it('an identify that throws denies the call, and an async one works', async () => {
    const cx = fakeConvex({
      identify: async (ctx: Ctx) => {
        if (!ctx.user) throw new Error('sign in')
        return ctx.user
      },
    })
    await expect(as(cx, undefined, 'leave', { clientId: 'x' })).rejects.toThrow('sign in')
    await expect(as(cx, 'x', 'leave', { clientId: 'x' })).resolves.toBeUndefined()
  })

  it('without the option any client id is accepted, as before', async () => {
    const cx = fakeConvex()
    await as(cx, 'mallory', 'setPresence', { clientId: 'alice', presence: '{}' })
    expect(cx.rows('cf_presence')).toHaveLength(1)
  })
})

describe('convex compaction never blocks a push', () => {
  // A legacy chunked snapshot whose last chunk is gone: converting it writes the records of the first chunk, then throws.
  const brokenRoom = (cx: ReturnType<typeof fakeConvex>) => {
    const text = JSON.stringify(stateOf('o', 6, 300))
    const cut = Math.floor(text.length / 2)
    const parts = [text.slice(0, cut), text.slice(cut)]
    cx.seed('cf_snapshot_chunks', parts.map((data, seq) => ({ room: 'r', generation: 1, seq, bytes: data.length, data })))
    // The head promises three chunks; the third was lost.
    cx.seed('cf_snapshot_heads', [{ room: 'r', generation: 1, upToSeq: 0, chunks: 3, bytes: text.length }])
  }
  const payload = JSON.stringify(stateOf('n', 1, 10))

  it('inline: a compaction that throws does not fail the push, and a retry adds no duplicate rows', async () => {
    const cx = fakeConvex({ compactEvery: 2 })
    brokenRoom(cx)
    await expect(cx.push(payload)).resolves.toBe(1)
    await expect(cx.push(payload)).resolves.toBe(2) // seq 2 crosses the boundary: the step throws
    const written = cx.rows('cf_records').length
    expect(written).toBeGreaterThan(0) // the stopped conversion left rows behind (Convex commits what a caught mutation wrote)
    await expect(cx.push(payload)).resolves.toBe(3)
    await expect(cx.push(payload)).resolves.toBe(4) // the step runs again and throws again
    const rows = cx.rows('cf_records')
    expect(rows).toHaveLength(written)
    expect(new Set(rows.map((r) => `${r.recordId}#${r.part}`)).size).toBe(rows.length)
    expect(cx.rows('cf_log')).toHaveLength(4)
  })

  it('scheduled: with compactRef and internalMutation the push only schedules the step', async () => {
    const cx = fakeConvex({ compactEvery: 2, compactRef: 'ref:step', internalMutation: (d: unknown) => d })
    brokenRoom(cx)
    await cx.push(payload)
    await expect(cx.push(payload)).resolves.toBe(2)
    expect(cx.scheduled).toEqual([[0, 'ref:step', { room: 'r' }]])
    expect(cx.rows('cf_records')).toHaveLength(0) // nothing ran in the push's transaction
    // The step itself fails in its own transaction and leaves nothing behind.
    await expect(cx.call('compactStep', { room: 'r' })).rejects.toThrow('missing')
    expect(cx.rows('cf_records')).toHaveLength(0)
  })

  it('a scheduler that throws does not fail the push either', async () => {
    const cx = fakeConvex({ compactEvery: 1, compactRef: 'ref:step', internalMutation: (d: unknown) => d })
    const scheduler = {
      runAfter: async () => {
        throw new Error('scheduler down')
      },
    }
    await expect(cx.run(cx.fns.push, { room: 'r', clientId: 'c', kind: 'state', payload }, { scheduler })).resolves.toBe(1)
    expect(cx.rows('cf_log')).toHaveLength(1)
  })
})
