import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { createPresenceLayer } from '../../src/collab/presenceUI'
import type { Message, Presence } from '../../src/collab/protocol'
import { createMemoryTransportPair, RelayTransport } from '../../src/collab/transports'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

/** A memory pair whose messages are recorded on the way out. */
function recordedPair() {
  const [a, b] = createMemoryTransportPair()
  const sent: Message['t'][] = []
  const send = a.send.bind(a)
  a.send = (m) => {
    sent.push(m.t)
    send(m)
  }
  return { a, b, sent }
}

describe('RelayTransport', () => {
  it('sends edits both ways, cursors over the live relay only, and states over the store', async () => {
    const store = recordedPair()
    const live = recordedPair()
    const relay = new RelayTransport(store.a, live.a)
    relay.connect()
    store.b.connect()
    live.b.connect()
    const presence = { user: { id: 'A', name: 'Ann', color: '#000' }, cursor: { x: 1, y: 2 }, pageId: 'page:1', selectedIds: [], viewport: { x: 0, y: 0, w: 1, h: 1 }, laser: [], tool: 'select', editingId: null, time: 1 } satisfies Presence
    relay.send({ t: 'ops', from: 'A', ops: [] })
    relay.send({ t: 'presence', from: 'A', presence })
    relay.send({ t: 'state', from: 'A', state: { records: {}, clock: 0 } as never })
    relay.send({ t: 'hello', from: 'A', room: 'r', presence })
    // The store hears the first presence (a keep-alive), then only every storePresenceInterval.
    expect(store.sent).toEqual(['ops', 'presence', 'state', 'hello'])
    expect(live.sent).toEqual(['ops', 'presence', 'presence'])
    relay.send({ t: 'presence', from: 'A', presence })
    expect(store.sent.filter((t) => t === 'presence')).toHaveLength(1)

    // Without the relay, every cursor update falls back to the store.
    live.a.disconnect()
    relay.send({ t: 'presence', from: 'A', presence })
    relay.send({ t: 'presence', from: 'A', presence })
    expect(store.sent.filter((t) => t === 'presence')).toHaveLength(3)

    // Messages from both routes reach the client.
    const got: string[] = []
    relay.onMessage((m) => got.push(m.t))
    live.a.connect()
    store.b.send({ t: 'bye', from: 'B' })
    live.b.send({ t: 'presence', from: 'B', presence })
    await tick(5)
    expect(got.sort()).toEqual(['bye', 'presence'])
    relay.disconnect()
  })

  it('a client keeps the newest presence when an older one arrives late', async () => {
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const cb = new CollabClient(b, tb, { room: 'r', user: { name: 'Bob' } }).start()
    await tick()
    const base = ca.peers.get('B')?.presence
    expect(base).toBeDefined()
    const deliver = (time: number, x: number) =>
      (ta as unknown as { deliver(m: Message): void }).deliver({ t: 'presence', from: 'B', presence: { ...base!, cursor: { x, y: 0 }, time } })
    deliver(base!.time + 100, 50)
    deliver(base!.time + 10, 5)
    expect(ca.peers.get('B')!.presence.cursor).toEqual({ x: 50, y: 0 })
    ca.stop()
    cb.stop()
  })
})

describe('createPresenceLayer', () => {
  it('asks for a redraw when a peer changes, and eases the cursor toward its new position', async () => {
    const a = createEditor({ clientId: 'A' })
    a.setViewport(800, 600)
    const b = createEditor({ clientId: 'B' })
    b.setViewport(800, 600)
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const cb = new CollabClient(b, tb, { room: 'r', user: { name: 'Bob' } }).start()
    await tick()
    let redraws = 0
    const layer = createPresenceLayer(ca, { smoothing: 1000 })
    const off = layer.subscribe(() => redraws++)
    const ctx = { editor: a, camera: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, toScreen: (p: { x: number; y: number }) => a.pageToScreen(p) }
    const at = (svg: string) => /translate\(([-\d.]+) ([-\d.]+)\)/.exec(svg)?.slice(1).map(Number)

    const send = (x: number, y: number) =>
      (ta as unknown as { deliver(m: Message): void }).deliver({ t: 'presence', from: 'B', presence: { ...ca.peers.get('B')!.presence, cursor: { x, y }, pageId: a.currentPageId, time: Date.now() } })
    send(100, 100)
    expect(redraws).toBeGreaterThan(0)
    expect(at(layer(ctx))).toEqual([100, 100])

    send(200, 100)
    const before = redraws
    const mid = at(layer(ctx))!
    // Slow easing: the cursor has not arrived yet, and the layer asks to be drawn again.
    expect(mid[0]).toBeGreaterThanOrEqual(100)
    expect(mid[0]).toBeLessThan(200)
    expect(redraws).toBeGreaterThan(before)

    // A peer that jumps across the board is not dragged across it.
    send(5000, 100)
    expect(at(layer(ctx))).toEqual([5000, 100])
    off()
    ca.stop()
    cb.stop()
  })
})
