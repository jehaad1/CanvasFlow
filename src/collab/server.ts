import type { SyncDocState } from '../core/index'
import { SyncDoc, toLegacyState } from '../core/index'
import type { Message } from './protocol'
import { PROTOCOL_VERSION, isModernVersion } from './protocol'
import { attachWebSocketServer, timerDelay, type LiteSocket } from './ws-lite'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { mkdirSync, readFileSync, readdirSync, renameSync, existsSync, openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs'
import { join } from 'node:path'

export interface ServerOptions {
  /**
   * Port to listen on, 0 to 65535 (default: the `PORT` environment variable, else 8787; an empty `PORT` counts as unset). `0` picks a
   * free port: read it from the `listening` promise. A port or `PORT` that is not a whole number in range throws at once.
   */
  port?: number
  /**
   * Directory for room snapshots (omit for memory only). One file per room, written atomically; see `roomFileName` for how
   * a room name maps to its file.
   */
  dataDir?: string
  /**
   * Largest single message in bytes (default 32 MB). A bigger frame closes its connection with 1009 ("too big"). Room names
   * are 1 to 128 letters, digits, `_` or `-`; any other URL path is closed with 1008.
   */
  maxPayload?: number
  /** Most rooms held at once; joins that would open another are refused (default 1000). */
  maxRooms?: number
  /** How long an empty memory-only room is kept for someone to come back (default 10 minutes). */
  idleRoomMs?: number
  /**
   * Most clients in one room at once (default 200). A join past it is closed with 1013 ("try again later"); the
   * room keeps working for the clients already in it.
   */
  maxClientsPerRoom?: number
  /**
   * Messages one connection may send per second (default 200). The allowance is a token bucket that holds up to
   * twice this many messages, so a burst (a client flushing its offline queue, a fast drag) passes while a
   * sustained flood does not. A connection that runs dry is closed with 1008 and the reason `rate limit`.
   * `0` or `Infinity` turns the limit off.
   */
  maxMessagesPerSecond?: number
  /**
   * Largest a room's document may grow, measured as its serialized state in bytes (default 64 MB). An `ops` or
   * `state` message that would push the room past it is dropped (not kept, not relayed) and its sender is closed
   * with 1009 ("too big"). Edits that shrink or overwrite never count against it. `Infinity` turns the cap off.
   */
  maxRoomBytes?: number
  /**
   * How long (ms) a connection that has started closing, or has sent a close frame, may keep its socket open before
   * the server destroys it, so half-closed sockets cannot linger (default 3000).
   */
  closeTimeoutMs?: number
  /**
   * Accept or refuse a connection (auth, origin checks). Refused sockets, and a check that throws, close with 1008. Messages the
   * socket sends while the check runs are held and handled once it passes. Return a string to pin the connection to that
   * client id (one your auth issued, the editor's `clientId`): messages from any other id are dropped, and a hello from one
   * closes the socket with 1008. Without it, a client id belongs to the first connection that speaks as it until that
   * connection closes, and for `idClaimMs` after that to a reconnect that says hello with the same key (see `idClaimMs`).
   */
  authorize?: (req: IncomingMessage, room: string) => boolean | string | Promise<boolean | string>
  /**
   * Origins allowed to open a socket (for example `['https://app.example.com']`). When set, a handshake whose `Origin` header
   * is missing or not in the list is refused with HTTP 403 before the upgrade. Browsers always send `Origin`, so this stops
   * other websites from using your server; non-browser clients (no `Origin`) are refused too, so leave it unset for those or
   * use `authorize`. Comparison ignores case and a trailing slash. Default: any origin.
   */
  allowedOrigins?: string[]
  /**
   * Opt-in: forget deleted records this long (ms) after the room first saw them deleted (default: keep them forever). Runs
   * whenever the room is saved, and the age survives a restart. It keeps a busy room's file from growing with every shape ever
   * deleted. Trade-off: a deletion is also what stops a stale copy from coming back, so a client that was offline longer
   * than this and still holds a deleted shape brings it back to life when it reconnects. Pick a TTL longer than anyone is
   * expected to stay offline (weeks, not minutes). Besides on every save, a room that still has clients is compacted on a timer
   * (every quarter of the TTL, at least once a minute), so a room that stays busy does not wait for its last client to leave.
   */
  tombstoneTtlMs?: number
  /**
   * How long (ms) a client id stays reserved for its client after its connection closes (default 30 000). A `CollabClient` says
   * hello with a secret `key`; while the id is reserved, only a hello with the same key gets it back, so a peer cannot take the id
   * of a client whose network dropped and speak as it, or lock it out. After this, the id is free again. An app that keeps a
   * client id across page loads should keep the key with it (`CollabOptions.clientKey`); `0` turns reservations off.
   */
  idClaimMs?: number
  /** Where the server reports what it does (default: `console.log` with a `[canvasflow]` prefix). */
  log?: (msg: string) => void
}

interface Room {
  name: string
  doc: SyncDoc
  clients: Set<LiteSocket>
  dirty: boolean
  saveTimer: ReturnType<typeof setTimeout> | null
  idleTimer: ReturnType<typeof setTimeout> | null
  /** Serialized size of the document when last measured, plus an upper bound on what arrived since. */
  bytes: number
  /** How long the last save took (ms): a room that is slow to write is saved less often. */
  saveMs: number
  /** The client ids each connection has spoken as, so a directed message can find its recipient. */
  ids: Map<LiteSocket, Set<string>>
  /** The connection that owns each client id: the first to speak as it, until it closes. */
  owners: Map<string, LiteSocket>
}

/** A client id reserved for the client that said hello with `key`; `releasedAt` is when its connection closed (null: open). */
interface Claim {
  key: string
  releasedAt: number | null
}

const ROOM_RE = /^[\w-]{1,128}$/
/** Longest claim key the server keeps. */
const MAX_KEY_LENGTH = 128
/** Most reserved ids kept for clients that left (oldest go first); ids of open connections are always kept. */
const MAX_RELEASED_CLAIMS = 10_000
/** Longest client id the server remembers or answers for. */
const MAX_ID_LENGTH = 256
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** Write `text` to `path` and flush it to the disk before returning, so a rename after it cannot publish a file the disk lost. */
function writeDurably(path: string, text: string): void {
  const fd = openSync(path, 'w')
  try {
    writeFileSync(fd, text)
    try {
      fsyncSync(fd)
    } catch {
      // Best effort: a file system that cannot flush (some network and virtual ones) still gets the write.
    }
  } finally {
    closeSync(fd)
  }
}

/** Flush a directory's entries (the rename) to the disk; best effort, and a no-op where directories cannot be opened (Windows). */
function syncDirectory(dir: string): void {
  try {
    const fd = openSync(dir, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    // best effort
  }
}

/**
 * Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, any case) cannot be file names there, with
 * or without an extension, so a server that saves rooms to a directory refuses them as room names.
 */
export function isReservedRoomName(name: string): boolean {
  return RESERVED_RE.test(name)
}

/**
 * The file a room lives in. Room names are case-sensitive but many filesystems (macOS, Windows) are not, so `Room` and
 * `room` would share one file. Each uppercase letter is written as `~` plus its lowercase form (`~` cannot be in a room
 * name, so the encoding never collides). Lowercase names keep their plain file name. File names stop at 255 bytes on common
 * file systems and capitals double a name's length, so a name whose file would pass 200 characters is stored as `~~` and the
 * SHA-1 of the name (`~~` cannot start an encoded name either).
 */
export function roomFileName(name: string): string {
  const file = `${name.replace(/[A-Z]/g, (c) => `~${c.toLowerCase()}`)}.json`
  return file.length <= 200 ? file : `~~${createHash('sha1').update(name).digest('hex')}.json`
}

/**
 * Relay + authority for rooms. Every room keeps a merged replica so late joiners get the full
 * document instantly; snapshots persist to disk. URL: ws://host:port/<room>
 */
export function startServer(opts: ServerOptions = {}) {
  const log = opts.log ?? ((m: string) => console.log(`[canvasflow] ${m}`))
  const envPort = process.env.PORT?.trim()
  const port = opts.port ?? (envPort ? Number(envPort) : 8787)
  // A port that is NaN or out of range would otherwise surface later as a RangeError from inside `listen`.
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`[canvasflow] the port must be a whole number from 0 to 65535 (got ${opts.port !== undefined ? String(opts.port) : `PORT="${envPort}"`})`)
  }
  const rooms = new Map<string, Room>()
  /**
   * A room's document serialized for a hello, kept until the document next changes (a replaced or edited document drops it): a room
   * whose clients all reconnect at once serializes it once, not once per client.
   */
  const snapshots = new WeakMap<SyncDoc, { modern?: Buffer; legacy?: Buffer }>()
  const snapshotOf = (r: Room, modern: boolean): Buffer => {
    let s = snapshots.get(r.doc)
    if (!s) snapshots.set(r.doc, (s = {}))
    // Kept as bytes: every joiner is sent these very ones, instead of a text encoded (and held in its send queue) once each.
    return modern ? (s.modern ??= Buffer.from(JSON.stringify(r.doc.getState()))) : (s.legacy ??= Buffer.from(JSON.stringify(toLegacyState(r.doc.getState()))))
  }
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true })

  // A NaN limit compares false with everything: `maxRoomBytes: NaN` would close every sender, so it means "the default" instead.
  const limit = (v: number | undefined, fallback: number) => (typeof v === 'number' && !Number.isNaN(v) ? v : fallback)
  const maxClients = limit(opts.maxClientsPerRoom, 200)
  const rate = limit(opts.maxMessagesPerSecond, 200)
  const maxRoomBytes = limit(opts.maxRoomBytes, 64 * 1024 * 1024)
  const claimMs = Math.max(0, limit(opts.idClaimMs, 30_000))
  /** Reserved client ids by `room + "\n" + id`, oldest first. Kept apart from rooms, which are dropped when they empty. */
  const claims = new Map<string, Claim>()
  let released = 0
  /** A reservation is checked against the clock when used, so expired ones only cost memory: drop them when there are too many. */
  const release = (k: string, c: Claim) => {
    // Re-inserted, so the map stays in the order clients left.
    claims.delete(k)
    claims.set(k, { key: c.key, releasedAt: Date.now() })
    if (++released <= MAX_RELEASED_CLAIMS) return
    const now = Date.now()
    for (const [k2, c2] of claims) {
      if (c2.releasedAt === null) continue
      if (released <= MAX_RELEASED_CLAIMS && now - c2.releasedAt < claimMs) break
      claims.delete(k2)
      released--
    }
  }
  /** Taking a claim over (or dropping it) that was released. */
  const unrelease = (c: Claim | undefined) => {
    if (c?.releasedAt != null) released--
  }
  const file = (name: string) => join(opts.dataDir!, roomFileName(name))
  /** Files from before names were encoded: the exact room name. Read when the encoded file is missing; never written. */
  const legacyFile = (name: string) => join(opts.dataDir!, `${name}.json`)
  /**
   * Is there a file for exactly this name from before names were encoded? A case-insensitive filesystem (macOS, Windows) answers
   * `existsSync('Room.json')` for `room.json` too, which is another room's snapshot: the directory listing has the exact spelling.
   * Only a name with capitals can have one (a lowercase name has the same file either way), so the directory is listed for those alone:
   * listing it for every new room would let a stream of made-up names make the server read a huge directory again and again.
   */
  const hasLegacyFile = (name: string) => {
    try {
      return readdirSync(opts.dataDir!).includes(`${name}.json`)
    } catch {
      return false
    }
  }
  const getRoom = (name: string): Room => {
    let room = rooms.get(name)
    if (room) return room
    const doc = new SyncDoc(`server:${name}`)
    let loaded = 0
    // A long name's file was written under its plain encoded name before the cap: such a room is read from there once, then saved under the hash.
    const encoded = opts.dataDir ? join(opts.dataDir, `${name.replace(/[A-Z]/g, (c) => `~${c.toLowerCase()}`)}.json`) : ''
    const path = opts.dataDir
      ? existsSync(file(name))
        ? file(name)
        : roomFileName(name).startsWith('~~') && existsSync(encoded)
          ? encoded
          : /[A-Z]/.test(name) && hasLegacyFile(name)
            ? legacyFile(name)
            : undefined
      : undefined
    if (path) {
      try {
        const text = readFileSync(path, 'utf8')
        doc.applyState(JSON.parse(text) as SyncDocState, { trustSeen: true })
        loaded = Buffer.byteLength(text)
      } catch (err) {
        log(`could not load room ${name}: ${(err as Error).message}`)
        // The next save would overwrite the unreadable file with a near-empty room: keep what is there for someone to repair.
        try {
          renameSync(path, `${path}.corrupt-${Date.now()}`)
        } catch {
          // best effort
        }
      }
    }
    room = { name, doc, clients: new Set(), dirty: false, saveTimer: null, idleTimer: null, bytes: loaded, saveMs: 0, ids: new Map(), owners: new Map() }
    rooms.set(name, room)
    return room
  }
  const ttl = opts.tombstoneTtlMs
  const save = (room: Room) => {
    // Forgetting old tombstones counts as a change, so the smaller snapshot is written even if nobody edited.
    if (ttl !== undefined && room.doc.compactTombstones(ttl) > 0) {
      room.dirty = true
      snapshots.delete(room.doc)
    }
    if (!opts.dataDir || !room.dirty) return
    room.dirty = false
    const started = Date.now()
    try {
      // Write beside, then rename: a crash mid-write must not leave half a document where the room is loaded from.
      const target = file(room.name)
      writeDurably(`${target}.tmp`, JSON.stringify(room.doc.getState({ seen: true })))
      renameSync(`${target}.tmp`, target)
      syncDirectory(opts.dataDir)
    } catch (err) {
      log(`could not save room ${room.name}: ${(err as Error).message}`)
      // The edits are still only in memory: keep them marked and try again, rather than waiting for someone to edit.
      scheduleSave(room, 2000)
    }
    room.saveMs = Date.now() - started
  }
  function scheduleSave(room: Room, delay = 1000) {
    room.dirty = true
    if (room.saveTimer) return
    // Every save serializes and writes the whole document, synchronously: under constant edits a big room would spend its time
    // saving. The wait grows with what the last save cost (ten times it, up to 10 s), so saving stays a tenth of the room's time.
    // A small room is saved every second, as before; the final save on close and shutdown does not wait.
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null
      save(room)
      // A room kept in memory because its last save failed has nobody to release it once the retry works.
      if (opts.dataDir && !room.clients.size && !room.dirty && rooms.get(room.name) === room) rooms.delete(room.name)
    }, Math.max(delay, Math.min(10_000, room.saveMs * 10)))
  }

  const http = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(`CanvasFlow collaboration server. Rooms: ${rooms.size}\n`)
  })
  const maxRooms = limit(opts.maxRooms, 1000)
  const wss = attachWebSocketServer(http, (ws: LiteSocket, req: IncomingMessage) => {
    let name: string
    try {
      name = decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\/+/, '')) || 'default'
    } catch {
      name = ''
    }
    if (!ROOM_RE.test(name) || (opts.dataDir && isReservedRoomName(name))) {
      ws.close(1008, 'invalid room')
      return
    }
    // Messages that arrive while the connection is being authorized wait here, so a fast hello is not lost.
    let room: Room | null = null
    let closed = false
    /** The only client id this connection may use, when `authorize` named one. */
    let pinned: string | null = null
    const early: string[] = []
    let earlyBytes = 0
    // Token bucket: refills at `rate` per second, holds two seconds' worth.
    const capacity = rate * 2
    let tokens = capacity
    let refilledAt = Date.now()
    let limited = false
    const earlyLimit = Math.min(opts.maxPayload ?? 32 * 1024 * 1024, 64 * 1024 * 1024)
    // Every id this connection spoke as (a relay client may never say hello), so peers hear when it leaves.
    const clientIds = new Set<string>()
    const broadcast = (raw: string) => {
      if (room) for (const c of room.clients) if (c !== ws && c.readyState === 1) c.send(raw)
    }
    /** To the connection(s) that spoke as `to` and nobody else (an id nobody here has used gets nothing). */
    const direct = (raw: string, to: string) => {
      if (room) for (const c of room.clients) if (c !== ws && c.readyState === 1 && room.ids.get(c)?.has(to)) c.send(raw)
    }
    /**
     * Apply a change to the room unless it would push the document past `maxRoomBytes`. The size is tracked as the last
     * exact measure plus an upper bound for what arrived since (the message length), so the document is serialized only when
     * that bound reaches the cap. Then the change is applied, measured, and rolled back if it really did not fit; the
     * sender is closed with 1009. Returns whether the change was kept.
     */
    const fits = (r: Room, raw: string, apply: () => boolean): boolean => {
      const grow = Buffer.byteLength(raw)
      if (r.bytes + grow <= maxRoomBytes) {
        // A change that turned out to add nothing (a state the room already holds) does not count toward the bound.
        if (apply()) {
          r.bytes += grow
          snapshots.delete(r.doc)
        }
        return true
      }
      // Near the cap every message is measured, with one serialization of the document after the change. What a rollback needs is
      // the document as it was, which is a copy of its records (`getState` shares the immutable values), not a second text of it:
      // text is only the way to learn the size. The size counts the tombstone ages a file keeps, so it is exact for the file
      // and never smaller than what clients are sent.
      const before = r.doc.getState({ seen: true })
      if (!apply()) return true
      snapshots.delete(r.doc)
      const after = Buffer.byteLength(JSON.stringify(r.doc.getState({ seen: true })))
      if (after <= maxRoomBytes) {
        r.bytes = after
        return true
      }
      // Too big: put the document back as it was.
      r.bytes = Buffer.byteLength(JSON.stringify(before))
      const restored = new SyncDoc(`server:${name}`)
      restored.applyState(before, { trustSeen: true })
      r.doc = restored
      log(`room ${name} would pass ${maxRoomBytes} bytes: dropped a message and closed its sender`)
      ws.close(1009, 'room too large')
      return false
    }
    const onMessage = (raw: string) => {
      if (limited) return
      if (rate > 0 && Number.isFinite(rate)) {
        const now = Date.now()
        tokens = Math.min(capacity, tokens + ((now - refilledAt) / 1000) * rate)
        refilledAt = now
        if (--tokens < 0) {
          limited = true
          early.length = 0
          ws.close(1008, 'rate limit')
          return
        }
      }
      if (!room) {
        earlyBytes += raw.length
        // Never drop silently (a reconnecting client flushes its whole offline queue at once): if the wait
        // overflows, close with "try again later" so the client reconnects and resends its state.
        if (early.length >= 5000 || earlyBytes > earlyLimit) {
          early.length = 0
          ws.close(1013, 'busy')
          return
        }
        early.push(raw)
        return
      }
      handle(raw)
    }
    const handle = (raw: string) => {
      if (!room) return
      try {
        const msg = JSON.parse(raw) as Message
        // Anything but an object with a message type is not ours.
        if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return
        // Every client drops a message that does not say who it is from; the room's document must not keep what no client would read.
        if (typeof msg.from !== 'string') return
        if (pinned !== null && msg.from !== pinned) {
          if (msg.t === 'hello') ws.close(1008, 'client id not allowed')
          return
        }
        // An id another live connection speaks as is not this one's to use: its cursor, its hello and its goodbye stay its own.
        const owner = room.owners.get(msg.from)
        if (owner && owner !== ws && owner.readyState === 1) {
          // Usually the same client reconnecting while its old socket is still half-open: ask the old one to answer, so a dead
          // socket is dropped within seconds and the retry (the transport reconnects after any close) gets the id.
          if (msg.t === 'hello') {
            owner.probe?.(3000)
            ws.close(4009, 'client id in use')
          }
          return
        }
        // An id whose client left a moment ago is kept for it: only a hello with its key takes it back (messages before that are
        // dropped), so a peer cannot speak as a client whose network dropped, or lock it out of its own id.
        const claimId = `${room.name}\n${msg.from}`
        const claim = owner === ws ? undefined : claims.get(claimId)
        const key = msg.t === 'hello' && typeof msg.key === 'string' && msg.key && msg.key.length <= MAX_KEY_LENGTH ? msg.key : undefined
        if (claim && (claim.releasedAt === null || Date.now() - claim.releasedAt < claimMs) && claim.key !== key) {
          if (msg.t === 'hello') ws.close(4009, 'client id in use')
          return
        }
        // Ids are remembered to say goodbye for them (and to route replies): a few, and short ones.
        if (owner !== ws && msg.from.length <= MAX_ID_LENGTH && clientIds.size < 16) {
          clientIds.add(msg.from)
          room.owners.set(msg.from, ws)
          unrelease(claim)
          claims.delete(claimId)
          if (key && claimMs > 0) claims.set(claimId, { key, releasedAt: null })
        } else if (key && claimMs > 0 && owner === ws && !claims.has(claimId)) {
          // A reconnecting client's queued edits and presence reach the server before its hello (the transport flushes them as the
          // socket opens), so this connection may already speak as the id when the hello that carries the key arrives: the key
          // is kept then, or the id would be left unreserved exactly when the network is flaky.
          claims.set(claimId, { key, releasedAt: null })
        }
        switch (msg.t) {
          case 'hello':
            // The server answers with the room state; peers also answer with presence.
            // `server: true` tells the client this is the merged replica, so it need not answer other hellos with its own. A hello
            // without `v` is a protocol v1 peer, which gets the state in its own encoding (no null tag).
            // The state is the room's cached JSON, spliced in: the rest of the message is a Message with `state` as below.
            ws.sendParts([
              Buffer.from(`{"t":"state","from":${JSON.stringify(`server:${name}`)},"to":${JSON.stringify(msg.from)},"state":`),
              snapshotOf(room, isModernVersion(msg.v)),
              Buffer.from(`,"v":${PROTOCOL_VERSION},"server":true}`),
            ])
            // The key travels no further than this server.
            broadcast('key' in msg ? JSON.stringify({ ...msg, key: undefined }) : raw)
            break
          case 'ops':
            {
              // Ops that change nothing (sent again after a reconnect, or older than what the room holds) are not worth measuring, saving,
              // or serializing the room again for the next joiner. They are still relayed.
              let changed = false
              if (!fits(room, raw, () => (changed = room!.doc.applyOps(msg.ops).size > 0))) return
              if (changed) scheduleSave(room)
              broadcast(raw)
            }
            break
          case 'state':
            // A directed state is one peer's answer to another's hello, and the server already answered that hello. It is not relayed,
            // so it must not be merged either: the room's document would hold what no connected peer has seen.
            if (msg.to !== undefined) break
            {
              // Peers already hold whatever the room held before this state, so only the records it changed are relayed: a client that
              // reconnects with a replica the room already has costs nothing, instead of the whole document sent to every peer.
              let changed = new Set<string>()
              if (!fits(room, raw, () => (changed = room!.doc.applyState(msg.state)).size > 0)) return
              if (!changed.size) break
              scheduleSave(room)
              const all = msg.state.records
              if (changed.size >= Object.keys(all).length) broadcast(raw)
              else {
                const records: SyncDocState['records'] = {}
                for (const id of changed) if (Object.prototype.hasOwnProperty.call(all, id)) records[id] = all[id]!
                broadcast(JSON.stringify({ ...msg, state: { ...msg.state, records } }))
              }
            }
            break
          case 'presence':
            // A reply to a hello names its recipient: only that client gets it, so a join costs N presences, not N squared.
            if (msg.to === undefined) broadcast(raw)
            else if (typeof msg.to === 'string') direct(raw, msg.to)
            break
          case 'bye':
            broadcast(raw)
            break
        }
      } catch (err) {
        // One bad message from one client must not take the room (or the process) down.
        log(`dropped a bad message in room ${name}: ${(err as Error).message}`)
      }
    }
    ws.on('message', onMessage)
    ws.on('close', () => {
      closed = true
      const r = room
      if (!r) return
      r.clients.delete(ws)
      r.ids.delete(ws)
      for (const id of clientIds) {
        // An id a reconnected socket has already taken over is not leaving.
        if (r.owners.get(id) !== ws) continue
        r.owners.delete(id)
        const k = `${r.name}\n${id}`
        const c = claims.get(k)
        if (c && c.releasedAt === null) release(k, c)
        broadcast(JSON.stringify({ t: 'bye', from: id } satisfies Message))
      }
      if (r.clients.size) return
      snapshots.delete(r.doc)
      save(r)
      // Keep memory bounded: drop idle rooms (they reload from disk; memory-only rooms after a grace period).
      if (opts.dataDir) {
        // A room whose snapshot could not be written stays in memory (and keeps retrying): reloading it from disk would lose the edits.
        if (!r.dirty && rooms.get(name) === r) rooms.delete(name)
        return
      }
      r.idleTimer = setTimeout(() => {
        r.idleTimer = null
        if (!r.clients.size && rooms.get(name) === r) rooms.delete(name)
      }, timerDelay(opts.idleRoomMs ?? 10 * 60_000))
      r.idleTimer.unref?.()
    })
    const admit = () => {
      if (closed || ws.readyState !== 1) return
      if (!rooms.has(name) && rooms.size >= maxRooms) {
        ws.close(1013, 'too many rooms')
        return
      }
      const r = getRoom(name)
      if (r.clients.size >= maxClients) {
        ws.close(1013, 'room full')
        return
      }
      if (r.idleTimer) {
        clearTimeout(r.idleTimer)
        r.idleTimer = null
      }
      r.clients.add(ws)
      r.ids.set(ws, clientIds)
      room = r
      for (const raw of early.splice(0)) handle(raw)
    }
    if (!opts.authorize) return admit()
    Promise.resolve()
      .then(() => opts.authorize!(req, name))
      .catch((err) => {
        log(`authorize threw for room ${name}: ${(err as Error).message}`)
        return false
      })
      .then((ok) => {
        if (!ok) return ws.close(1008, 'unauthorized')
        if (typeof ok === 'string') pinned = ok
        admit()
      })
  }, { maxPayload: opts.maxPayload, closeTimeoutMs: opts.closeTimeoutMs, allowedOrigins: opts.allowedOrigins })

  // Tombstones age out while a room is in use, not only when it is saved: a room that is never empty would otherwise keep them.
  let compactTimer: ReturnType<typeof setInterval> | null = null
  if (ttl !== undefined && Number.isFinite(ttl) && ttl >= 0) {
    compactTimer = setInterval(() => {
      for (const room of rooms.values()) if (room.clients.size) save(room)
    }, timerDelay(Math.max(60_000, ttl / 4)))
    compactTimer.unref?.()
  }

  const listening = new Promise<number>((resolve, reject) => {
    const failed = (err: Error) => {
      reject(err)
      // As before this promise existed: a server that cannot listen (port in use) is fatal unless the app handles `error` itself.
      if (!http.listenerCount('error')) throw err
    }
    http.once('error', failed)
    http.listen(port, () => {
      http.off('error', failed)
      const actual = (http.address() as { port: number } | null)?.port ?? port
      log(`listening on ws://localhost:${actual}/<room>`)
      resolve(actual)
    })
  })
  // The error is already thrown above when nobody handles it; the rejection is for callers that await `listening`.
  listening.catch(() => {})
  return {
    /** Resolves with the port the server listens on (the real one when `port` was 0), or rejects if it could not listen. */
    listening,
    close: () =>
      new Promise<void>((resolve) => {
        if (compactTimer) clearInterval(compactTimer)
        for (const r of rooms.values()) {
          save(r)
          if (r.saveTimer) clearTimeout(r.saveTimer)
          if (r.idleTimer) clearTimeout(r.idleTimer)
        }
        wss.close()
        http.close(() => resolve())
        // A connection still sending its request headers (a client mid-handshake, or one that never finishes) is not idle,
        // so `close` alone would wait for it until the headers timeout, or forever on a runtime without one.
        http.closeAllConnections()
      }),
    rooms,
  }
}
