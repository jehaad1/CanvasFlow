/**
 * ws-lite on a fake socket whose queue the test controls: the backlog bound and the cooperation of the pinger and `probe`.
 */
import { EventEmitter } from 'node:events'
import type { Server } from 'node:http'
import { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachWebSocketServer, type LiteSocket } from '../../src/collab/ws-lite'

const flush = () => new Promise<void>((r) => setImmediate(r))

/** A connection whose writes stay queued (counted in `writableLength`) until the test releases them. */
function connect(opts: { maxPayload?: number; pingInterval?: number; closeTimeoutMs?: number }) {
  const http = new EventEmitter() as unknown as Server
  let ws!: LiteSocket
  attachWebSocketServer(http, (w) => void (ws = w), opts)
  const pending: (() => void)[] = []
  const socket = new Duplex({
    write(_chunk, _enc, cb) {
      pending.push(cb)
    },
    read() {},
  })
  const req = { method: 'GET', url: '/r', headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' } }
  ;(http as unknown as EventEmitter).emit('upgrade', req, socket, Buffer.alloc(0))
  /** The kernel takes everything queued. */
  const release = () => {
    while (pending.length) pending.shift()!()
  }
  release()
  /** A masked pong from the client. */
  const pong = () => socket.push(Buffer.from([0x8a, 0x80, 1, 2, 3, 4]))
  return { ws, socket, release, pong }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ws-lite: the write backlog', () => {
  it('a burst past twice maxPayload in one turn does not kill a socket that then drains', async () => {
    const c = connect({ maxPayload: 1000, closeTimeoutMs: 200 })
    for (let i = 0; i < 5; i++) c.ws.send('x'.repeat(900)) // 4.5 kB queued in one turn, past the 2 kB bound
    expect(c.socket.writableLength).toBeGreaterThan(2000)
    expect(c.socket.destroyed).toBe(false)
    c.release()
    await flush()
    await vi.advanceTimersByTimeAsync(500)
    expect(c.socket.destroyed).toBe(false)
    expect(c.ws.readyState).toBe(1)
  })

  it('a socket that keeps the backlog past the grace period is dropped', async () => {
    const c = connect({ maxPayload: 1000, closeTimeoutMs: 200 })
    for (let i = 0; i < 5; i++) c.ws.send('x'.repeat(900))
    await vi.advanceTimersByTimeAsync(150)
    expect(c.socket.destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(c.socket.destroyed).toBe(true)
  })

  it('a backlog far past the bound is dropped at once', () => {
    const c = connect({ maxPayload: 1000, closeTimeoutMs: 200 })
    for (let i = 0; i < 20; i++) c.ws.send('x'.repeat(900)) // 18 kB, past 16 x maxPayload
    expect(c.socket.destroyed).toBe(true)
  })
})

describe('ws-lite: the pinger and probe', () => {
  it('a probe answered inside its window is not cut down by a pinger tick in the middle of it', async () => {
    const c = connect({ pingInterval: 600 })
    c.ws.probe!(1000)
    await vi.advanceTimersByTimeAsync(500)
    c.pong()
    await flush()
    await vi.advanceTimersByTimeAsync(600) // the pinger ticks at 600 and the probe's window closes at 1000
    expect(c.socket.destroyed).toBe(false)
    // The pinger itself still works: it pings at 1200 and finds no answer by 1800.
    await vi.advanceTimersByTimeAsync(800)
    expect(c.socket.destroyed).toBe(true)
  })

  it('the pinger does not cut a probe\'s window short', async () => {
    const c = connect({ pingInterval: 600 })
    c.ws.probe!(1000)
    await vi.advanceTimersByTimeAsync(700) // the pinger ticks at 600, mid-window
    expect(c.socket.destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(400) // the probe's own deadline passes at 1000 with no answer
    expect(c.socket.destroyed).toBe(true)
  })

  it('a pong that answers the pinger also satisfies a probe started after the ping', async () => {
    const c = connect({ pingInterval: 600 })
    await vi.advanceTimersByTimeAsync(650) // pinger pinged at 600
    c.ws.probe!(1000)
    c.pong()
    await flush()
    await vi.advanceTimersByTimeAsync(1100)
    expect(c.socket.destroyed).toBe(false)
  })
})
