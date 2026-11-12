/**
 * A client id belongs to one connection at a time on the relay server: a peer cannot speak (presence, hello, goodbye) as a
 * client that is connected, a half-open socket gives its id up within seconds, and `authorize` can pin a connection's id.
 */
import { randomBytes } from 'node:crypto'
import { connect as netConnect, type Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))
let nextPort = 19720

interface Client {
  got: Message[]
  send(m: Message): void
  closed: Promise<number>
  close(): void
}

function open(port: number, room: string): Promise<Client> {
  const ws = new WebSocket(`ws://localhost:${port}/${room}`)
  const got: Message[] = []
  ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Message)
  const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ got, send: (m) => ws.send(JSON.stringify(m)), closed, close: () => ws.close() })
    ws.onerror = () => reject(new Error('could not connect'))
  })
}

/** A client that completes the handshake, says one thing, and then never answers again (a socket left half-open). */
function silent(port: number, room: string, first: Message): Promise<Socket> {
  return new Promise((resolve) => {
    const s = netConnect(port, 'localhost', () => {
      s.write(`GET /${room} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    })
    s.once('data', () => {
      const payload = Buffer.from(JSON.stringify(first))
      const mask = randomBytes(4)
      const head = payload.length < 126 ? Buffer.from([0x81, 0x80 | payload.length]) : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 255])
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!
      s.write(Buffer.concat([head, mask, payload]))
      // From here on it reads nothing and answers nothing, pings included.
      s.pause()
      resolve(s)
    })
  })
}

const presence = (from: string, name: string): Message => ({ t: 'presence', from, v: 2, presence: { user: { id: from, name, color: '#4466aa' }, cursor: null, pageId: '', selectedIds: [], viewport: { x: 0, y: 0, w: 0, h: 0 }, laser: [], tool: 'select', editingId: null, time: Date.now() } } as unknown as Message)

describe('client ids on the relay server', () => {
  it('a peer cannot speak as a connected client: its presence and goodbye are dropped, its hello is refused', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const honest = await open(port, 'r')
    const watcher = await open(port, 'r')
    const thief = await open(port, 'r')
    honest.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    watcher.send({ t: 'hello', from: 'W', room: 'r', v: 2 })
    await tick(100)
    thief.send(presence('H', 'not H'))
    thief.send({ t: 'bye', from: 'H' })
    await tick(100)
    expect(watcher.got.filter((m) => m.from === 'H' && (m.t === 'presence' || m.t === 'bye'))).toEqual([])
    thief.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    expect(await thief.closed).toBe(4009)
    // The honest client still speaks as itself.
    honest.send(presence('H', 'H'))
    await tick(100)
    expect(watcher.got.some((m) => m.t === 'presence' && m.from === 'H')).toBe(true)
    honest.close()
    watcher.close()
    await server.close()
  })

  it('an id is free again once its connection closes, and the goodbye goes out once', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const watcher = await open(port, 'r')
    const first = await open(port, 'r')
    first.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    await tick(80)
    first.close()
    await first.closed
    await tick(80)
    const again = await open(port, 'r')
    again.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    await tick(100)
    expect(again.got.some((m) => m.t === 'state' && m.to === 'H')).toBe(true)
    expect(watcher.got.filter((m) => m.t === 'bye' && m.from === 'H')).toHaveLength(1)
    watcher.close()
    again.close()
    await server.close()
  })

  it('a reconnecting client gets its id back within seconds when the old socket is half-open', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const ghost = await silent(port, 'r', { t: 'hello', from: 'H', room: 'r', v: 2 })
    await tick(100)
    const retry = await open(port, 'r')
    retry.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    expect(await retry.closed).toBe(4009)
    // The refusal pinged the old socket; it never answers, so it is dropped and the next attempt gets the id.
    await tick(3300)
    const back = await open(port, 'r')
    back.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    await tick(150)
    expect(back.got.some((m) => m.t === 'state' && m.to === 'H')).toBe(true)
    ghost.destroy()
    back.close()
    await server.close()
  }, 10_000)

  it('authorize can pin a connection to one client id', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {}, authorize: (req) => new URL(req.url ?? '/', 'http://x').searchParams.get('as') ?? false })
    await tick(80)
    const watcher = await open(port, 'r?as=W')
    const a = await open(port, 'r?as=A')
    a.send(presence('B', 'B'))
    a.send(presence('A', 'A'))
    await tick(100)
    expect(watcher.got.filter((m) => m.t === 'presence').map((m) => m.from)).toEqual(['A'])
    a.send({ t: 'hello', from: 'B', room: 'r', v: 2 })
    expect(await a.closed).toBe(1008)
    watcher.close()
    await server.close()
  })

  it('keeps the id of a client whose connection dropped for that client: a peer can neither speak as it nor take it', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {} })
    await tick(80)
    const watcher = await open(port, 'r')
    watcher.send({ t: 'hello', from: 'W', room: 'r', v: 2 })
    const honest = await open(port, 'r')
    honest.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'secret-of-H' })
    await tick(100)
    // The key goes no further than the server.
    expect(JSON.stringify(watcher.got)).not.toContain('secret-of-H')
    expect(watcher.got.some((m) => m.t === 'hello' && m.from === 'H')).toBe(true)
    honest.close()
    await honest.closed
    await tick(80)
    const thief = await open(port, 'r')
    thief.send(presence('H', 'not H'))
    thief.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    expect(await thief.closed).toBe(4009)
    const thief2 = await open(port, 'r')
    thief2.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'a guess' })
    expect(await thief2.closed).toBe(4009)
    await tick(80)
    expect(watcher.got.filter((m) => m.t === 'presence' && m.from === 'H')).toEqual([])
    // The client itself comes back with its key.
    const back = await open(port, 'r')
    back.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'secret-of-H' })
    await tick(100)
    expect(back.got.some((m) => m.t === 'state' && m.to === 'H')).toBe(true)
    watcher.close()
    back.close()
    await server.close()
  })

  it('frees a reserved id after idClaimMs, and keeps none with idClaimMs 0', async () => {
    const port = nextPort++
    const server = startServer({ port, log: () => {}, idClaimMs: 300 })
    await tick(80)
    const first = await open(port, 'r')
    first.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'k1' })
    await tick(80)
    first.close()
    await first.closed
    await tick(400)
    const other = await open(port, 'r')
    other.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'k2' })
    await tick(100)
    expect(other.got.some((m) => m.t === 'state' && m.to === 'H')).toBe(true)
    other.close()
    await server.close()

    const port2 = nextPort++
    const open0 = startServer({ port: port2, log: () => {}, idClaimMs: 0 })
    await tick(80)
    const a = await open(port2, 'r')
    a.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'k1' })
    await tick(80)
    a.close()
    await a.closed
    await tick(80)
    const b = await open(port2, 'r')
    b.send({ t: 'hello', from: 'H', room: 'r', v: 2 })
    await tick(100)
    expect(b.got.some((m) => m.t === 'state' && m.to === 'H')).toBe(true)
    b.close()
    await open0.close()
  })

  it('a CollabClient says hello with one key per editor, or the clientKey it was given', async () => {
    const { createEditor } = await import('../../src/core/index')
    const { CollabClient } = await import('../../src/collab/CollabClient')
    const sent: Message[] = []
    const transport = { status: 'online' as const, send: (m: Message) => void sent.push(m), onMessage: () => () => {}, onStatus: () => () => {}, connect() {}, disconnect() {} }
    const editor = createEditor({ clientId: 'E' })
    const keys = () => sent.filter((m) => m.t === 'hello').map((m) => (m as { key?: string }).key)
    new CollabClient(editor, transport, { room: 'r' }).start().stop()
    new CollabClient(editor, transport, { room: 'r' }).start().stop()
    new CollabClient(createEditor({ clientId: 'F' }), transport, { room: 'r' }).start().stop()
    new CollabClient(editor, transport, { room: 'r', clientKey: 'mine' }).start().stop()
    const [k1, k2, k3, k4] = keys()
    expect(k1).toMatch(/^\w{24}$/)
    expect(k2).toBe(k1)
    expect(k3).not.toBe(k1)
    expect(k4).toBe('mine')
  })
})

describe('the id of a client that spoke before its hello', () => {
  it('is still reserved for it after it leaves (a reconnect flushes its queue before it greets the room)', async () => {
    const port = 20001
    const server = startServer({ port, log: () => {}, idClaimMs: 30_000 })
    await tick(80)
    const first = await open(port, 'r')
    // What a reconnecting transport sends as the socket opens: queued presence, then (as "online" is announced) the hello.
    first.send(presence('H', 'H'))
    first.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'secret-key' })
    await tick(100)
    first.close()
    await first.closed
    await tick(60)
    const thief = await open(port, 'r')
    thief.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'not-the-key' })
    expect(await thief.closed).toBe(4009)
    // The client itself gets its id back.
    const again = await open(port, 'r')
    again.send({ t: 'hello', from: 'H', room: 'r', v: 2, key: 'secret-key' })
    await tick(100)
    expect(again.got.some((m) => m.t === 'state')).toBe(true)
    again.close()
    await server.close()
  })
})
