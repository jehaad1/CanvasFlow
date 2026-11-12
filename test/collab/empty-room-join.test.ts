/**
 * Two blank clients that open an empty room at the same moment. The server answers each hello with the room's state, which is
 * empty, so neither has anything to adopt. Each used to push its own blank page as the room's base, and both ended with two pages
 * and different current pages: what one drew did not show on the other's screen. A client in an empty room now stays blank, like
 * a client in a room without a server: its page goes out with its first edit, and a peer's document that arrives before then is
 * adopted instead.
 */
import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { WebSocketTransport } from '../../src/collab/transports'
import { startServer } from '../../src/collab/server'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await tick(20)
}

describe('two blank clients opening an empty room together', () => {
  it('end with one page, the same current page, and see each other’s shapes', async () => {
    const server = startServer({ port: 0, log: () => {} })
    const port = await server.listening
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const ca = new CollabClient(a, new WebSocketTransport(`ws://localhost:${port}/room`), { room: 'room' }).start()
    const cb = new CollabClient(b, new WebSocketTransport(`ws://localhost:${port}/room`), { room: 'room' }).start()
    try {
      await until(() => ca.status === 'online' && cb.status === 'online' && ca.peers.size === 1 && cb.peers.size === 1)
      await tick(200)
      const id = a.createShape({ type: 'geo', x: 10, y: 10, props: { w: 50, h: 50 } })
      await until(() => b.getCurrentPageShapes().some((s) => s.id === id))
      expect(b.getCurrentPageShapes().map((s) => s.id)).toContain(id)
      expect(a.getPages()).toHaveLength(1)
      expect(b.getPages()).toHaveLength(1)
      expect(b.getCurrentPage()!.id).toBe(a.getCurrentPage()!.id)
      // And it goes the other way.
      const back = b.createShape({ type: 'geo', x: 100, y: 10, props: { w: 50, h: 50 } })
      await until(() => a.getCurrentPageShapes().some((s) => s.id === back))
      expect(a.getCurrentPageShapes().map((s) => s.id)).toContain(back)
    } finally {
      ca.stop()
      cb.stop()
      await server.close()
    }
  })

  it('a blank joiner does not bring back a first page the room deleted, and takes a renamed one', async () => {
    const server = startServer({ port: 0, log: () => {} })
    const port = await server.listening
    const a = createEditor({ clientId: 'A' })
    const ca = new CollabClient(a, new WebSocketTransport(`ws://localhost:${port}/gone`), { room: 'gone' }).start()
    const c = createEditor({ clientId: 'C' })
    const cc = new CollabClient(c, new WebSocketTransport(`ws://localhost:${port}/kept`), { room: 'kept' }).start()
    try {
      await until(() => ca.status === 'online' && cc.status === 'online')
      await tick(200)
      // Room "gone": the first page is deleted, another one holds the work.
      const first = a.getPages()[0]!.id
      const other = a.createPage('Other')
      a.setCurrentPage(other)
      const shape = a.createShape({ type: 'geo', x: 1, y: 1 })
      a.deletePage(first)
      // Room "kept": the first page is renamed.
      c.renamePage(c.getPages()[0]!.id, 'Plan')
      await tick(400)
      const b = createEditor({ clientId: 'B' })
      const d = createEditor({ clientId: 'D' })
      const cb = new CollabClient(b, new WebSocketTransport(`ws://localhost:${port}/gone`), { room: 'gone' }).start()
      const cd = new CollabClient(d, new WebSocketTransport(`ws://localhost:${port}/kept`), { room: 'kept' }).start()
      await until(() => !!b.getShape(shape) && d.getPages()[0]?.name === 'Plan')
      expect(b.getPages().map((p) => p.id)).toEqual([other])
      expect(b.getCurrentPage()!.id).toBe(other)
      expect(b.getCurrentPageShapes().map((s) => s.id)).toEqual([shape])
      expect(d.getPages().map((p) => p.name)).toEqual(['Plan'])
      // The joiner's edits land on the room's page, for everyone.
      const fromB = b.createShape({ type: 'geo', x: 50, y: 1 })
      await until(() => !!a.getShape(fromB))
      expect(a.getShape(fromB)!.pageId).toBe(other)
      expect(a.getPages().map((p) => p.id)).toEqual([other])
      cb.stop()
      cd.stop()
    } finally {
      ca.stop()
      cc.stop()
      await server.close()
    }
  })

  it('a client alone in an empty room still shares its page with its first edit', async () => {
    const server = startServer({ port: 0, log: () => {} })
    const port = await server.listening
    const a = createEditor({ clientId: 'A' })
    const ca = new CollabClient(a, new WebSocketTransport(`ws://localhost:${port}/solo`), { room: 'solo' }).start()
    try {
      await until(() => ca.status === 'online')
      await tick(200)
      const id = a.createShape({ type: 'geo', x: 10, y: 10 })
      await tick(300)
      // A late joiner gets the room from the server and shows the same page and shape.
      const b = createEditor({ clientId: 'B' })
      const cb = new CollabClient(b, new WebSocketTransport(`ws://localhost:${port}/solo`), { room: 'solo' }).start()
      await until(() => b.getCurrentPageShapes().some((s) => s.id === id))
      expect(b.getPages()).toHaveLength(1)
      expect(b.getCurrentPage()!.id).toBe(a.getCurrentPage()!.id)
      cb.stop()
    } finally {
      ca.stop()
      await server.close()
    }
  })
})
