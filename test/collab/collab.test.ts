import { describe, expect, it } from 'vitest'
import { createEditor, memoryStorage } from '../../src/core/index'
import { CollabClient, compactOps } from '../../src/collab/CollabClient'
import { createMemoryTransportPair, WebSocketTransport } from '../../src/collab/transports'
import { startServer } from '../../src/collab/server'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
const shapes = (e: ReturnType<typeof createEditor>) =>
  e.getCurrentPageShapes().map((s) => `${s.id}:${Math.round(s.x)}:${s.props.color}`).sort()

describe('CollabClient', () => {
  it('a blank joiner adopts the room and edits flow both ways', async () => {
    const a = createEditor({ clientId: 'A' })
    a.setViewport(800, 600)
    const id = a.createShape({ type: 'geo', x: 10, y: 10 })
    const b = createEditor({ clientId: 'B' })
    b.setViewport(800, 600)
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r', user: { name: 'Ann' } }).start()
    const cb = new CollabClient(b, tb, { room: 'r', user: { name: 'Bob' } }).start()
    await tick()
    expect(b.getPages().map((p) => p.id)).toEqual(a.getPages().map((p) => p.id))
    expect(b.getShape(id)).toBeDefined()
    b.updateShape({ id, x: 300, props: { color: 'red' } })
    await tick()
    expect(a.getShape(id)!.x).toBe(300)
    expect(shapes(a)).toEqual(shapes(b))
    // Presence
    expect(ca.peers.get('B')?.presence.user.name).toBe('Bob')
    expect(cb.peers.get('A')?.presence.user.name).toBe('Ann')
    // Undo on A only undoes A's own change.
    a.updateShape({ id, y: 99 })
    await tick()
    a.undo()
    await tick()
    expect(b.getShape(id)!.y).toBe(10)
    expect(b.getShape(id)!.x).toBe(300)
    ca.stop()
    cb.stop()
  })

  it('offline edits survive a restart (cache) and merge when back online', async () => {
    const cache = memoryStorage()
    // Session 1: offline (no peer), draw something.
    const e1 = createEditor({ clientId: 'A1' })
    const [t1] = createMemoryTransportPair()
    const c1 = new CollabClient(e1, t1, { room: 'r', cache }).start()
    await tick()
    const id = e1.createShape({ type: 'geo', x: 42, y: 0 })
    await tick(700)
    c1.stop()
    // Session 2: new editor, same cache, now connected to a peer.
    const e2 = createEditor({ clientId: 'A2' })
    const peer = createEditor({ clientId: 'P' })
    const [ta, tb] = createMemoryTransportPair()
    const cp = new CollabClient(peer, tb, { room: 'r' }).start()
    const c2 = new CollabClient(e2, ta, { room: 'r', cache }).start()
    await tick(100)
    expect(e2.getShape(id)?.x).toBe(42)
    expect(peer.getShape(id)?.x).toBe(42)
    expect(peer.getPages().map((p) => p.id)).toEqual(e2.getPages().map((p) => p.id))
    c2.stop()
    cp.stop()
  })

  it('compacts consecutive patches', () => {
    const s = { c: 1, id: 'a' }
    const ops = compactOps([
      { t: 'patch', id: 'x', fields: { x: [1, s] } },
      { t: 'patch', id: 'x', fields: { x: [2, { c: 2, id: 'a' }], y: [5, s] } },
    ])
    expect(ops).toHaveLength(1)
    expect((ops[0] as unknown as { fields: Record<string, [number]> }).fields.x![0]).toBe(2)
  })

  it('syncs through the WebSocket server and late joiners get state', async () => {
    const server = startServer({ port: 18787, log: () => {} })
    await tick(100)
    const mk = (id: string) => {
      const e = createEditor({ clientId: id })
      e.setViewport(800, 600)
      const c = new CollabClient(e, new WebSocketTransport('ws://localhost:18787/room1', { WebSocket: globalThis.WebSocket }), { room: 'room1' }).start()
      return { e, c }
    }
    const one = mk('one')
    await tick(150)
    const id = one.e.createShape({ type: 'geo', x: 5, y: 5 })
    await tick(150)
    const two = mk('two')
    await tick(250)
    expect(two.e.getShape(id)).toBeDefined()
    two.e.deleteShapes([id])
    await tick(150)
    expect(one.e.getShape(id)).toBeUndefined()
    one.c.stop()
    two.c.stop()
    await server.close()
  })
})
