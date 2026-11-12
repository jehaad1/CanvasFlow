/**
 * Minimized cases for every violation `fuzz-sync.test.ts` has found. Each one fails on the code as it was.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncDoc, createEditor, type ShapeRecord, type SyncDocState } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import type { Message, Transport, TransportStatus } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'

/** A transport the test drives by hand: what the client sends is kept, what it should hear is delivered. */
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

const pageIds = (e: ReturnType<typeof createEditor>) => e.getPages().map((p) => p.id)

/** A room's document as a peer that made a shape on its page has it: the shape went out as an op, the page only in the state. */
function peerWithShape() {
  const a = createEditor({ clientId: 'A' })
  const doc = new SyncDoc('A')
  doc.seed(a.store.all())
  const id = a.createShape({ type: 'geo', x: 1, y: 2 })
  const ops = doc.fromLocalDiff({ added: { [id]: a.store.get(id)! }, updated: {}, removed: {} })
  return { a, id, ops, state: doc.getState() }
}

describe('a blank client that joins a room', () => {
  it('takes the room\'s pages even when a peer\'s edit reached it before the room\'s state did', () => {
    const { a, id, ops, state } = peerWithShape()
    const b = createEditor({ clientId: 'B' })
    const link = hand()
    new CollabClient(b, link.t, { room: 'r' }).start()
    // The live relay is faster than the store: the shape arrives first, on a page B has not heard of.
    link.t.deliver({ t: 'ops', from: 'A', ops })
    link.t.deliver({ t: 'state', from: 'server:r', to: 'B', state, v: 2, server: true })
    expect(pageIds(b)).toEqual(pageIds(a))
    expect(b.getShape(id)?.pageId).toBe(a.getShape(id)!.pageId)
  })

  it('keeps the pages a peer\'s edits brought when the state of another peer arrives', () => {
    const { a, ops, state } = peerWithShape()
    const other = new SyncDoc('C')
    other.seed(createEditor({ clientId: 'C' }).store.all())
    const b = createEditor({ clientId: 'B' })
    const link = hand()
    new CollabClient(b, link.t, { room: 'r' }).start()
    link.t.deliver({ t: 'state', from: 'A', state, v: 2 })
    link.t.deliver({ t: 'ops', from: 'A', ops })
    // A later state that does not know A's page must not be taken to say that page is stale.
    link.t.deliver({ t: 'state', from: 'C', state: other.getState(), v: 2 })
    for (const p of pageIds(a)) expect(pageIds(b)).toContain(p)
  })

  it('does not hand its blank page to a peer that says hello (the page goes away the moment the room\'s arrive)', () => {
    const b = createEditor({ clientId: 'B' })
    const link = hand()
    new CollabClient(b, link.t, { room: 'r' }).start()
    link.t.deliver({ t: 'hello', from: 'X', room: 'r', v: 2 })
    expect(link.sent.filter((m) => m.t === 'state')).toEqual([])
  })

  it('shares the document with its first edit, so shapes are never on a page no peer has', () => {
    const b = createEditor({ clientId: 'B' })
    const link = hand()
    new CollabClient(b, link.t, { room: 'r' }).start()
    const [page] = pageIds(b)
    const id = b.createShape({ type: 'geo' })
    const states = link.sent.filter((m): m is Extract<Message, { t: 'state' }> => m.t === 'state')
    expect(states).toHaveLength(1)
    expect(Object.keys(states[0]!.state.records)).toEqual(expect.arrayContaining([page!, id]))
  })

  it('does not send the blank page again with the second edit', () => {
    const b = createEditor({ clientId: 'B' })
    const link = hand()
    new CollabClient(b, link.t, { room: 'r' }).start()
    b.createShape({ type: 'geo' })
    b.createShape({ type: 'geo' })
    expect(link.sent.filter((m) => m.t === 'state')).toHaveLength(1)
  })
})

describe('records that peers send', () => {
  it('are dropped when they have no id or no kind, and the other kinds are made readable', () => {
    const e = createEditor()
    const clean = e.cleanRemoteRecords([
      { id: 'hasOwnProperty' } as never,
      { id: '', typeName: 'page', name: 'x', index: 'a1' } as never,
      { id: 'page:p', typeName: 'page', name: 5, index: null, background: 3, meta: 7 } as never,
      { id: 'binding:b', typeName: 'binding', type: 'arrow', fromId: 5, toId: 'shape:a', props: {}, meta: {} } as never,
      { id: 'document', typeName: 'document', name: {}, gridSize: -3, meta: null } as never,
      { id: 'asset:a', typeName: 'asset', props: 'x' } as never,
      { id: 'x:newer', typeName: 'something-newer', whatever: 1 } as never,
    ])
    expect(clean.map((r) => r.id)).toEqual(['page:p', 'document', 'asset:a', 'x:newer'])
    expect(clean[0]).toMatchObject({ name: 'Page', index: 'a0', background: '', meta: {} })
    expect(clean[1]).toMatchObject({ name: 'Untitled', gridSize: 20, meta: {} })
    expect(clean[2]).toMatchObject({ props: {}, meta: {} })
    // A kind from a newer version is kept as it is.
    expect(clean[3]).toEqual({ id: 'x:newer', typeName: 'something-newer', whatever: 1 })
  })

  it('leaves a record that is already sound as it is (same object, so caches keep hitting)', () => {
    const e = createEditor()
    const page = e.getPages()[0]!
    expect(e.cleanRemoteRecords([page])[0]).toBe(page)
  })

  it('never put a record without a kind into the store, however they arrive', () => {
    const e = createEditor()
    const link = hand()
    new CollabClient(e, link.t, { room: 'r' }).start()
    const stamp = { c: 5, id: 'evil' }
    link.t.deliver({ t: 'ops', from: 'evil', ops: [{ t: 'put', id: 'hasOwnProperty', create: stamp, fields: {} }] })
    expect(e.store.all().filter((r) => !r.typeName)).toEqual([])
  })
})

describe('ids that are names on Object.prototype', () => {
  it('can be page ids: selection and camera are looked up as own entries', () => {
    const e = createEditor()
    e.store.put([{ id: 'constructor', typeName: 'page', name: 'p', index: 'a9', background: '', meta: {} } as never])
    expect(() => e.setCurrentPage('constructor')).not.toThrow()
    expect(e.currentPageId).toBe('constructor')
    expect(typeof e.camera.z).toBe('number')
    expect(() => e.setCurrentPage(e.getPages()[0]!.id)).not.toThrow()
  })

  it('are reported as added, then updated, then removed, like any other id', () => {
    for (const id of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      const e = createEditor()
      const page = e.getPages()[0]!.id
      const seen: string[] = []
      e.store.listen((c) => seen.push(`${Object.keys(c.diff.added)}|${Object.keys(c.diff.updated)}|${Object.keys(c.diff.removed)}`))
      const shape = { id, typeName: 'shape', type: 'geo', pageId: page, parentId: page, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 1, h: 1, geo: 'rectangle', text: '' }, meta: {} } as unknown as ShapeRecord
      e.store.put([shape])
      e.store.put([{ ...shape, x: 5 }])
      e.store.remove([id])
      expect(seen, id).toEqual([`${id}||`, `|${id}|`, `||${id}`])
    }
  })
})

// ---- the relay server ----

const dirs: string[] = []
const servers: { close(): Promise<void> }[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

/** A raw client: connects to a room, collects what the server sends. */
async function raw(port: number, room: string) {
  const got: Message[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${room}`)
  ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Message)
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('could not connect'))
  })
  return { ws, got, send: (m: unknown) => ws.send(JSON.stringify(m)) }
}

const stamp = { c: 1, id: 'p' }
const oneRecord = (id: string): SyncDocState => ({ records: { [id]: { values: { typeName: 'page', name: id }, stamps: { typeName: stamp, name: stamp }, create: stamp } }, clock: 1 })

describe('the relay server', () => {
  it('keeps rooms whose names differ only in case apart, also on a case-insensitive file system', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-reg-'))
    dirs.push(dir)
    const port = await freePort()
    let server = startServer({ port, dataDir: dir, log: () => {} })
    servers.push(server)
    const lower = await raw(port, 'room')
    lower.send({ t: 'state', from: 'p', state: oneRecord('page:lower'), v: 2 })
    await sleep(50)
    lower.ws.close()
    await sleep(50)
    await server.close()
    servers.pop()
    // `room.json` is on disk; `Room` has no file of its own and must not be handed that one.
    server = startServer({ port, dataDir: dir, log: () => {} })
    servers.push(server)
    const upper = await raw(port, 'Room')
    upper.send({ t: 'hello', from: 'q', room: 'Room', v: 2 })
    await sleep(50)
    const answer = upper.got.find((m): m is Extract<Message, { t: 'state' }> => m.t === 'state')!
    expect(Object.keys(answer.state.records)).toEqual([])
    upper.ws.close()
  })

  it('ignores a message that does not say who it is from: no client would read it, so the room must not keep it', async () => {
    const port = await freePort()
    const server = startServer({ port, log: () => {} })
    servers.push(server)
    const a = await raw(port, 'r')
    const b = await raw(port, 'r')
    a.send({ t: 'state', from: { not: 'a string' }, state: oneRecord('page:nameless'), v: 2 })
    a.send({ t: 'ops', from: 5, ops: [{ t: 'put', id: 'page:nameless2', create: stamp, fields: { typeName: ['page', stamp] } }] })
    await sleep(60)
    expect(server.rooms.get('r')!.doc.getRecords()).toEqual([])
    expect(b.got.filter((m) => m.t === 'state' || m.t === 'ops')).toEqual([])
    a.ws.close()
    b.ws.close()
  })

  it('does not merge a state that is addressed to one peer (it relays none, so the room would hold what nobody saw)', async () => {
    const port = await freePort()
    const server = startServer({ port, log: () => {} })
    servers.push(server)
    const a = await raw(port, 'r')
    const b = await raw(port, 'r')
    a.send({ t: 'state', from: 'a', to: 'b', state: oneRecord('page:private'), v: 2 })
    await sleep(60)
    expect(server.rooms.get('r')!.doc.getRecords()).toEqual([])
    expect(b.got.filter((m) => m.t === 'state')).toEqual([])
    // A state for the room is still merged and passed on.
    a.send({ t: 'state', from: 'a', state: oneRecord('page:public'), v: 2 })
    await sleep(60)
    expect(server.rooms.get('r')!.doc.getRecords().map((r) => r.id)).toEqual(['page:public'])
    expect(b.got.filter((m) => m.t === 'state')).toHaveLength(1)
    a.ws.close()
    b.ws.close()
  })
})

describe('restoring the offline cache', () => {
  it('keeps a page (and what is on it) made while the cache was still being read', async () => {
    // The cached board replaces the editor's blank first page. A page made in the meantime is not that page: removing it left
    // its shapes on a page that does not exist (relay fuzz, a restart from the cache).
    const old = createEditor({ clientId: 'A' })
    // A cached board whose page is not the blank one every new editor starts with (`page:first`), as after its first page was deleted.
    const first = old.getPages()[0]!.id
    old.createPage('Cached')
    old.deletePage(first)
    const doc = new SyncDoc('A')
    doc.seed(old.store.all())
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const data = new Map([['canvasflow:sync:r', JSON.stringify(doc.getState())]])
    const cache = { get: async (k: string) => (await gate, data.get(k) ?? null), set: async (k: string, v: string) => void data.set(k, v) }
    const e = createEditor({ clientId: 'A' })
    const blank = e.getPages()[0]!.id
    new CollabClient(e, hand().t, { room: 'r', cache }).start()
    const made = e.createPage('Mine')
    const shape = e.createShape({ type: 'geo', x: 1, y: 1 })
    release()
    await sleep(5)
    expect(pageIds(e)).toContain(made)
    expect(pageIds(e)).not.toContain(blank)
    expect(e.getShape(shape)!.pageId).toBe(made)
    // The key that gets the client its id back is kept with the replica.
    expect(data.get('canvasflow:sync-key:A')).toMatch(/^\w{24}$/)
  })
})

describe('an offline cache that never answers', () => {
  it('does not keep the client from going online', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    try {
      const e = createEditor({ clientId: 'A' })
      const link = hand()
      const cache = { get: () => new Promise<string | null>(() => {}), set: async () => {} }
      new CollabClient(e, link.t, { room: 'r', cache }).start()
      await vi.advanceTimersByTimeAsync(100)
      expect(link.sent.some((m) => m.t === 'hello')).toBe(false)
      await vi.advanceTimersByTimeAsync(5000)
      expect(link.sent.some((m) => m.t === 'hello')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('an offline cache that answers late', () => {
  it('merges what it held when it answers, sends it to the room, and is not overwritten before', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers()
    try {
      // Last session's replica, with a shape drawn offline.
      const before = createEditor({ clientId: 'A' })
      const shape = before.createShape({ type: 'geo', x: 5, y: 5 })
      const doc = new SyncDoc('A')
      doc.seed(before.store.all())
      const stored = JSON.stringify(doc.getState())
      let answer!: (v: string) => void
      const writes: string[] = []
      const cache = {
        get: (k: string) => (k === 'canvasflow:sync:r' ? new Promise<string>((r) => (answer = r)) : Promise.resolve(null)),
        set: async (k: string, v: string) => void (k === 'canvasflow:sync:r' && writes.push(v)),
      }
      const e = createEditor({ clientId: 'A' })
      const link = hand()
      new CollabClient(e, link.t, { room: 'r', cache }).start()
      await vi.advanceTimersByTimeAsync(5100)
      expect(link.sent.some((m) => m.t === 'hello')).toBe(true)
      // The client edits while the cache is still silent: nothing may be written over it yet.
      e.createShape({ type: 'geo', x: 50, y: 50 })
      await vi.advanceTimersByTimeAsync(2000)
      expect(writes).toEqual([])
      link.sent.length = 0
      answer(stored)
      await vi.advanceTimersByTimeAsync(2000)
      expect(e.getShape(shape)).toBeDefined()
      expect(link.sent.some((m) => m.t === 'state' && JSON.stringify(m).includes(shape))).toBe(true)
      expect(writes.length).toBeGreaterThan(0)
      expect(writes.at(-1)).toContain(shape)
    } finally {
      vi.useRealTimers()
    }
  })
})
