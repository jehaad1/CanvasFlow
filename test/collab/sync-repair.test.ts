/**
 * Concurrent edits that leave a record hanging off one a peer deleted or moved at the same moment are repaired, the same way on
 * every replica, and the repair reaches the room like any edit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEditor, type BindingRecord, type Editor, type ShapeRecord } from '../../src/core/index'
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

/** Two clients on one document. `held` messages are only delivered by `settle`, so edits made before it are concurrent. */
function room(build: (e: Editor) => void = () => {}, opts: { readonlyB?: boolean } = {}) {
  vi.useFakeTimers()
  const a = createEditor({ clientId: 'A' })
  build(a)
  const sides: Side[] = [a, createEditor({ clientId: 'B', readonly: opts.readonlyB })].map((editor) => {
    const link = hand()
    return { editor, link, client: new CollabClient(editor, link.t, { room: 'r' }).start() }
  })
  const [A, B] = sides as [Side, Side]
  B.link.t.deliver({ t: 'state', from: 'server', to: 'B', state: A.client.doc.getState(), v: 2, server: true })
  for (const s of sides) s.link.sent.length = 0
  /** Deliver what each side sent to the other until neither has anything left to say. */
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

const records = (e: Editor) => e.store.all().sort((x, y) => (x.id < y.id ? -1 : 1))

afterEach(() => {
  vi.useRealTimers()
})

describe('repairs after concurrent edits', () => {
  it('moves a shape drawn into a frame a peer deleted onto the page, where it was', () => {
    let frame = ''
    const { A, B, settle } = room((e) => {
      frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
    })
    A.editor.deleteShapes([frame])
    const s = B.editor.createShape({ type: 'geo', parentId: frame, x: 40, y: 50 })
    expect(B.editor.getShape(s)!.parentId).toBe(frame)
    settle()
    for (const side of [A, B]) {
      const shape = side.editor.getShape(s)!
      expect(shape.parentId).toBe(shape.pageId)
      expect([shape.x, shape.y]).toEqual([40, 50])
      expect(side.editor.getCurrentPageShapes().map((x) => x.id)).toContain(s)
    }
    expect(records(A.editor)).toEqual(records(B.editor))
  })

  it('removes a shape drawn on a page a peer deleted, with what is inside it', () => {
    let page = ''
    const { A, B, settle } = room((e) => {
      page = e.createPage('Two')
    })
    A.editor.deletePage(page)
    B.editor.setCurrentPage(page)
    const frame = B.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
    const child = B.editor.createShape({ type: 'geo', parentId: frame, x: 10, y: 10 })
    settle()
    for (const side of [A, B]) {
      expect(side.editor.getShape(frame)).toBeUndefined()
      expect(side.editor.getShape(child)).toBeUndefined()
      expect(side.editor.getPages().map((p) => p.id)).not.toContain(page)
      expect(side.editor.store.get(side.editor.currentPageId)?.typeName).toBe('page')
    }
    expect(records(A.editor)).toEqual(records(B.editor))
  })

  it('removes a binding made to a shape a peer deleted', () => {
    let box = ''
    let arrow = ''
    const { A, B, settle } = room((e) => {
      box = e.createShape({ type: 'geo', x: 200, y: 0 })
      arrow = e.createShape({ type: 'arrow', x: 0, y: 0 })
    })
    A.editor.deleteShapes([box])
    B.editor.bindArrow(arrow, 'end', box, { x: 0.5, y: 0.5 }, false)
    expect(B.editor.getBindingsToShape(box)).toHaveLength(1)
    settle()
    for (const side of [A, B]) {
      expect(side.editor.store.ofType<BindingRecord>('binding').size).toBe(0)
      expect(side.editor.getShape(arrow)).toBeDefined()
    }
    expect(records(A.editor)).toEqual(records(B.editor))
  })

  it('cuts a loop of frames moved into each other at the smallest id', () => {
    let f1 = ''
    let f2 = ''
    const { A, B, settle } = room((e) => {
      f1 = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 100, h: 100 } })
      f2 = e.createShape({ type: 'frame', x: 200, y: 0, props: { w: 100, h: 100 } })
    })
    A.editor.reparentShapes([f1], f2)
    B.editor.reparentShapes([f2], f1)
    settle()
    const [low, high] = f1 < f2 ? [f1, f2] : [f2, f1]
    for (const side of [A, B]) {
      const l = side.editor.getShape(low)!
      expect(l.parentId).toBe(l.pageId)
      expect(side.editor.getShape(high)!.parentId).toBe(low)
      expect(side.editor.getCurrentPageShapes()).toHaveLength(2)
    }
    expect(records(A.editor)).toEqual(records(B.editor))
  })

  it('takes a shape along when its frame moved to another page at the same moment', () => {
    let frame = ''
    let other = ''
    const { A, B, settle } = room((e) => {
      frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
      other = e.createPage('Two', { switchTo: false })
    })
    A.editor.reparentShapes([frame], other)
    const s = B.editor.createShape({ type: 'geo', parentId: frame, x: 10, y: 10 })
    settle()
    for (const side of [A, B]) {
      expect(side.editor.getShape(s)!.pageId).toBe(other)
      expect(side.editor.getDescendants(frame).map((x) => x.id)).toEqual([s])
    }
    expect(records(A.editor)).toEqual(records(B.editor))
  })

  it('brings back the page deleted last when two peers deleted every page between them', () => {
    let second = ''
    const { A, B, settle } = room((e) => {
      second = e.createPage('Two', { switchTo: false })
    })
    const first = A.editor.getPages()[0]!.id
    A.editor.deletePage(first)
    B.editor.deletePage(second)
    settle()
    for (const side of [A, B]) {
      expect(side.editor.getPages()).toHaveLength(1)
      expect(side.editor.store.get(side.editor.currentPageId)?.typeName).toBe('page')
    }
    expect(records(A.editor)).toEqual(records(B.editor))
    // Drawing works again, and reaches the peer.
    const s = A.editor.createShape({ type: 'geo', x: 1, y: 1 })
    settle()
    expect(B.editor.getShape(s)).toBeDefined()
  })

  it('leaves a shape alone while its parent has not arrived yet', () => {
    const { B } = room()
    const page = B.editor.currentPageId
    B.link.t.deliver({
      t: 'ops',
      from: 'C',
      ops: [{ t: 'put', id: 'shape:early', create: { c: 50, id: 'C' }, fields: { typeName: ['shape', { c: 50, id: 'C' }], type: ['geo', { c: 50, id: 'C' }], pageId: [page, { c: 50, id: 'C' }], parentId: ['shape:later', { c: 50, id: 'C' }], index: ['a1', { c: 50, id: 'C' }], x: [0, { c: 50, id: 'C' }], y: [0, { c: 50, id: 'C' }] } }],
    })
    vi.advanceTimersByTime(20)
    expect(B.editor.getShape('shape:early')?.parentId).toBe('shape:later')
    expect(B.link.sent.filter((m) => m.t === 'ops')).toHaveLength(0)
  })

  it('a read-only client repairs nothing (it never writes to the room)', () => {
    let frame = ''
    const { A, B, settle } = room(
      (e) => {
        frame = e.createShape({ type: 'frame', x: 0, y: 0, props: { w: 300, h: 300 } })
      },
      { readonlyB: true },
    )
    A.editor.deleteShapes([frame])
    settle()
    const page = B.editor.currentPageId
    const c = { c: 900, id: 'C' }
    B.link.t.deliver({
      t: 'ops',
      from: 'C',
      ops: [{ t: 'put', id: 'shape:late', create: c, fields: { typeName: ['shape', c], type: ['geo', c], pageId: [page, c], parentId: [frame, c], index: ['a1', c], x: [0, c], y: [0, c] } }],
    })
    vi.advanceTimersByTime(20)
    expect(B.link.sent.filter((m) => m.t === 'ops')).toHaveLength(0)
    expect(B.editor.getShape('shape:late')?.parentId).toBe(frame)
  })
})
