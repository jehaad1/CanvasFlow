import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { BroadcastChannelTransport, createMemoryTransportPair } from '../../src/collab/transports'
import type { Message, Transport } from '../../src/collab/protocol'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

/** A transport that records what its client sends. */
function recording(inner: Transport) {
  const sent: Message[] = []
  const send = inner.send.bind(inner)
  inner.send = (m) => {
    sent.push(m)
    send(m)
  }
  return { transport: inner, sent }
}

describe('CollabClient greeting', () => {
  it('says hello once on a transport that goes online while it connects', () => {
    const [a] = createMemoryTransportPair()
    const mem = recording(a)
    const c = new CollabClient(createEditor({ clientId: 'A' }), mem.transport, { room: 'r' }).start()
    expect(mem.sent.filter((m) => m.t === 'hello')).toHaveLength(1)
    c.stop()
    const bc = recording(new BroadcastChannelTransport('review-greeting'))
    const d = new CollabClient(createEditor({ clientId: 'B' }), bc.transport, { room: 'r' }).start()
    expect(bc.sent.filter((m) => m.t === 'hello')).toHaveLength(1)
    d.stop()
  })

  it('still greets on a transport that was online before the client started, and again after a restart', () => {
    const [a, b] = createMemoryTransportPair()
    b.connect()
    a.connect()
    const mem = recording(a)
    const c = new CollabClient(createEditor({ clientId: 'A' }), mem.transport, { room: 'r' })
    c.start()
    expect(mem.sent.filter((m) => m.t === 'hello')).toHaveLength(1)
    c.stop()
    c.start()
    expect(mem.sent.filter((m) => m.t === 'hello')).toHaveLength(2)
    c.stop()
  })

  it('a newcomer is answered once by a peer, not once per greeting', async () => {
    const [ta, tb] = createMemoryTransportPair()
    const a = createEditor({ clientId: 'A' })
    a.createShape({ type: 'geo', x: 1, y: 1 })
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const heard: Message[] = []
    tb.onMessage((m) => heard.push(m))
    const cb = new CollabClient(createEditor({ clientId: 'B' }), tb, { room: 'r' }).start()
    await tick()
    expect(heard.filter((m) => m.t === 'state' && m.to === 'B')).toHaveLength(1)
    expect(heard.filter((m) => m.t === 'presence' && m.to === 'B')).toHaveLength(1)
    ca.stop()
    cb.stop()
  })
})

describe('CollabClient restarts', () => {
  it('start and stop in a loop leave no listeners behind: one edit is one message, one presence tick one message', async () => {
    const [ta] = createMemoryTransportPair()
    const rec = recording(ta)
    const e = createEditor({ clientId: 'A' })
    const c = new CollabClient(e, rec.transport, { room: 'r', presenceInterval: 5 })
    for (let i = 0; i < 25; i++) {
      c.start()
      c.stop()
    }
    c.start()
    await tick(20)
    rec.sent.length = 0
    e.createShape({ type: 'geo', x: 5, y: 5 })
    await tick(60)
    expect(rec.sent.filter((m) => m.t === 'ops')).toHaveLength(1)
    c.stop()
    rec.sent.length = 0
    e.createShape({ type: 'geo', x: 50, y: 5 })
    await tick(60)
    expect(rec.sent).toEqual([])
  })
})
