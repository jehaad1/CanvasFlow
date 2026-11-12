import { describe, expect, it, vi } from 'vitest'
import { connect } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEditor, SyncDoc, type StorageAdapter, type SyncDocState } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import { createMemoryTransportPair } from '../../src/collab/transports'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'
import { canvasflowFunctions, ConvexTransport, type ConvexClientLike } from '../../src/convex'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

describe('CollabClient lifecycle', () => {
  it('stop() sends the edits still waiting in the 16 ms batch before it says goodbye', async () => {
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const cb = new CollabClient(b, tb, { room: 'r' }).start()
    await tick()
    const id = a.createShape({ type: 'geo', x: 5, y: 5 })
    ca.stop()
    await tick()
    expect(b.getShape(id)).toBeDefined()
    cb.stop()
  })

  it('the offline cache always ends up holding the newest replica, even when an older write finishes last', async () => {
    const data = new Map<string, string>()
    let slow = true
    const cache: StorageAdapter = {
      get: () => null,
      set: async (k, v) => {
        // The first write is slow (a busy IndexedDB); later ones are quick.
        const wait = slow ? 1000 : 1
        slow = false
        await new Promise((r) => setTimeout(r, wait))
        data.set(k, v)
      },
    }
    const e = createEditor({ clientId: 'A' })
    const [t] = createMemoryTransportPair()
    const c = new CollabClient(e, t, { room: 'r', cache }).start()
    await tick(20)
    e.createShape({ type: 'geo', id: 'shape:first' as never, x: 1, y: 1 })
    await tick(700)
    e.createShape({ type: 'geo', id: 'shape:second' as never, x: 2, y: 2 })
    await tick(700)
    c.stop()
    await tick(1500)
    const state = JSON.parse([...data.values()][0]!) as SyncDocState
    expect(Object.keys(state.records)).toContain('shape:second')
  })

  it('does not keep an unbounded number of distinct peers', () => {
    const e = createEditor({ clientId: 'A' })
    const [t] = createMemoryTransportPair()
    const c = new CollabClient(e, t, { room: 'r' })
    const handle = (c as unknown as { receive(m: Message): void }).receive.bind(c)
    for (let i = 0; i < 5000; i++) {
      handle({ t: 'presence', from: `p${i}`, presence: { user: { id: `p${i}`, name: 'x', color: '#fff' }, cursor: null, pageId: '', selectedIds: [], viewport: { x: 0, y: 0, w: 1, h: 1 }, laser: [], tool: 'select', editingId: null, time: 1 } })
    }
    expect(c.peers.size).toBeLessThanOrEqual(1000)
  })
})

// ---- A tiny in-memory Convex ----
type Row = Record<string, any> & { _id: string }
function fakeConvex(options: Record<string, unknown> = {}) {
  const tables = new Map<string, Row[]>()
  let id = 0
  const stats = { presenceCollects: 0, maxReadBytes: 0 }
  const table = (n: string) => tables.get(n) ?? (tables.set(n, []), tables.get(n)!)
  const db = {
    query(name: string) {
      let rows = [...table(name)]
      let desc = false
      const api = {
        withIndex(_i: string, f: (q: any) => any) {
          const conds: ((r: Row) => boolean)[] = []
          const q: any = {
            eq: (k: string, v: any) => (conds.push((r) => r[k] === v), q),
            gt: (k: string, v: any) => (conds.push((r) => r[k] > v), q),
            lt: (k: string, v: any) => (conds.push((r) => r[k] < v), q),
            lte: (k: string, v: any) => (conds.push((r) => r[k] <= v), q),
          }
          f(q)
          rows = rows.filter((r) => conds.every((c) => c(r))).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
          return api
        },
        order: (o: string) => ((desc = o === 'desc'), api),
        first: async () => (desc ? rows[rows.length - 1] : rows[0]) ?? null,
        collect: async () => {
          if (name === 'cf_presence') stats.presenceCollects++
          const out = desc ? rows.slice().reverse() : rows
          stats.maxReadBytes = Math.max(stats.maxReadBytes, out.reduce((n, r) => n + (typeof r.payload === 'string' ? r.payload.length : 0), 0))
          return out
        },
        async *[Symbol.asyncIterator]() {
          yield* desc ? rows.slice().reverse() : rows
        },
      }
      return api
    },
    insert: async (name: string, doc: any) => {
      const row = { ...doc, _id: `${name}:${++id}` }
      table(name).push(row)
      return row._id
    },
    patch: async (rid: string, p: any) => {
      for (const rows of tables.values()) {
        const r = rows.find((x) => x._id === rid)
        if (r) Object.assign(r, p)
      }
    },
    delete: async (rid: string) => {
      for (const [k, rows] of tables) tables.set(k, rows.filter((x) => x._id !== rid))
    },
  }
  const v = new Proxy({}, { get: () => (..._a: any[]) => ({}) }) as any
  const wrap = (def: any) => def
  const fns = canvasflowFunctions({ query: wrap, mutation: wrap, v, compactEvery: 1_000_000, ...options }) as any
  const ctx = { db }
  const client = (): ConvexClientLike => ({
    query: (fn, args) => fn.handler(ctx, args),
    mutation: (fn, args) => fn.handler(ctx, args),
    onUpdate(fn, args, cb) {
      void fn.handler(ctx, args).then(cb)
      return () => {}
    },
  })
  return { fns, ctx, tables, stats, client, rows: (n: string) => (tables.get(n) ?? []) as Row[] }
}

describe('ConvexTransport', () => {
  it('splits an oversized batch of ops instead of losing it to the push size cap', async () => {
    const cx = fakeConvex({ maxPayload: 100_000 })
    const errors: unknown[] = []
    const t = new ConvexTransport(cx.client(), cx.fns, 'r', { onError: (e) => errors.push(e), maxPushBytes: 60_000 })
    const doc = new SyncDoc('A')
    const added: Record<string, any> = {}
    for (let i = 0; i < 60; i++) added[`shape:${i}`] = { id: `shape:${i}`, typeName: 'shape', props: { text: 'x'.repeat(5000) } }
    const ops = doc.fromLocalDiff({ added, updated: {}, removed: {} })
    expect(JSON.stringify(ops).length).toBeGreaterThan(100_000)
    t.send({ t: 'hello', from: 'A', room: 'r' })
    t.send({ t: 'ops', from: 'A', ops })
    await tick(60)
    expect(errors).toEqual([])
    const server = new SyncDoc('S')
    for (const row of cx.rows('cf_log')) server.applyRemote(JSON.parse(row.payload))
    expect(server.getRecords()).toHaveLength(60)
  })

  it('splits an oversized full state across pushes', async () => {
    const cx = fakeConvex({ maxPayload: 100_000 })
    const errors: unknown[] = []
    const t = new ConvexTransport(cx.client(), cx.fns, 'r', { onError: (e) => errors.push(e), maxPushBytes: 60_000 })
    const doc = new SyncDoc('A')
    const added: Record<string, any> = {}
    for (let i = 0; i < 60; i++) added[`shape:${i}`] = { id: `shape:${i}`, typeName: 'shape', props: { text: 'x'.repeat(5000) } }
    doc.fromLocalDiff({ added, updated: {}, removed: {} })
    t.send({ t: 'state', from: 'A', state: doc.getState() })
    await tick(60)
    expect(errors).toEqual([])
    const server = new SyncDoc('S')
    for (const row of cx.rows('cf_log')) server.mergeState(JSON.parse(row.payload))
    expect(server.getRecords()).toHaveLength(60)
  })

  it('load reads a bounded part of a long log and lets pull deliver the rest', async () => {
    const cx = fakeConvex({ compactBytes: 50_000, loadInlineBytes: 10_000_000 })
    const doc = new SyncDoc('A')
    for (let i = 0; i < 40; i++) {
      const ops = doc.fromLocalDiff({ added: { [`shape:${i}`]: { id: `shape:${i}`, typeName: 'shape', props: { text: 'y'.repeat(10_000) } } as any }, updated: {}, removed: {} })
      await cx.fns.push.handler(cx.ctx, { room: 'r', clientId: 'A', kind: 'ops', payload: JSON.stringify(ops) })
    }
    const loaded = await cx.fns.load.handler(cx.ctx, { room: 'r' })
    const copy = new SyncDoc('B')
    copy.mergeState(JSON.parse(loaded.state))
    expect(copy.getRecords().length).toBeLessThan(40)
    // The rest follows through pull from the cursor load returned: nothing is lost.
    let after = loaded.seq as number
    for (let n = 0; n < 50; n++) {
      const r = await cx.fns.pull.handler(cx.ctx, { room: 'r', after })
      expect(r.reload).toBe(false)
      if (!r.entries.length) break
      for (const e of r.entries) {
        copy.applyRemote(JSON.parse(e.payload))
        after = e.seq
      }
    }
    expect(copy.getRecords()).toHaveLength(40)
  })

  it('does not scan the whole room when an existing presence row is refreshed', async () => {
    const cx = fakeConvex()
    await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'a', presence: '{}' })
    await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'b', presence: '{}' })
    const before = cx.stats.presenceCollects
    for (let i = 0; i < 5; i++) await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'a', presence: '{"n":1}' })
    expect(cx.stats.presenceCollects).toBe(before)
  })

  it('still sweeps stale presence rows when a new client joins', async () => {
    const cx = fakeConvex({ presenceTtl: 1000 })
    await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'old', presence: '{}' })
    cx.rows('cf_presence')[0]!.updatedAt = Date.now() - 60_000
    await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'new', presence: '{}' })
    expect(cx.rows('cf_presence').map((r) => r.clientId)).toEqual(['new'])
  })

  it('shows peers even when this device clock is far ahead of the server clock', async () => {
    const cx = fakeConvex()
    const seen: Message[] = []
    // The row was stamped by the server a moment ago, but this device believes it is a minute later.
    const real = Date.now
    const serverNow = real()
    await cx.fns.setPresence.handler(cx.ctx, { room: 'r', clientId: 'peer', presence: JSON.stringify({ user: { id: 'peer', name: 'P', color: '#fff' }, time: 1 }) })
    cx.rows('cf_presence')[0]!.updatedAt = serverNow
    const t = new ConvexTransport(cx.client(), cx.fns, 'r')
    t.onMessage((m) => seen.push(m))
    vi.spyOn(Date, 'now').mockImplementation(() => serverNow + 120_000)
    try {
      t.connect()
      await tick(30)
    } finally {
      vi.restoreAllMocks()
      t.disconnect()
    }
    expect(seen.some((m) => m.t === 'presence' && m.from === 'peer')).toBe(true)
  })
})

describe('collab server', () => {
  it('keeps a room dirty when the snapshot could not be written, so the next save retries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-final-'))
    const logs: string[] = []
    const server = startServer({ port: 19101, dataDir: dir, log: (m) => logs.push(m) })
    await tick(80)
    // Make the temp file path unwritable (a directory is in the way).
    mkdirSync(join(dir, 'blocked.json.tmp'))
    const ws = await rawSocket(19101, '/blocked')
    const doc = new SyncDoc('A')
    const ops = doc.fromLocalDiff({ added: { 'shape:1': { id: 'shape:1', typeName: 'shape' } as any }, updated: {}, removed: {} })
    ws.send(JSON.stringify({ t: 'ops', from: 'A', ops }))
    await tick(1300)
    expect(logs.some((l) => l.includes('could not save room blocked'))).toBe(true)
    rmSync(join(dir, 'blocked.json.tmp'), { recursive: true })
    // Nothing new was edited, yet the failed snapshot must still be written once the disk allows it.
    await tick(2300)
    expect(existsSync(join(dir, 'blocked.json'))).toBe(true)
    ws.close()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses an upgrade for a protocol version it does not speak', async () => {
    const server = startServer({ port: 19102, log: () => {} })
    await tick(80)
    const reply = await new Promise<string>((resolve) => {
      const s = connect(19102, '127.0.0.1', () => {
        s.write('GET /room HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 8\r\n\r\n')
      })
      let buf = ''
      s.on('data', (d) => (buf += d.toString()))
      s.on('close', () => resolve(buf))
      setTimeout(() => s.destroy(), 500)
    })
    expect(reply.startsWith('HTTP/1.1 101')).toBe(false)
    await server.close()
  })

  it('survives a client that resets the connection right after a bad upgrade request', async () => {
    const server = startServer({ port: 19103, log: () => {} })
    await tick(80)
    const errors: unknown[] = []
    const onErr = (e: unknown) => errors.push(e)
    process.on('uncaughtException', onErr)
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => {
        const s = connect(19103, '127.0.0.1', () => {
          s.write('GET /room HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
          s.resetAndDestroy()
          resolve()
        })
        s.on('error', () => {})
      })
    }
    await tick(150)
    process.off('uncaughtException', onErr)
    expect(errors).toEqual([])
    await server.close()
  })
})

/** A minimal masked-frame WebSocket client. */
async function rawSocket(port: number, path: string) {
  const s = connect(port, '127.0.0.1')
  await new Promise<void>((r) => s.once('connect', () => r()))
  s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`)
  await new Promise<void>((r) => s.once('data', () => r()))
  s.on('data', () => {})
  const frame = (op: number, payload: Buffer) => {
    const mask = Buffer.from([1, 2, 3, 4])
    const body = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!))
    const head = payload.length < 126 ? Buffer.from([0x80 | op, 0x80 | payload.length]) : Buffer.from([0x80 | op, 0x80 | 126, payload.length >> 8, payload.length & 255])
    return Buffer.concat([head, mask, body])
  }
  return {
    send: (text: string) => s.write(frame(1, Buffer.from(text))),
    close: () => s.destroy(),
  }
}
