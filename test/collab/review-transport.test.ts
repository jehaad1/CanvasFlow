import { describe, expect, it, vi } from 'vitest'
import { SyncDoc, type SyncOp } from '../../src/core/index'
import type { Message } from '../../src/collab/protocol'
import { WebSocketTransport } from '../../src/collab/transports'

const queueOf = (t: WebSocketTransport) => (t as unknown as { queue: Message[] }).queue

const opsMessage = (from: string, n: number, tag: number): Message => {
  const doc = new SyncDoc(from)
  const added: Record<string, never> = {}
  for (let i = 0; i < n; i++) (added as Record<string, unknown>)[`s:${tag}:${i}`] = { id: `s:${tag}:${i}`, typeName: 'shape', x: i }
  return { t: 'ops', from, ops: doc.fromLocalDiff({ added, updated: {}, removed: {} }) as SyncOp[] }
}

describe('WebSocketTransport offline queue', () => {
  it('keeps the edits waiting within a bound of ops (newest first to stay), not only of messages', () => {
    const t = new WebSocketTransport('ws://127.0.0.1:1/never')
    const presence = { t: 'presence', from: 'A', presence: {} } as unknown as Message
    t.send(presence)
    for (let i = 0; i < 200; i++) t.send(opsMessage('A', 1000, i))
    const q = queueOf(t)
    const ops = q.reduce((n, m) => n + (m.t === 'ops' ? m.ops.length : 0), 0)
    expect(ops).toBeLessThanOrEqual(50_000)
    expect(ops).toBeGreaterThanOrEqual(49_000)
    // The newest edits are the ones that stay, in order; the presence waiting is untouched.
    const last = q.filter((m) => m.t === 'ops').at(-1) as Extract<Message, { t: 'ops' }>
    expect(JSON.stringify(last.ops[0])).toContain('s:199:')
    expect(q.filter((m) => m.t === 'presence')).toHaveLength(1)
  })

  it('keeps one huge batch whole: it is the newest edit there is', () => {
    const t = new WebSocketTransport('ws://127.0.0.1:1/never')
    t.send(opsMessage('A', 70_000, 0))
    expect(queueOf(t)).toHaveLength(1)
    t.send(opsMessage('A', 10, 1))
    expect(queueOf(t)).toHaveLength(1)
    expect((queueOf(t)[0] as Extract<Message, { t: 'ops' }>).ops).toHaveLength(10)
  })

  it('a few edits are all kept', () => {
    const t = new WebSocketTransport('ws://127.0.0.1:1/never')
    for (let i = 0; i < 30; i++) t.send(opsMessage('A', 100, i))
    expect(queueOf(t)).toHaveLength(30)
  })
})

describe('WebSocketTransport error handling', () => {
  // Node's built-in WebSocket (undici) fires `error` synchronously from `close()` while still connecting.
  class SyncErrorWS {
    static instances: SyncErrorWS[] = []
    readyState = 0
    closeCalls = 0
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onerror: (() => void) | null = null
    constructor(public url: string) {
      SyncErrorWS.instances.push(this)
    }
    send() {}
    close() {
      this.closeCalls++
      if (this.closeCalls > 50) throw new RangeError('Maximum call stack size exceeded')
      if (this.readyState === 0) this.onerror?.()
    }
  }

  it('an error while connecting closes the socket once instead of recursing', () => {
    SyncErrorWS.instances = []
    const t = new WebSocketTransport('ws://x', { WebSocket: SyncErrorWS as never, connectTimeoutMs: 0 })
    t.connect()
    const ws = SyncErrorWS.instances[0]!
    expect(() => ws.onerror?.()).not.toThrow()
    expect(ws.closeCalls).toBeLessThanOrEqual(2)
    t.disconnect()
  })

  it('a connect timeout closes a hanging socket once instead of recursing', () => {
    vi.useFakeTimers()
    try {
      SyncErrorWS.instances = []
      const t = new WebSocketTransport('ws://x', { WebSocket: SyncErrorWS as never, connectTimeoutMs: 5 })
      t.connect()
      expect(() => vi.advanceTimersByTime(5)).not.toThrow()
      expect(SyncErrorWS.instances[0]!.closeCalls).toBeLessThanOrEqual(2)
      t.disconnect()
    } finally {
      vi.useRealTimers()
    }
  })
})
