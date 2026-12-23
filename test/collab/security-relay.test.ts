/**
 * What a hostile or broken client can cost the relay: changes that slip past the room's size limit, traffic that changes nothing, and
 * handshakes that were refused but never hang up. Also the order and the content of what the relay writes, which now leaves in batches.
 */
import { connect, type Socket } from 'node:net'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SyncDocState, SyncOp } from '../../src/core'
import type { Message } from '../../src/collab/protocol'
import { startServer, type ServerOptions } from '../../src/collab/server'
import { attachWebSocketServer, type LiteSocket } from '../../src/collab/ws-lite'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
async function until(ok: () => boolean, ms = 8000) {
  for (const t = Date.now(); !ok(); await tick(10)) if (Date.now() - t > ms) throw new Error('timed out')
}

async function relay(opts: ServerOptions = {}) {
  const server = startServer({ port: 0, log: () => {}, ...opts })
  const port = await server.listening
  const join = async (room: string) => {
    const ws = new WebSocket(`ws://localhost:${port}/${room}`)
    const got: Message[] = []
    let code = 0
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Message)
    ws.onclose = (e) => (code = e.code)
    await new Promise<void>((ok, no) => {
      ws.onopen = () => ok()
      ws.onerror = () => no(new Error('could not connect'))
    })
    return { got, send: (m: unknown) => ws.send(JSON.stringify(m)), code: () => code, close: () => ws.close() }
  }
  return { server, port, join }
}

const op = (id: string, c: number, x: unknown): SyncOp => ({ t: 'put', id, create: { c, id: 'a' }, fields: { x: [x, { c, id: 'a' }] } })
const measured = (doc: { getState(o?: { seen?: boolean }): SyncDocState }) => Buffer.byteLength(JSON.stringify(doc.getState({ seen: true })))
/** Everything the client sent so far has been handled once its hello is answered. */
async function settled(c: { got: Message[]; send(m: unknown): void }, from: string) {
  const n = c.got.filter((m) => m.t === 'state' && m.server).length
  c.send({ t: 'hello', from, room: 'r', v: 2 })
  await until(() => c.got.filter((m) => m.t === 'state' && m.server).length > n)
}

describe('relay: the size of a room', () => {
  it('a state full of empty records does not grow the document behind the size limit', async () => {
    const { server, join } = await relay({ maxRoomBytes: 50_000 })
    const a = await join('r')
    for (let m = 0; m < 5; m++) a.send({ t: 'state', from: 'a', v: 2, state: { records: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`r${m}-${i}`, { values: {}, stamps: {} }])), clock: 0 } })
    await settled(a, 'a')
    expect(measured(server.rooms.get('r')!.doc)).toBeLessThanOrEqual(50_000)
    a.close()
    await server.close()
  })

  it('edits that change nothing are not counted, saved or serialized again, and still reach the others', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-noop-'))
    const { server, join: enter } = await relay({ dataDir: dir })
    const a = await enter('r')
    const b = await enter('r')
    const ops = [op('s', 1, 'z'.repeat(1000))]
    a.send({ t: 'ops', from: 'a', ops })
    await settled(a, 'a')
    const room = server.rooms.get('r')!
    await until(() => !room.dirty && readdirSync(dir).includes('r.json'))
    const bytes = room.bytes
    let serialized = 0
    const getState = room.doc.getState.bind(room.doc)
    room.doc.getState = (o) => (serialized++, getState(o))
    for (let i = 0; i < 30; i++) a.send({ t: 'ops', from: 'a', ops })
    await settled(a, 'a')
    expect(room.bytes).toBe(bytes)
    expect(room.dirty).toBe(false)
    // The snapshot made for the first hello is still good for this one.
    expect(serialized).toBe(0)
    await until(() => b.got.filter((m) => m.t === 'ops').length === 31)
    a.close()
    b.close()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('no amount of repeated edits makes the room refuse a real one that fits', async () => {
    const { server, join } = await relay({ maxRoomBytes: 6000 })
    const a = await join('r')
    for (let i = 0; i < 60; i++) a.send({ t: 'ops', from: 'a', ops: [op('s', 1, 'z'.repeat(1000))] })
    a.send({ t: 'ops', from: 'a', ops: [op('t', 2, 'y'.repeat(1000))] })
    await settled(a, 'a')
    expect(a.code()).toBe(0)
    expect(server.rooms.get('r')!.doc.isAlive('t')).toBe(true)
    // A real edit that does not fit is still refused, and the room is as it was.
    const before = JSON.stringify(server.rooms.get('r')!.doc.getState())
    a.send({ t: 'ops', from: 'a', ops: [op('u', 3, 'x'.repeat(9000))] })
    await until(() => a.code() === 1009)
    expect(JSON.stringify(server.rooms.get('r')!.doc.getState())).toBe(before)
    await server.close()
  })

  it('a deletion of a record the room never had, or a later stamp on an equal value, is a change', async () => {
    const { server, join } = await relay()
    const a = await join('r')
    a.send({ t: 'ops', from: 'a', ops: [op('s', 1, 1)] })
    await settled(a, 'a')
    const room = server.rooms.get('r')!
    let bytes = room.bytes
    for (const o of [{ t: 'del', id: 'never', stamp: { c: 2, id: 'a' } }, { t: 'patch', id: 's', fields: { x: [1, { c: 3, id: 'a' }] } }, { t: 'patch', id: 'unborn', fields: { x: [1, { c: 4, id: 'a' }] } }]) {
      a.send({ t: 'ops', from: 'a', ops: [o] })
      await settled(a, 'a')
      expect(room.bytes).toBeGreaterThan(bytes)
      bytes = room.bytes
    }
    // The newcomer's copy is the room as it is now, not an older snapshot.
    const b = await join('r')
    await settled(b, 'b')
    const state = b.got.find((m): m is Extract<Message, { t: 'state' }> => m.t === 'state')!.state
    expect(state).toEqual(JSON.parse(JSON.stringify(room.doc.getState())))
    expect(Object.keys(state.records)).toEqual(['s', 'never', 'unborn'])
    a.close()
    b.close()
    await server.close()
  })
})

describe('relay: refused handshakes', () => {
  /** A client that sends a bad handshake, reads the answer and never hangs up. */
  const lingering = async (port: number, head: string) => {
    let text = ''
    let closed = false
    const s: Socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
    s.on('error', () => {})
    s.on('data', (d) => (text += String(d)))
    s.on('close', () => (closed = true))
    s.write(head)
    await until(() => text.includes('\r\n\r\n'))
    return { text, closed: () => closed, socket: s }
  }
  const handshake = (extra: string) => `GET /r HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${extra}\r\n`
  const KEY = 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
  const CASES: [string, string, string][] = [
    ['another origin', `Sec-WebSocket-Version: 13\r\n${KEY}Origin: https://evil.example\r\n`, '403'],
    ['no key', 'Sec-WebSocket-Version: 13\r\nOrigin: https://ok.example\r\n', '400'],
    ['an old version', `Sec-WebSocket-Version: 8\r\n${KEY}Origin: https://ok.example\r\n`, '426'],
  ]
  const connections = (s: ReturnType<typeof createServer>) => new Promise<number>((r) => s.getConnections((_e, n) => r(n)))

  it.each(CASES)('%s: answered, then dropped even when the client never hangs up', async (_name, head, status) => {
    const http = createServer()
    const wss = attachWebSocketServer(http, () => {}, { closeTimeoutMs: 60, allowedOrigins: ['https://ok.example'] })
    await new Promise<void>((r) => http.listen(0, r))
    const c = await lingering((http.address() as { port: number }).port, handshake(head))
    expect(c.text).toContain(` ${status} `)
    let left = 1
    for (const t = Date.now(); left && Date.now() - t < 3000; await tick(20)) left = await connections(http)
    c.socket.destroy()
    wss.close()
    http.close()
    expect(left).toBe(0)
  })

  it('does not keep the server from closing', async () => {
    const { server, port } = await relay({ allowedOrigins: ['https://ok.example'], closeTimeoutMs: 60_000 })
    const c = await lingering(port, handshake(CASES[0]![1]))
    const done = await Promise.race([server.close().then(() => true), tick(3000).then(() => false)])
    c.socket.destroy()
    expect(done).toBe(true)
  })
})

describe('ws-lite: messages written in one turn', () => {
  async function host(opts: Parameters<typeof attachWebSocketServer>[2], onConnection: (ws: LiteSocket) => void) {
    const http = createServer()
    const wss = attachWebSocketServer(http, onConnection, opts)
    await new Promise<void>((r) => http.listen(0, r))
    const { port } = http.address() as { port: number }
    return { url: `ws://localhost:${port}/`, stop: () => (wss.close(), http.close()) }
  }
  async function listen(url: string) {
    const ws = new WebSocket(url)
    const got: string[] = []
    let code = 0
    ws.onmessage = (e) => got.push(String(e.data))
    ws.onclose = (e) => (code = e.code)
    await until(() => ws.readyState >= 1)
    return { got, code: () => code, ws }
  }

  it('arrive whole, in order, however they were given, and before the close that follows them', async () => {
    const big = 'é'.repeat(70_000)
    const h = await host({}, (ws) => {
      ws.send('one')
      ws.sendParts([Buffer.from('tw'), Buffer.from('ö'), Buffer.alloc(0)])
      ws.send('')
      ws.sendParts([Buffer.from('<'), Buffer.from(big), Buffer.from('>')])
      ws.send('one')
      ws.close(4001, 'bye')
    })
    const c = await listen(h.url)
    await until(() => c.code() !== 0)
    expect(c.got).toEqual(['one', 'twö', '', `<${big}>`, 'one'])
    expect(c.code()).toBe(4001)
    h.stop()
  })

  it('arrive before the server closes, when it closes in the same turn', async () => {
    let stop = () => {}
    const h = await host({}, (ws) =>
      ws.on('message', () => {
        for (let i = 0; i < 100; i++) ws.send(`${i}`.padEnd(300, '.'))
        stop()
      }),
    )
    stop = h.stop
    const c = await listen(h.url)
    c.ws.send('go')
    await until(() => c.code() !== 0)
    expect(c.got.map((m) => parseInt(m, 10))).toEqual(Array.from({ length: 100 }, (_, i) => i))
  })

  it.each([
    // The bad frame comes in the same segment as the message before it, so the answers and the close are written in one turn.
    ['too big', 1009, () => { const f = Buffer.alloc(14); f[0] = 0x81; f[1] = 0xff; f.writeBigUInt64BE(1n << 30n, 2); return f }],
    ['malformed', 1002, () => Buffer.from([0x81, 0x01, 0x61])],
  ] as const)('arrive before the close a %s frame brings', async (_name, code, bad) => {
    const h = await host({}, (ws) => ws.on('message', () => { for (let i = 0; i < 100; i++) ws.send(String(i)) }))
    let bytes: Buffer = Buffer.alloc(0)
    let ended = false
    const s = connect({ port: Number(new URL(h.url).port), host: '127.0.0.1' })
    s.on('data', (d) => (bytes = Buffer.concat([bytes, d as Buffer])))
    s.on('error', () => {})
    s.on('end', () => (ended = true))
    s.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')
    await until(() => bytes.includes('\r\n\r\n'))
    s.write(Buffer.concat([Buffer.from([0x81, 0x82, 0, 0, 0, 0]), Buffer.from('go'), bad()]))
    await until(() => ended)
    s.destroy()
    const got: (string | number)[] = []
    for (let b = bytes.subarray(bytes.indexOf('\r\n\r\n') + 4); b.length; b = b.subarray(2 + b[1]!)) got.push(b[0] === 0x88 ? b.readUInt16BE(2) : b.subarray(2, 2 + b[1]!).toString())
    expect(got).toEqual([...Array.from({ length: 100 }, (_, i) => String(i)), code])
    h.stop()
  })

  it('the relay answers what came before the edit it closes a client for', async () => {
    const { server, join } = await relay({ maxRoomBytes: 5000 })
    const a = await join('r')
    a.send({ t: 'ops', from: 'a', ops: [op('s', 1, 1)] })
    a.send({ t: 'hello', from: 'a', room: 'r', v: 2 })
    a.send({ t: 'ops', from: 'a', ops: [op('u', 2, 'x'.repeat(9000))] })
    await until(() => a.code() !== 0)
    expect(a.code()).toBe(1009)
    expect(a.got.map((m) => m.t)).toEqual(['state'])
    await server.close()
  })

  it('a burst far past the backlog limit does not drop a peer that reads', async () => {
    // The hard limit is 16 times maxPayload: 16 KB here, and one turn writes 200 KB.
    const h = await host({ maxPayload: 1000 }, (ws) => ws.on('message', () => { for (let i = 0; i < 400; i++) ws.send(String(i).padEnd(500, '.')) }))
    const c = await listen(h.url)
    c.ws.send('go')
    await until(() => c.got.length === 400 || c.code() !== 0)
    expect(c.got.map((m) => parseInt(m, 10))).toEqual(Array.from({ length: 400 }, (_, i) => i))
    c.ws.close()
    h.stop()
  })
})
