/**
 * A client stopped and started again on the same editor: what the editor did while it was stopped must reach the room.
 */
import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { createMemoryTransportPair } from '../../src/collab/transports'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe('CollabClient restart', () => {
  it('sends edits, moves and deletes made while it was stopped', async () => {
    const [ta, tb] = createMemoryTransportPair()
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const moved = a.createShape({ type: 'geo', x: 10, y: 10 })
    const gone = a.createShape({ type: 'geo', x: 50, y: 50 })
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const cb = new CollabClient(b, tb, { room: 'r' }).start()
    await tick()
    expect(b.getShape(moved)?.x).toBe(10)
    ca.stop()
    a.updateShape({ id: moved, x: 99 })
    a.deleteShapes([gone])
    const added = a.createShape({ type: 'geo', x: 5, y: 5 })
    ca.start()
    await tick()
    expect(b.getShape(added)?.x).toBe(5)
    expect(b.getShape(moved)?.x).toBe(99)
    expect(b.getShape(gone)).toBeUndefined()
    ca.stop()
    cb.stop()
  })
})
