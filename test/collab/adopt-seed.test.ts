/**
 * A blank client that joins a room adopts the room's document. What it seeded itself (its blank page, and the `document` record
 * every editor starts with) carries its own stamps and was never shared: kept in its replica next to the room's, those outrank the
 * room's on a tie of the clock (client ids decide), and no peer ever hears of them, because an adopter answers no one with its state.
 * A peer that then deletes or edits the `document` record changes it on some replicas and not on others, and they never converge.
 * (Found by the hostile-peers fuzzer, seed 1789: the relay's double hello used to mask it by making the incumbent ask again.)
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEditor, type Editor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import type { Message, Transport, TransportStatus } from '../../src/collab/protocol'

function hand() {
  const sent: Message[] = []
  const fns = new Set<(m: Message) => void>()
  const t: Transport & { deliver(m: Message): void } = {
    status: 'online' as TransportStatus,
    send: (m) => void sent.push(JSON.parse(JSON.stringify(m)) as Message),
    onMessage: (fn) => (fns.add(fn), () => fns.delete(fn)),
    onStatus: () => () => {},
    connect() {},
    disconnect() {},
    deliver: (m) => fns.forEach((fn) => fn(JSON.parse(JSON.stringify(m)) as Message)),
  }
  return { t, sent, read: 0 }
}

interface Side {
  editor: Editor
  client: CollabClient
  link: ReturnType<typeof hand>
}

function join(editors: Editor[]): Side[] {
  return editors.map((editor) => {
    const link = hand()
    return { editor, link, client: new CollabClient(editor, link.t, { room: 'r' }).start() }
  })
}

/** Deliver everything each side has said to the other, until nobody has anything new to say. */
function pump(sides: Side[]) {
  for (let round = 0; round < 20; round++) {
    vi.advanceTimersByTime(20)
    let moved = false
    for (const from of sides) {
      while (from.link.read < from.link.sent.length) {
        const m = from.link.sent[from.link.read++]!
        moved = true
        for (const to of sides) if (to !== from) to.link.t.deliver(m)
      }
    }
    if (!moved) return
  }
  throw new Error('the clients never went quiet')
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a joiner that adopts the room keeps nothing of its own seed', () => {
  it('takes the room document, not its own blank one', () => {
    vi.useFakeTimers()
    const a = createEditor({ clientId: 'A' })
    a.updateDocument({ name: 'Plan' })
    a.createShape({ type: 'geo', x: 1, y: 2 })
    // 'B' > 'A': a seed stamp of B outranks one of A when both are at clock 0.
    const sides = join([a, createEditor({ clientId: 'B' })])
    pump(sides)
    expect(sides[1]!.editor.getDocument().name).toBe('Plan')
  })

  it('agrees with the room when a peer deletes the document record', () => {
    vi.useFakeTimers()
    const a = createEditor({ clientId: 'A' })
    a.createShape({ type: 'geo', x: 1, y: 2 })
    const sides = join([a, createEditor({ clientId: 'B' })])
    const [A, B] = sides as [Side, Side]
    pump(sides)
    // A peer deletes the document record with a stamp that ties the one A seeded it with.
    const kill: Message = {
      t: 'ops',
      from: 'evil',
      ops: [{ t: 'del', id: 'document', stamp: { c: 0, id: 'A' } }],
    }
    A.link.t.deliver(kill)
    B.link.t.deliver(kill)
    pump(sides)
    expect(!!B.editor.store.get('document')).toBe(!!A.editor.store.get('document'))
    expect(JSON.stringify(B.client.doc.getState().records.document)).toBe(JSON.stringify(A.client.doc.getState().records.document))
  })

  it('keeps an edit that reached it before the room state did', () => {
    vi.useFakeTimers()
    const a = createEditor({ clientId: 'A' })
    const id = a.createShape({ type: 'geo', x: 1, y: 2 })
    const sides = join([a, createEditor({ clientId: 'B' })])
    const [A, B] = sides as [Side, Side]
    A.editor.updateShape({ id, x: 77 })
    vi.advanceTimersByTime(20)
    // The edit overtakes the state on the way to B.
    const said = A.link.sent
    const ops = said.filter((m) => m.t === 'ops')
    const rest = said.filter((m) => m.t !== 'ops')
    expect(ops.length).toBeGreaterThan(0)
    for (const m of ops) B.link.t.deliver(m)
    for (const m of rest) B.link.t.deliver(m)
    A.link.read = said.length
    pump(sides)
    expect(B.editor.getShape(id)?.x).toBe(77)
    expect(B.editor.getShape(id)?.y).toBe(2)
    expect(B.editor.getPages().map((p) => p.id)).toEqual(A.editor.getPages().map((p) => p.id))
  })
})
