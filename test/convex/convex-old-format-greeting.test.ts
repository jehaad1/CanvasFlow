import { describe, expect, it } from 'vitest'
import type { SyncDocState } from '../../src/core'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'
import { fakeConvex, merged, stateOf, type FakeConvex } from './fake-convex'

// A client that greets the room with its whole replica sends only the records that differ from what it loaded. When the room
// is still in an older format the board lives in `cf_snapshot_chunks` (or `cf_snapshots`), nothing is copied to the log, and a
// fresh reader must find all of it there: through `load`, which points at `loadChunk` once the snapshot is too big to inline.

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

function seedChunked(cx: FakeConvex, state: SyncDocState, upToSeq: number, chars: number) {
  const text = JSON.stringify(state)
  const parts: string[] = []
  for (let i = 0; i < text.length; i += chars) parts.push(text.slice(i, i + chars))
  cx.seed('cf_snapshot_chunks', parts.map((data, seq) => ({ room: 'r', generation: 1, seq, bytes: Buffer.byteLength(data), data })))
  cx.seed('cf_snapshot_heads', [{ room: 'r', generation: 1, upToSeq, chunks: parts.length, bytes: Buffer.byteLength(text) }])
}

describe('a room still in an older format, greeted with a replica it already holds', () => {
  const old = merged(stateOf('o', 12, 300))

  it('the fake serves a chunked board bigger than loadInlineBytes through loadChunk', async () => {
    const cx = fakeConvex({ loadInlineBytes: 300 })
    seedChunked(cx, old, 3, 900)
    expect((await cx.load()).state).toBeNull()
    expect((await cx.loadAll()).state).toEqual(old)
  })

  for (const [name, options] of [
    ['chunked, too big to inline', { loadInlineBytes: 300 }],
    ['chunked, small enough to inline', { loadInlineBytes: 4_000_000 }],
  ] as const) {
    it(`${name}: nothing is pushed, and a fresh reader still sees the whole board, before and after compaction`, async () => {
      const cx = fakeConvex(options)
      seedChunked(cx, old, 3, 900)
      const inner = cx.client()
      const pushes: unknown[] = []
      const client: ConvexClientLike = { ...inner, mutation: (fn, args) => (fn === cx.fns.push && pushes.push(args), inner.mutation(fn, args)) }
      const t = new ConvexTransport(client, cx.fns, 'r', { presenceInterval: 5 })
      const loaded: SyncDocState[] = []
      t.onMessage((m) => m.t === 'state' && loaded.push(m.state))
      const online = new Promise<void>((r) => t.onStatus((s) => s === 'online' && r()))
      t.connect()
      await online
      expect(loaded).toHaveLength(1)
      expect(loaded[0]).toEqual(old)
      // The client reconnects and greets the room with what it loaded.
      t.send({ t: 'state', from: 'A', state: JSON.parse(JSON.stringify(loaded[0])), v: 2 })
      await tick(60)
      expect(pushes).toEqual([])
      expect((await cx.loadAll()).state).toEqual(old)
      await cx.drain()
      expect((await cx.loadAll()).state).toEqual(old)
      t.disconnect()
    })
  }
})
