import type { Message, Transport, TransportStatus } from './protocol'

abstract class BaseTransport implements Transport {
  protected messageFns = new Set<(m: Message) => void>()
  protected statusFns = new Set<(s: TransportStatus) => void>()
  status: TransportStatus = 'offline'

  abstract send(msg: Message): void
  abstract connect(): void
  abstract disconnect(): void

  onMessage(fn: (m: Message) => void) {
    this.messageFns.add(fn)
    return () => this.messageFns.delete(fn)
  }

  onStatus(fn: (s: TransportStatus) => void) {
    this.statusFns.add(fn)
    return () => this.statusFns.delete(fn)
  }

  protected setStatus(s: TransportStatus) {
    if (s === this.status) return
    this.status = s
    for (const fn of this.statusFns) fn(s)
  }

  protected deliver(m: Message) {
    for (const fn of this.messageFns) fn(m)
  }
}

/** Same-device collaboration between tabs/windows (no server). */
export class BroadcastChannelTransport extends BaseTransport {
  private channel: BroadcastChannel | null = null
  constructor(private room: string) {
    super()
  }
  connect() {
    if (this.channel) return
    this.channel = new BroadcastChannel(`canvasflow:${this.room}`)
    this.channel.onmessage = (e) => this.deliver(e.data as Message)
    this.setStatus('online')
  }
  send(msg: Message) {
    this.channel?.postMessage(msg)
  }
  disconnect() {
    this.channel?.close()
    this.channel = null
    this.setStatus('offline')
  }
}

/** Most ops a transport keeps waiting for a connection (about 5 MB). */
const MAX_QUEUED_OPS = 50_000

export interface WebSocketTransportOptions {
  /**
   * Cap on the wait before a reconnect attempt (ms, default 10 000). The wait doubles from 500 ms up to this cap, then a random
   * factor from 0.75 to 1.25 spreads clients out, so one wait can be up to a quarter longer than the cap.
   */
  maxDelay?: number
  /**
   * How long (ms) a connection attempt may take to open before it is abandoned and retried with the usual backoff
   * (default 10 000). Without it a handshake that hangs (a dropped SYN, a stalled proxy) would wait forever, because
   * the browser reports no error. `0` or `Infinity` waits indefinitely.
   */
  connectTimeoutMs?: number
  /** Custom WebSocket constructor (default: the global one). Use it where there is none (older Node) or to pass headers. */
  WebSocket?: typeof WebSocket
}

/**
 * WebSocket transport with exponential-backoff reconnect and an offline queue: edits made while
 * disconnected are sent (and merged) when the connection comes back.
 */
export class WebSocketTransport extends BaseTransport {
  private ws: WebSocket | null = null
  private queue: Message[] = []
  private attempts = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = true

  constructor(
    private url: string,
    private opts: WebSocketTransportOptions = {},
  ) {
    super()
  }

  connect() {
    this.closed = false
    // Already connecting, open or waiting to retry: one socket at a time.
    if (this.ws || this.timer) return
    this.open()
  }

  private open() {
    this.timer = null
    const WS = this.opts.WebSocket ?? globalThis.WebSocket
    if (!WS) throw new Error('[canvasflow] WebSocket is not available')
    this.setStatus('connecting')
    let ws: WebSocket
    try {
      ws = new WS(this.url)
    } catch {
      // A bad URL or a blocked scheme: back off like a dropped connection instead of throwing.
      this.setStatus('offline')
      if (!this.closed) this.timer = setTimeout(() => this.open(), this.nextDelay())
      return
    }
    this.ws = ws
    let openedAt = 0
    const timeoutMs = this.opts.connectTimeoutMs ?? 10_000
    let connectTimer: ReturnType<typeof setTimeout> | null = null
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      connectTimer = setTimeout(() => {
        connectTimer = null
        if (this.ws !== ws || ws.readyState === 1) return
        // Let this socket go (its late events are ignored) and back off like a dropped connection.
        this.ws = null
        this.setStatus('offline')
        try {
          ws.close()
        } catch {
          // Closing a socket that never opened may throw on some runtimes; it is abandoned either way.
        }
        // A status listener may have called `connect()` already; a second attempt would orphan its socket.
        if (!this.closed && !this.ws && !this.timer) this.timer = setTimeout(() => this.open(), this.nextDelay())
      }, timeoutMs)
    }
    ws.onopen = () => {
      if (this.ws !== ws) return
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = null
      openedAt = Date.now()
      // Flush queued messages (presence except the latest is pointless).
      const q = this.queue.splice(0)
      const lastPresence = [...q].reverse().find((m) => m.t === 'presence')
      // Consecutive edits from one client travel as one message: the server rate-limits messages, and a long offline
      // queue would otherwise arrive as thousands of them at once.
      type Ops = Extract<Message, { t: 'ops' }>
      const out: Message[] = []
      let last: Ops | null = null
      for (const m of q) {
        if (m.t === 'presence' && m !== lastPresence) continue
        if (m.t === 'ops' && last && last.from === m.from && last.ops.length < 2000) {
          last.ops = last.ops.concat(m.ops)
          continue
        }
        // Copy before merging into it, so the caller's queued message is left alone.
        last = m.t === 'ops' ? { ...m } : null
        out.push(last ?? m)
      }
      for (const m of out) ws.send(JSON.stringify(m))
      // Only now: a listener that greets the room on "online" must come after the older messages, or its fresh presence would be
      // overwritten by a stale queued one.
      this.setStatus('online')
    }
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      try {
        this.deliver(JSON.parse(String(e.data)) as Message)
      } catch {
        // Ignore malformed frames.
      }
    }
    ws.onclose = () => {
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = null
      // A socket we already let go of (disconnect, or replaced) reports its close late: that is not news.
      if (this.ws !== ws) return
      this.ws = null
      this.setStatus('offline')
      if (this.closed) return
      // Only a connection that held for a while resets the backoff; a server that accepts and drops
      // at once would otherwise be hammered every half second.
      if (openedAt && Date.now() - openedAt > 5000) this.attempts = 0
      if (!this.ws && !this.timer) this.timer = setTimeout(() => this.open(), this.nextDelay())
    }
    // Some runtimes (Node's built-in WebSocket) fire `error` again, synchronously, from `close()` on a socket that is
    // still connecting; handle the first one only, or the two would recurse until the stack overflows.
    ws.onerror = () => {
      ws.onerror = null
      try {
        ws.close()
      } catch {
        // Already closing or never opened: the close event (or the connect timeout) takes it from here.
      }
    }
  }

  private nextDelay() {
    return Math.min(this.opts.maxDelay ?? 10_000, 500 * 2 ** Math.min(this.attempts++, 16)) * (0.75 + Math.random() * 0.5)
  }

  send(msg: Message) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg))
    else {
      // Keep ops & the latest state; drop what is stale by the time we are back: presence, goodbyes (they would
      // make peers forget us right after we return) and greetings (the client says hello again once online).
      if (msg.t === 'bye' || msg.t === 'hello') return
      // A reply to a hello is for a peer that will ask again; it must not push out our own latest presence either.
      if (msg.t === 'presence' && msg.to) return
      if (msg.t === 'presence') this.queue = this.queue.filter((m) => m.t !== 'presence')
      // A full state holds everything an earlier one did; a directed reply is for a peer that will ask again.
      if (msg.t === 'state') {
        if (msg.to) return
        this.queue = this.queue.filter((m) => m.t !== 'state' || m.to)
      }
      this.queue.push(msg)
      if (this.queue.length > 5000) this.queue.splice(0, this.queue.length - 5000)
      // The queue is a head start, not the only copy: a client that edited while offline sends its whole replica when it greets the room
      // again. So memory is bounded by the edits waiting (a long drag of a big selection is thousands of ops a second), oldest first.
      if (msg.t === 'ops') {
        let ops = 0
        for (const m of this.queue) if (m.t === 'ops') ops += m.ops.length
        for (let i = 0; ops > MAX_QUEUED_OPS && i < this.queue.length - 1; ) {
          const m = this.queue[i]!
          if (m.t !== 'ops') i++
          else {
            ops -= m.ops.length
            this.queue.splice(i, 1)
          }
        }
      }
    }
  }

  disconnect() {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const ws = this.ws
    this.ws = null
    ws?.close()
    this.setStatus('offline')
  }
}

/** In-memory pair of transports (tests, demos, workers). */
export function createMemoryTransportPair(): [Transport, Transport] {
  class Mem extends BaseTransport {
    peer!: Mem
    connect() {
      this.setStatus('online')
    }
    disconnect() {
      this.setStatus('offline')
    }
    send(msg: Message) {
      if (this.status !== 'online' || this.peer.status !== 'online') return
      const copy = JSON.parse(JSON.stringify(msg)) as Message
      queueMicrotask(() => this.peer.deliver(copy))
    }
  }
  const a = new Mem()
  const b = new Mem()
  a.peer = b
  b.peer = a
  return [a, b]
}

/**
 * Two transports as one: a durable `store` (it keeps the document, for example `ConvexTransport`) and a `live` relay
 * (a WebSocket hub that only forwards). Edits go to both, so peers see them at socket speed while the store keeps them;
 * cursors and selections go to the live relay alone while it is up, and fall back to the store when it is not. Full
 * states and greetings stay on the store, which owns the document. The status is the store's: the board is online when
 * its edits are being saved.
 */
export class RelayTransport implements Transport {
  private offs: (() => void)[] = []
  private messageFns = new Set<(m: Message) => void>()
  private storePresenceAt = 0

  constructor(
    readonly store: Transport,
    readonly live: Transport,
    private opts: {
      /**
       * While the relay is up, the store still hears our presence this often (ms), so peers that only reach the store
       * keep seeing us and the store does not time us out. Default 10 000.
       */
      storePresenceInterval?: number
    } = {},
  ) {}

  get status(): TransportStatus {
    return this.store.status
  }

  connect() {
    if (!this.offs.length) {
      const deliver = (m: Message) => {
        for (const fn of this.messageFns) fn(m)
      }
      this.offs.push(this.store.onMessage(deliver), this.live.onMessage(deliver))
    }
    this.store.connect()
    this.live.connect()
  }

  disconnect() {
    for (const off of this.offs.splice(0)) off()
    this.store.disconnect()
    this.live.disconnect()
  }

  send(msg: Message) {
    const live = this.live.status === 'online'
    switch (msg.t) {
      case 'presence': {
        const now = Date.now()
        if (!live || now - this.storePresenceAt >= (this.opts.storePresenceInterval ?? 10_000)) {
          this.storePresenceAt = now
          this.store.send(msg)
        }
        if (live) this.live.send(msg)
        break
      }
      case 'ops':
      case 'bye':
        this.store.send(msg)
        if (live) this.live.send(msg)
        break
      case 'hello':
        this.store.send(msg)
        // Peers on the relay learn about us at once; the full state still comes from the store.
        // Keep the version: without `v` the relay's peers would take us for a protocol v1 client.
        if (live && msg.presence) this.live.send({ t: 'presence', from: msg.from, presence: msg.presence, v: msg.v })
        break
      default:
        this.store.send(msg)
    }
  }

  onMessage(fn: (m: Message) => void) {
    this.messageFns.add(fn)
    return () => this.messageFns.delete(fn)
  }

  onStatus(fn: (s: TransportStatus) => void) {
    return this.store.onStatus(fn)
  }
}
