import { createHash } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
/** Most pieces one message may arrive in: a peer sending millions of empty or one-byte fragments would otherwise cost far more memory than bytes. */
const MAX_FRAGMENTS = 65_536

/** The longest delay `setTimeout` keeps (about 24.8 days): a longer one, or `Infinity`, fires after 1 ms instead. */
export const MAX_TIMER_MS = 2 ** 31 - 1
export const timerDelay = (ms: number): number => Math.min(ms, MAX_TIMER_MS)

/** Status codes an endpoint may put in a close frame (RFC 6455 section 7.4): 1005, 1006 and 1015 are for local use only. */
const validCloseCode = (c: number) => (c >= 1000 && c <= 1014 && c !== 1004 && c !== 1005 && c !== 1006) || (c >= 3000 && c <= 4999)

export interface LiteSocket {
  readonly readyState: 0 | 1 | 2 | 3
  send(data: string): void
  /** One text message given as pieces of UTF-8, which are written as they are: a big piece sent to many sockets is never copied. */
  sendParts(parts: Buffer[]): void
  close(code?: number, reason?: string): void
  on(event: 'message', fn: (data: string) => void): void
  on(event: 'close', fn: () => void): void
  /** Ping now and drop the connection unless the peer answers within `timeoutMs` (finds a half-open socket early). */
  probe?(timeoutMs: number): void
}

/** One frame (server to client, so unmasked) as bytes. */
function encodeFrame(opcode: number, payload: Buffer): Buffer {
  return Buffer.concat([frameHead(opcode, payload.length), payload])
}

/** The bytes in front of a payload of `len` bytes. */
function frameHead(opcode: number, len: number): Buffer {
  const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | opcode
  if (len < 126) head[1] = len
  else if (len < 65536) {
    head[1] = 126
    head.writeUInt16BE(len, 2)
  } else {
    head[1] = 127
    head.writeBigUInt64BE(BigInt(len), 2)
  }
  return head
}

function isUtf8(b: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b)
    return true
  } catch {
    return false
  }
}

/**
 * Minimal, dependency-free WebSocket server (RFC 6455): text frames, fragmentation, ping/pong,
 * close handshake, payload limits. Enough for CanvasFlow sync; no extensions/compression.
 */
export function attachWebSocketServer(http: Server, onConnection: (ws: LiteSocket, req: IncomingMessage) => void, opts: { maxPayload?: number; pingInterval?: number; closeTimeoutMs?: number; allowedOrigins?: string[] } = {}) {
  const maxPayload = opts.maxPayload ?? 32 * 1024 * 1024
  const closeTimeoutMs = timerDelay(opts.closeTimeoutMs ?? 3000)
  const pingInterval = timerDelay(opts.pingInterval ?? 30_000)
  const sockets = new Set<Duplex>()
  // What one turn of the event loop writes to a socket leaves in one system call, not one per message: a busy room's traffic comes in
  // bursts (many clients' messages are read in the same turn), and those calls are most of what a relay costs.
  const corked = new Set<Duplex>()
  let flushing = false
  // A relay sends one message to every client in a room in a row: it is encoded once, not once per client. Only the current turn
  // shares it, so nothing big is kept alive.
  let sharedText: string | null = null
  let sharedFrame: Buffer | null = null
  const flush = () => {
    flushing = false
    sharedText = sharedFrame = null
    for (const s of corked) s.uncork()
    corked.clear()
  }
  const flushSoon = () => {
    if (!flushing) setImmediate(flush)
    flushing = true
  }
  const textFrame = (data: string): Buffer => {
    if (data !== sharedText || !sharedFrame) {
      sharedText = data
      sharedFrame = encodeFrame(0x1, Buffer.from(data, 'utf8'))
      flushSoon()
    }
    return sharedFrame
  }
  const allowed = opts.allowedOrigins ? new Set(opts.allowedOrigins.map((o) => o.toLowerCase().replace(/\/+$/, '')).filter((o) => o)) : null

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // After 'upgrade' the http server no longer listens for socket errors: a client that resets the connection would otherwise
    // raise an unhandled 'error' and take the process down.
    socket.on('error', () => socket.destroy())
    // Known from here on, refused or not: `close()` must not wait for a socket nobody tracks.
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    /** Answer a handshake with an HTTP error. A client that then never hangs up would keep its socket (and `close()`) waiting forever. */
    const refuse = (response: string) => {
      socket.end(response)
      setTimeout(() => socket.destroy(), closeTimeoutMs).unref?.()
    }
    // Origin allow-list (browsers always send the page's origin; a missing one is a non-browser client): refuse before upgrading.
    if (allowed && !allowed.has(String(req.headers.origin ?? '').toLowerCase().replace(/\/+$/, ''))) {
      refuse('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const key = req.headers['sec-websocket-key']
    // RFC 6455 4.2.1: a GET with `Upgrade: websocket`, `Connection: Upgrade` and a key that is 16 random bytes in base64.
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' || !/(^|,)\s*upgrade\s*(,|$)/i.test(req.headers.connection ?? '') || typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
      refuse('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    if (req.headers['sec-websocket-version'] !== '13') {
      refuse('HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\n\r\n')
      return
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)

    let state: 0 | 1 | 2 | 3 = 1
    // Incoming bytes wait in a list until a whole frame can be there, so a big message in small chunks is not re-copied per chunk.
    let chunks: Buffer[] = []
    let have = 0
    let need = 2
    let fragments: Buffer[] = []
    let fragmentBytes = 0
    let fragmentCount = 0
    /** Opcode of the message being reassembled (0 = none). */
    let fragmentOpcode = 0
    const messageFns: ((d: string) => void)[] = []
    const closeFns: (() => void)[] = []
    /** Frames received so far: the proof of life that the ping and `probe` both judge by, each against its own mark. */
    let heard = 0
    /** `heard` when the pinger last pinged (-1: not yet). */
    let pingMark = -1
    let closeTimer: ReturnType<typeof setTimeout> | null = null
    let probeTimer: ReturnType<typeof setTimeout> | null = null
    let backlogTimer: ReturnType<typeof setTimeout> | null = null

    // A peer that never reads must not make the server hold its backlog forever. What is queued is not what the peer fails to
    // read: a burst of messages in one turn of the event loop sits in `writableLength` until the kernel takes it, which a healthy
    // peer lets it do within moments. So passing twice maxPayload starts a clock (`closeTimeoutMs`) that the socket stops by
    // draining; only one that has not emptied its queue by then is dropped. A backlog far past it is dropped at once.
    const backlogLimit = maxPayload * 2
    const backlogHardLimit = maxPayload * 16
    const write = (...parts: Buffer[]) => {
      if (socket.destroyed) return
      if (!corked.has(socket)) {
        corked.add(socket)
        socket.cork()
        flushSoon()
      }
      for (const bytes of parts) socket.write(bytes)
      let queued = socket.writableLength
      if (queued > backlogLimit) {
        // What this turn wrote has not been offered to the peer yet: hand it over before judging what the peer leaves unread.
        socket.uncork()
        corked.delete(socket)
        queued = socket.writableLength
      }
      if (queued > backlogHardLimit) {
        socket.destroy()
        return
      }
      if (queued > backlogLimit && !backlogTimer) {
        backlogTimer = setTimeout(() => {
          backlogTimer = null
          if (socket.writableLength > backlogLimit) socket.destroy()
        }, closeTimeoutMs)
        backlogTimer.unref?.()
      }
    }
    const frame = (opcode: number, payload: Buffer) => write(encodeFrame(opcode, payload))

    /** After a close frame (sent or received) the peer has this long to hang up; then the socket is destroyed. */
    const armCloseTimer = () => {
      if (closeTimer) return
      closeTimer = setTimeout(() => socket.destroy(), closeTimeoutMs)
      closeTimer.unref?.()
    }

    const finish = () => {
      if (state === 3) return
      state = 3
      sockets.delete(socket)
      clearInterval(pinger)
      if (closeTimer) clearTimeout(closeTimer)
      if (probeTimer) clearTimeout(probeTimer)
      if (backlogTimer) clearTimeout(backlogTimer)
      for (const fn of closeFns) {
        try {
          fn()
        } catch {
          // Runs inside the socket's 'close' event: a throw here would be an uncaught exception that takes the whole server down.
        }
      }
    }

    const ws: LiteSocket = {
      get readyState() {
        return state
      },
      send(data) {
        if (state === 1) write(textFrame(data))
      },
      sendParts(parts) {
        if (state === 1) write(frameHead(0x1, parts.reduce((n, p) => n + p.length, 0)), ...parts)
      },
      close(code = 1000, reason = '') {
        if (state !== 1) return
        state = 2
        const r = Buffer.from(reason, 'utf8')
        const p = Buffer.alloc(2 + r.length)
        p.writeUInt16BE(code, 0)
        r.copy(p, 2)
        frame(0x8, p)
        socket.end()
        // Whatever the peer keeps sending after this is dropped; if it never hangs up, we do.
        chunks = []
        have = 0
        armCloseTimer()
      },
      probe(timeoutMs) {
        if (state !== 1 || probeTimer) return
        // Judged by its own mark, not a flag the pinger also resets: an answer that arrives in the window counts, whatever the
        // pinger does meanwhile. And while the window is open the pinger does not judge (below).
        const mark = heard
        frame(0x9, Buffer.alloc(0))
        probeTimer = setTimeout(() => {
          probeTimer = null
          if (heard === mark) socket.destroy()
        }, timerDelay(timeoutMs))
        probeTimer.unref?.()
      },
      on(event: 'message' | 'close', fn: (d: string) => void) {
        if (event === 'message') messageFns.push(fn)
        else closeFns.push(fn as () => void)
      },
    }

    const pinger = setInterval(() => {
      // A probe is waiting for its own answer within the time it promised: its verdict is the one that counts.
      if (probeTimer) return
      // Nothing at all since the last ping: the peer is gone.
      if (heard === pingMark) {
        socket.destroy()
        return
      }
      pingMark = heard
      frame(0x9, Buffer.alloc(0))
    }, pingInterval)

    const onData = (chunk: Buffer) => {
      if (state !== 1) return
      chunks.push(chunk)
      have += chunk.length
      if (have < need) return
      let buffer = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
      chunks = []
      need = 2
      while (buffer.length >= 2) {
        const b0 = buffer[0]!
        const b1 = buffer[1]!
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2
        if (b0 & 0x70) return ws.close(1002, 'reserved bits')
        if (len === 126) {
          if (buffer.length < 4) break
          len = buffer.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buffer.length < 10) break
          const big = buffer.readBigUInt64BE(2)
          if (big > BigInt(maxPayload)) return ws.close(1009, 'too big')
          len = Number(big)
          offset = 10
        }
        if (len > maxPayload) return ws.close(1009, 'too big')
        // Control frames are never fragmented and carry at most 125 bytes.
        if (opcode >= 0x8 && (!fin || len > 125)) return ws.close(1002, 'bad control frame')
        // Clients must mask.
        if (!masked) return ws.close(1002, 'unmasked')
        if (buffer.length < offset + 4 + len) {
          need = offset + 4 + len
          break
        }
        const mask = buffer.subarray(offset, offset + 4)
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + len))
        for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!
        buffer = buffer.subarray(offset + 4 + len)
        heard++

        switch (opcode) {
          case 0x0: // continuation
          case 0x1: // text
          case 0x2: {
            // binary (treated as utf8)
            if (opcode === 0x0 ? !fragmentOpcode : fragmentOpcode) return ws.close(1002, 'bad fragment order')
            if (opcode !== 0x0) fragmentOpcode = opcode
            // An empty piece adds nothing to keep; it still counts toward the limit on pieces.
            if (payload.length) fragments.push(payload)
            fragmentBytes += payload.length
            if (fragmentBytes > maxPayload) return ws.close(1009, 'too big')
            if (++fragmentCount > MAX_FRAGMENTS) return ws.close(1009, 'too many fragments')
            if (fin) {
              const whole = fragments.length === 1 ? fragments[0]! : Buffer.concat(fragments)
              let data: string
              try {
                // Text frames must be valid UTF-8 (RFC 6455); binary frames are read as UTF-8 text on a best-effort basis.
                data = fragmentOpcode === 0x1 ? new TextDecoder('utf-8', { fatal: true }).decode(whole) : whole.toString('utf8')
              } catch {
                return ws.close(1007, 'invalid utf-8')
              }
              fragments = []
              fragmentBytes = 0
              fragmentCount = 0
              fragmentOpcode = 0
              try {
                for (const fn of messageFns) fn(data)
              } catch {
                // A bug in a handler must not become an uncaught exception that takes the whole server down: drop this connection.
                return ws.close(1011, 'internal error')
              }
              // A handler may have closed the socket.
              if (state !== 1) return
            }
            break
          }
          case 0x8:
            if (state === 1) {
              state = 2
              // The body is empty, or a status code and a UTF-8 reason (RFC 6455 section 5.5.1): anything else is answered with an error code.
              let answer = payload.subarray(0, 2)
              let bad = 0
              if (payload.length === 1) bad = 1002
              else if (payload.length >= 2) {
                if (!validCloseCode(payload.readUInt16BE(0))) bad = 1002
                else if (payload.length > 2 && !isUtf8(payload.subarray(2))) bad = 1007
              }
              if (bad) {
                answer = Buffer.alloc(2)
                answer.writeUInt16BE(bad, 0)
              }
              frame(0x8, answer)
            }
            socket.end()
            // A peer that sent a close frame and then went quiet without hanging up (half-open) must not linger.
            chunks = []
            have = 0
            armCloseTimer()
            return
          case 0x9:
            frame(0xa, payload)
            break
          case 0xa:
            break
          default:
            // Reserved opcodes (0x3-0x7, 0xB-0xF) are a protocol violation (RFC 6455 section 5.2).
            return ws.close(1002, 'unknown opcode')
        }
      }
      if (buffer.length) {
        chunks = [buffer]
        have = buffer.length
        need = Math.max(need, buffer.length + 1)
      } else have = 0
    }

    socket.on('data', onData)
    // The queue emptied: whatever clock the backlog started is over.
    socket.on('drain', () => {
      if (backlogTimer) clearTimeout(backlogTimer)
      backlogTimer = null
    })
    // The http server keeps sockets half-open: a peer that vanished with a bare FIN would otherwise stay "connected" until the ping gives up.
    socket.on('end', () => socket.end())
    socket.on('close', finish)
    socket.on('error', finish)
    try {
      onConnection(ws, req)
    } catch {
      // Likewise: a handler that throws while a connection opens costs that connection, not the process.
      ws.close(1011, 'internal error')
    }
    // Bytes that rode in with the upgrade request belong to the connection too.
    if (head?.length) onData(head)
  })

  return {
    close() {
      flush()
      for (const s of sockets) s.destroy()
      sockets.clear()
    },
  }
}
