/**
 * CollabClient.repair finds what hangs off a deleted or moved record from its own index of children, kept current from the
 * editor's change events, instead of `editor.getSortedChildren` (which rebuilds the editor's whole child index whenever the
 * store has changed: for every remote batch).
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
  return { t, sent }
}

interface Side {
  editor: Editor
  client: CollabClient
  link: ReturnType<typeof hand>
}

function room(build: (e: Editor) => void) {
  vi.useFakeTimers()
  const a = createEditor({ clientId: 'A' })
  build(a)
  const sides: Side[] = [a, createEditor({ clientId: 'B' })].map((editor) => {
    const link = hand()
    return { editor, link, client: new CollabClient(editor, link.t, { room: 'r' }).start() }
  })
  const [A, B] = sides as [Side, Side]
  B.link.t.deliver({ t: 'state', from: 'server', to: 'B', state: A.client.doc.getState(), v: 2, server: true })
  for (const s of sides) s.link.sent.length = 0
  const settle = () => {
    for (let round = 0; round < 20; round++) {
      vi.advanceTimersByTime(20)
      const out = sides.map((s) => s.link.sent.splice(0).filter((m) => m.t === 'ops' || m.t === 'state'))
      if (!out[0]!.length && !out[1]!.length) return
      for (const m of out[0]!) B.link.t.deliver(m)
      for (const m of out[1]!) A.link.t.deliver(m)
    }
    throw new Error('the repairs never settled')
  }
  return { A, B, settle }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('repair without the editor child index', () => {
  it('a remote batch with a deletion does not call getSortedChildren', () => {
    let frame = ''
    let inside = ''
    const { A, B, settle } = room((e) => {
      frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
      inside = e.createShape({ type: 'geo', parentId: frame, x: 10, y: 10 })
    })
    const spy = vi.spyOn(A.editor, 'getSortedChildren')
    B.editor.deleteShapes([frame])
    settle()
    // The frame went with its child on B; on A the batch that deleted it was repaired without the editor's index.
    expect(A.editor.getShape(frame)).toBeUndefined()
    expect(A.editor.getShape(inside)).toBeUndefined()
    expect(spy).not.toHaveBeenCalled()
  })

  it('a shape that left its frame is found under its new parent when that parent is deleted', () => {
    let frame = ''
    let other = ''
    let child = ''
    let doomed = ''
    const { A, B, settle } = room((e) => {
      frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
      other = e.createShape({ type: 'frame', x: 400, y: 0, props: { w: 300, h: 300 } })
      child = e.createShape({ type: 'geo', x: 20, y: 20 })
      doomed = e.createShape({ type: 'geo', x: 500, y: 500 })
    })
    // A peer's deletion arrives first, which is when A builds its index of children...
    B.editor.deleteShapes([doomed])
    settle()
    expect(A.editor.getShape(doomed)).toBeUndefined()
    // ...then A moves a shape into a frame (a local change the index has to follow), while B deletes that frame concurrently.
    A.editor.store.update(child, (s) => ({ ...s, parentId: frame }))
    expect(A.editor.getShape(child)!.parentId).toBe(frame)
    B.editor.deleteShapes([frame])
    vi.advanceTimersByTime(20)
    // A hears of the deletion before anything else from B: its own index is what finds the child it just moved into the frame.
    for (const m of B.link.sent.splice(0)) A.link.t.deliver(m)
    expect(A.editor.getShape(child)!.parentId).toBe(A.editor.getShape(child)!.pageId)
    settle()
    for (const side of [A, B]) {
      const s = side.editor.getShape(child)!
      expect(s.parentId).toBe(s.pageId)
      expect(side.editor.getShape(frame)).toBeUndefined()
      expect(side.editor.getShape(other)).toBeTruthy()
    }
  })

  it('a remote move out of a frame is followed too', () => {
    let frame = ''
    let child = ''
    const { A, B, settle } = room((e) => {
      frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
      child = e.createShape({ type: 'geo', parentId: frame, x: 10, y: 10 })
      e.createShape({ type: 'geo', x: 600, y: 600 })
    })
    const page = A.editor.getShape(child)!.pageId
    // B takes the child out of the frame (arrives at A as a remote change), then A deletes the frame: the child must not be touched.
    B.editor.store.update(child, (s) => ({ ...s, parentId: page }))
    settle()
    expect(A.editor.getShape(child)!.parentId).toBe(page)
    A.editor.deleteShapes([frame])
    settle()
    expect(A.editor.getShape(child)).toBeTruthy()
    expect(B.editor.getShape(child)!.parentId).toBe(page)
  })
})
