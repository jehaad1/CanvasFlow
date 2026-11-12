/**
 * The bundled WebSocket server against a raw TCP client: fragmentation, control frames, the close handshake and length encodings.
 */
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachWebSocketServer, type LiteSocket } from '../../src/collab/ws-lite'

let nextPort = 19800
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Frame {
  fin: boolean
  opcode: number
  payload: Buffer
}

interface Raw {
  sock: Socket
  frames: Frame[]
  ended: Promise<void>
  send(opcode: number, payload?: Buffer, fin?: boolean): void
  /** Wait for the next frame with this opcode. */
  next(opcode: number, timeout?: number): Promise<Frame>
}

function mask(payload: Buffer): { key: Buffer; body: Buffer } {
  const key = randomBytes(4)
  const body = Buffer.from(payload)
  for (let i = 0; i < body.length; i++) body[i]! ^= key[i & 3]!
  return { key, body }
}

function encode(opcode: number, payload: Buffer, fin: boolean): Buffer {
  const len = payload.length
  const head = len < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len]) : len < 65536 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 255]) : Buffer.alloc(10)
  if (len >= 65536) {
    head[0] = (fin ? 0x80 : 0) | opcode
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(len), 2)
  }
  const { key, body } = mask(payload)
  return Buffer.concat([head, key, body])
}

function rawClient(port: number, path = '/r'): Promise<Raw> {
  return new Promise((resolve) => {
    const sock = netConnect(port, '127.0.0.1')
    const frames: Frame[] = []
    let buf = Buffer.alloc(0)
    let upgraded = false
    const waiters: (() => void)[] = []
    const ended = new Promise<void>((r) => sock.on('close', () => r()))
    sock.on('error', () => {})
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d as Buffer])
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n')
        if (end < 0) return
        upgraded = true
        buf = buf.subarray(end + 4)
        resolve(raw)
      }
      for (;;) {
        if (buf.length < 2) break
        let len = buf[1]! & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) break
          len = buf.readUInt16BE(2)
          off = 4
        } else if (len === 127) {
          if (buf.length < 10) break
          len = Number(buf.readBigUInt64BE(2))
          off = 10
        }
        if (buf.length < off + len) break
        frames.push({ fin: (buf[0]! & 0x80) !== 0, opcode: buf[0]! & 0x0f, payload: Buffer.from(buf.subarray(off, off + len)) })
        buf = buf.subarray(off + len)
      }
      for (const w of waiters.splice(0)) w()
    })
    const raw: Raw = {
      sock,
      frames,
      ended,
      send: (opcode, payload = Buffer.alloc(0), fin = true) => void sock.write(encode(opcode, payload, fin)),
      next: (opcode, timeout = 3000) =>
        new Promise<Frame>((res, rej) => {
          const t = setTimeout(() => rej(new Error(`no frame with opcode ${opcode} (got ${frames.map((f) => f.opcode)})`)), timeout)
          const look = () => {
            const i = frames.findIndex((f) => f.opcode === opcode)
            if (i >= 0) {
              clearTimeout(t)
              res(frames.splice(i, 1)[0]!)
            } else waiters.push(look)
          }
          look()
        }),
    }
    sock.on('connect', () => {
      sock.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    })
  })
}

const open: { http: Server; raws: Raw[] }[] = []
afterEach(() => {
  for (const o of open.splice(0)) {
    for (const r of o.raws) r.sock.destroy()
    o.http.closeAllConnections?.()
    o.http.close()
  }
})

/** A server that echoes every message back; `got` lists what it received. */
async function echoServer(opts: Parameters<typeof attachWebSocketServer>[2] = {}, onConnection?: (ws: LiteSocket) => void) {
  const port = nextPort++
  const http = createServer()
  const got: string[] = []
  attachWebSocketServer(
    http,
    (ws) => {
      onConnection?.(ws)
      ws.on('message', (m) => {
        got.push(m)
        ws.send(m)
      })
    },
    opts,
  )
  await new Promise<void>((r) => http.listen(port, '127.0.0.1', r))
  const entry = { http, raws: [] as Raw[] }
  open.push(entry)
  const client = async () => {
    const c = await rawClient(port)
    entry.raws.push(c)
    return c
  }
  return { port, got, client }
}

const closeCode = (f: Frame) => (f.payload.length >= 2 ? f.payload.readUInt16BE(0) : null)

describe('ws-lite: fragments', () => {
  it('reassembles a message sent in many pieces with a ping in the middle', async () => {
    const s = await echoServer()
    const c = await s.client()
    const text = JSON.stringify({ a: 'x'.repeat(5000), b: 'é€😀' })
    const bytes = Buffer.from(text)
    const piece = 97
    for (let i = 0; i < bytes.length; i += piece) {
      c.send(i === 0 ? 0x1 : 0x0, bytes.subarray(i, i + piece), i + piece >= bytes.length)
      if (i === piece * 3) c.send(0x9, Buffer.from('hi'))
    }
    expect((await c.next(0xa)).payload.toString()).toBe('hi')
    expect((await c.next(0x1)).payload.toString()).toBe(text)
    expect(s.got).toEqual([text])
  })

  it('a multi-byte character cut between pieces is read whole', async () => {
    const s = await echoServer()
    const c = await s.client()
    const bytes = Buffer.from('a😀b')
    c.send(0x1, bytes.subarray(0, 3), false)
    c.send(0x0, bytes.subarray(3), true)
    expect((await c.next(0x1)).payload.toString()).toBe('a😀b')
  })

  it('closes with 1009 a message that arrives in an absurd number of pieces (empty ones included)', async () => {
    const s = await echoServer()
    const c = await s.client()
    c.send(0x1, Buffer.from('x'), false)
    // 70 000 empty continuation frames: 6 bytes each on the wire, but a stored piece each unless the server refuses.
    const piece = encode(0x0, Buffer.alloc(0), false)
    for (let i = 0; i < 70_000; i++) c.sock.write(piece)
    const f = await c.next(0x8, 5000)
    expect(closeCode(f)).toBe(1009)
    expect(s.got).toEqual([])
  })

  it('rejects a continuation with nothing to continue and a new message in the middle of one', async () => {
    const s = await echoServer()
    const a = await s.client()
    a.send(0x0, Buffer.from('x'))
    expect(closeCode(await a.next(0x8))).toBe(1002)
    const b = await s.client()
    b.send(0x1, Buffer.from('x'), false)
    b.send(0x1, Buffer.from('y'))
    expect(closeCode(await b.next(0x8))).toBe(1002)
  })

  it('refuses a text message that is not UTF-8 with 1007', async () => {
    const s = await echoServer()
    const c = await s.client()
    c.send(0x1, Buffer.from([0xff, 0xfe, 0x41]))
    expect(closeCode(await c.next(0x8))).toBe(1007)
  })
})

describe('ws-lite: control frames', () => {
  it('refuses a fragmented or oversized control frame, and an unmasked frame', async () => {
    const s = await echoServer()
    const a = await s.client()
    a.send(0x9, Buffer.from('p'), false)
    expect(closeCode(await a.next(0x8))).toBe(1002)
    const b = await s.client()
    b.send(0x9, Buffer.alloc(126))
    expect(closeCode(await b.next(0x8))).toBe(1002)
    const c = await s.client()
    c.sock.write(Buffer.from([0x81, 0x01, 0x41]))
    expect(closeCode(await c.next(0x8))).toBe(1002)
  })

  it('echoes a ping body in its pong', async () => {
    const s = await echoServer()
    const c = await s.client()
    c.send(0x9, Buffer.alloc(125, 7))
    expect((await c.next(0xa)).payload).toEqual(Buffer.alloc(125, 7))
  })
})

describe('ws-lite: the close handshake', () => {
  const cases: [string, Buffer, number | null][] = [
    ['an empty body is answered with an empty close', Buffer.alloc(0), null],
    ['a code and a reason is answered with the code', Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('bye')]), 1000],
    ['an application code (4000-4999) is allowed', Buffer.from([0x0f, 0xa0]), 4000],
    ['a one-byte body is a protocol error', Buffer.from([0x03]), 1002],
    ['1005 (never sent on the wire) is a protocol error', Buffer.from([0x03, 0xed]), 1002],
    ['a code below 1000 is a protocol error', Buffer.from([0x03, 0xe7]), 1002],
    ['an unassigned code (1016-2999) is a protocol error', Buffer.from([0x03, 0xf8]), 1002],
    ['a reason that is not UTF-8 is answered with 1007', Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from([0xc3, 0x28])]), 1007],
  ]
  for (const [name, body, expected] of cases) {
    it(name, async () => {
      const s = await echoServer()
      const c = await s.client()
      c.send(0x8, body)
      const f = await c.next(0x8)
      expect(closeCode(f)).toBe(expected)
      if (expected === null) expect(f.payload.length).toBe(0)
      await c.ended
    })
  }

  it('closing from the server sends the code and the reason, then hangs up', async () => {
    const s = await echoServer({}, (ws) => ws.close(4009, 'client id in use'))
    const c = await s.client()
    const f = await c.next(0x8)
    expect(closeCode(f)).toBe(4009)
    expect(f.payload.subarray(2).toString()).toBe('client id in use')
    c.send(0x8, f.payload.subarray(0, 2))
    await c.ended
  })
})

describe('ws-lite: payload length encodings', () => {
  for (const n of [0, 1, 124, 125, 126, 127, 65535, 65536, 65537, 200_000]) {
    it(`a ${n}-byte message is read and echoed unchanged`, async () => {
      const s = await echoServer()
      const c = await s.client()
      const text = 'a'.repeat(n)
      c.send(0x1, Buffer.from(text))
      const f = await c.next(0x1, 5000)
      expect(f.payload.length).toBe(n)
      expect(f.payload.equals(Buffer.from(text))).toBe(true)
      // The server's own header: 7-bit length up to 125, 16-bit up to 65535, else 64-bit.
      expect(s.got[0]!.length).toBe(n)
    })
  }

  it('a frame longer than maxPayload is refused with 1009 before it is read', async () => {
    const s = await echoServer({ maxPayload: 1000 })
    const c = await s.client()
    c.sock.write(Buffer.from([0x81, 0xff, 0, 0, 0, 0, 0, 0, 0x27, 0x10, 1, 2, 3, 4]))
    expect(closeCode(await c.next(0x8))).toBe(1009)
  })

  it('a message that adds up past maxPayload in pieces is refused with 1009', async () => {
    const s = await echoServer({ maxPayload: 1000 })
    const c = await s.client()
    for (let i = 0; i < 12; i++) c.send(i === 0 ? 0x1 : 0x0, Buffer.alloc(100, 0x61), false)
    expect(closeCode(await c.next(0x8))).toBe(1009)
  })
})

describe('ws-lite: handlers that throw', () => {
  it('an onConnection that throws closes that connection with 1011 and the server carries on', async () => {
    let n = 0
    const s = await echoServer({}, () => {
      if (n++ === 0) throw new Error('boom')
    })
    const a = await s.client()
    expect(closeCode(await a.next(0x8))).toBe(1011)
    const b = await s.client()
    b.send(0x1, Buffer.from('still here'))
    expect((await b.next(0x1)).payload.toString()).toBe('still here')
  })

  it('a close listener that throws does not take the process down, and the others still run', async () => {
    const closed: string[] = []
    const s = await echoServer({}, (ws) => {
      ws.on('close', () => {
        throw new Error('boom')
      })
      ws.on('close', () => closed.push('second'))
    })
    const c = await s.client()
    c.sock.destroy()
    await wait(100)
    expect(closed).toEqual(['second'])
    const d = await s.client()
    d.send(0x1, Buffer.from('ok'))
    expect((await d.next(0x1)).payload.toString()).toBe('ok')
  })
})

describe('ws-lite: timers', () => {
  it('a ping interval longer than setTimeout can hold is clamped, not run after 1 ms', async () => {
    const delays: number[] = []
    const realInterval = globalThis.setInterval
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      delays.push(ms ?? 0)
      return realInterval(fn as () => void, ms, ...(rest as []))
    }) as typeof setInterval)
    try {
      const s = await echoServer({ pingInterval: 1e12 })
      const c = await s.client()
      c.send(0x1, Buffer.from('x'))
      await c.next(0x1)
    } finally {
      spy.mockRestore()
    }
    expect(delays.length).toBeGreaterThan(0)
    expect(Math.max(...delays)).toBeLessThanOrEqual(2 ** 31 - 1)
  })
})

describe('ws-lite: one message to many sockets', () => {
  it('sends the same big text to every socket intact, and the next big text is not mistaken for it', async () => {
    const port = nextPort++
    const http = createServer()
    const all = new Set<LiteSocket>()
    attachWebSocketServer(http, (ws) => {
      all.add(ws)
      ws.on('message', (m) => {
        const a = `A${'é'.repeat(6000)}`
        const b = `B${'é'.repeat(6000)}`
        for (const s of all) s.send(m === 'go' ? a : m)
        for (const s of all) s.send(b)
        for (const s of all) s.send('small')
      })
      ws.on('close', () => all.delete(ws))
    })
    await new Promise<void>((r) => http.listen(port, '127.0.0.1', r))
    const entry = { http, raws: [] as Raw[] }
    open.push(entry)
    for (let i = 0; i < 3; i++) entry.raws.push(await rawClient(port))
    entry.raws[0]!.send(0x1, Buffer.from('go'))
    for (const c of entry.raws) {
      expect((await c.next(0x1)).payload.toString()).toBe(`A${'é'.repeat(6000)}`)
      expect((await c.next(0x1)).payload.toString()).toBe(`B${'é'.repeat(6000)}`)
      expect((await c.next(0x1)).payload.toString()).toBe('small')
    }
  })
})

describe('ws-lite: a peer that never reads', () => {
  it('is dropped once its backlog passes twice maxPayload, and the others keep being served', async () => {
    const port = nextPort++
    const http = createServer()
    const all = new Set<LiteSocket>()
    const closes: number[] = []
    attachWebSocketServer(
      http,
      (ws) => {
        all.add(ws)
        ws.on('message', (m) => {
          if (m !== 'flood') return
          const big = 'x'.repeat(60_000)
          // One message per turn of the event loop, as a relay does: a healthy reader drains between them.
          let i = 0
          const next = () => {
            for (const s of all) s.send(big)
            if (++i < 600) setImmediate(next)
          }
          next()
        })
        ws.on('close', () => {
          all.delete(ws)
          closes.push(all.size)
        })
      },
      { maxPayload: 65_536 },
    )
    await new Promise<void>((r) => http.listen(port, '127.0.0.1', r))
    const entry = { http, raws: [] as Raw[] }
    open.push(entry)
    const deaf = await rawClient(port)
    deaf.sock.pause()
    const reader = await rawClient(port)
    entry.raws.push(deaf, reader)
    reader.send(0x1, Buffer.from('flood'))
    // The server hears of the drop at once (the deaf socket cannot say anything: it is paused).
    for (let i = 0; i < 50 && !closes.length; i++) await wait(50)
    expect(closes).toEqual([1])
    // The reader got messages (the flood reached it) and is still connected.
    await reader.next(0x1)
    expect(reader.sock.destroyed).toBe(false)
  })
})
