import type { AnyRecord, BindingRecord, Editor, RecordsDiff, ShapeRecord, StorageAdapter, SyncDocState, SyncOp } from '../core/index'
import { SyncDoc, compareIndex, createShortId, toLegacyOps } from '../core/index'
import type { Message, Presence, PresenceUser, Transport, TransportStatus } from './protocol'
import { PROTOCOL_VERSION, colorForId, isModernVersion } from './protocol'

export interface CollabOptions {
  /** Room name. Clients with the same room (on the same transport) share one document. */
  room: string
  /** Who you are to the others. Missing parts are filled in: name `Guest`, a color derived from the client id. */
  user?: Partial<PresenceUser>
  /** Shortest time between presence messages (cursor, selection, viewport), in ms. Default 50. */
  presenceInterval?: number
  /** Forget peers we have not heard from for this long (ms). Default 15 000. */
  peerTimeout?: number
  /**
   * Offline cache for the replica (with its merge stamps). Edits made offline survive restarts and
   * merge correctly when the connection returns. Any StorageAdapter works (IndexedDB, AsyncStorage…). It is stored under
   * `canvasflow:sync:<room>` and written a moment after each change, one write at a time. The client's `clientKey` is kept
   * there too, under `canvasflow:sync-key:<clientId>`.
   */
  cache?: StorageAdapter
  /**
   * The secret that gets this client its id back from the relay server after a dropped connection (see the server's
   * `idClaimMs`). Default: a random key kept for the editor's lifetime, so a restarted client on the same editor keeps it. An app
   * that keeps the editor's `clientId` across page loads without a `cache` (which keeps the key itself) should keep this with it
   * (in `sessionStorage`, say). The relay server never passes it on.
   */
  clientKey?: string
}

// `+ 0` turns -0 into 0. (`Vec` and `Box` would do this and the view's center, and bring both classes into every client.)
const tenth = (n: number) => Math.round(n * 10) / 10 + 0
/** How long `start()` waits for the offline cache before it goes online without it (ms). */
const CACHE_READ_TIMEOUT = 5000

/** One key per editor: a client stopped and started again on the same editor is the same client to the server. */
const editorKeys = /* @__PURE__ */ new WeakMap<Editor, string>()

export interface Peer {
  presence: Presence
  lastSeen: number
}

/**
 * Real-time collaboration on any transport. Document edits merge field by field (no lost
 * updates), deletes win over concurrent edits, z-order never conflicts, and undo only undoes
 * your own changes.
 */
export class CollabClient {
  /** The replica. A client that adopts the room's document (see `adopt`) starts a new one, so read it through `doc`, never keep it. */
  private replica: SyncDoc
  readonly user: PresenceUser
  readonly peers = new Map<string, Peer>()
  private offs: (() => void)[] = []
  private outbox: SyncOp[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private presenceTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private lastPresenceSent = 0
  private listeners = new Set<() => void>()
  private receivedState = false
  /**
   * The page ids of the blank document this client started with (null when it started with content of its own). Only these may
   * be replaced by the room's pages, and only while `localEdits` is false: what peers' edits did to the editor meanwhile does
   * not make the client "used".
   */
  private blank: Set<string> | null = null
  /** The replica as `begin` seeded it, for a client that began blank: what `adopt` tells apart from what peers sent meanwhile. */
  private seeded: SyncDocState['records'] | null = null
  /** The user (or a document load) changed the editor since start(). */
  private localEdits = false
  /** The relay server has answered us (its state carries `server: true`): it holds the merged replica, so we need not answer hellos with ours. */
  private serverSeen = false
  /** Peers whose last hello, state or presence had no `v` (protocol v1), with when we last heard from them. */
  private legacy = new Map<string, number>()
  private cursorInside = true
  /**
   * The shapes under each parent (a page or a frame), kept current from the editor's change events, so a repair finds what hangs off
   * a deleted or moved record without `editor.getSortedChildren`, which rebuilds and sorts the editor's whole child index whenever
   * the store has changed (that is, for every remote batch). Built by one scan on first use, dropped on start and stop.
   */
  private kids: Map<string, Set<string>> | null = null
  /** The store version `kids` describes; when the store is ahead (a change not delivered yet) the index is rebuilt before use. */
  private kidsVersion = -1
  /** Bumped by every start() and stop(), so a start that was still reading the cache can tell it was cancelled. */
  private generation = 0
  private running = false
  status: TransportStatus = 'offline'

  constructor(
    private editor: Editor,
    private transport: Transport,
    private opts: CollabOptions,
  ) {
    const id = editor.clientId
    this.replica = new SyncDoc(id)
    this.user = { id, name: opts.user?.name ?? 'Guest', color: opts.user?.color ?? colorForId(id) }
  }

  get doc(): SyncDoc {
    return this.replica
  }

  get clientId() {
    return this.editor.clientId
  }

  private key(): string {
    if (this.opts.clientKey) return this.opts.clientKey
    let k = editorKeys.get(this.editor)
    if (!k) editorKeys.set(this.editor, (k = createShortId(24)))
    return k
  }

  /** How many peers in the room speak protocol v1 (no `v`). While there are any, real `null` fields go out as plain `null`. */
  get legacyPeers() {
    return this.legacy.size
  }

  /** The replica as it goes on the wire: tagged nulls for modern peers, plain nulls while a legacy peer is around. */
  private wireState() {
    return this.doc.getState({ legacy: this.legacy.size > 0 })
  }

  private sendState(to?: string) {
    this.transport.send({ t: 'state', from: this.clientId, ...(to ? { to } : {}), state: this.wireState(), v: PROTOCOL_VERSION })
  }

  /** Subscribe to peer / status changes (avatars, cursors). */
  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit() {
    for (const fn of this.listeners) fn()
  }

  private cacheTimer: ReturnType<typeof setTimeout> | null = null
  private cacheWrite: Promise<unknown> = Promise.resolve()
  private writeQueued = false
  private hadCache = false

  private cacheKey() {
    return `canvasflow:sync:${this.opts.room}`
  }

  private scheduleCache() {
    const cache = this.opts.cache
    if (!cache || this.cacheTimer) return
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null
      this.writeCache(cache)
    }, 600)
  }

  /** Writes go one after the other, each taking the replica as it is when its turn comes: a slow older write can never land last. */
  private writeCache(cache: StorageAdapter) {
    // One write waiting is enough (it takes the replica as it is when it runs), so a store that is slow or stuck cannot pile them up.
    if (this.writeQueued) return
    this.writeQueued = true
    this.cacheWrite = this.cacheWrite.then(async () => {
      this.writeQueued = false
      try {
        await cache.set(this.cacheKey(), JSON.stringify(this.doc.getState()))
      } catch {
        // best effort
      }
    })
  }

  /** Start syncing. With a cache, the cached replica is restored first (instant open, offline). */
  start() {
    if (this.running) return this
    this.running = true
    const generation = ++this.generation
    if (!this.opts.cache) return this.begin()
    // The editor's own blank first page, as it is now: the cached board replaces it. Pages made while the cache is read are kept.
    const e = this.editor
    const blankPage = e.store.ofType('shape').size === 0 && e.getPages().length === 1 && !e.canUndo ? e.getPages()[0]!.id : null
    void (async () => {
      const cache = this.opts.cache!
      // The key goes with the cached replica: a client that restarts from its cache (a page load that keeps its client id) is the
      // same client to the relay server, which keeps that id for it for a while after it left.
      const keyAt = `canvasflow:sync-key:${this.clientId}`
      // A store that never answers (a blocked IndexedDB upgrade) must not keep the client offline: past the wait, it starts without.
      const read = (k: string) =>
        new Promise<string | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), CACHE_READ_TIMEOUT)
          Promise.resolve()
            .then(() => cache.get(k))
            .catch(() => null)
            .then((v) => {
              clearTimeout(timer)
              resolve(v)
            })
        })
      // The replica is read once; writes wait for that read, so an answer that comes late is merged before anything overwrites it.
      const replica = Promise.resolve()
        .then(() => cache.get(this.cacheKey()))
        .catch(() => null)
      this.cacheWrite = this.cacheWrite.then(() => replica)
      let late = true
      const [saved, raw] = await Promise.all([
        this.opts.clientKey ? null : read(keyAt),
        new Promise<string | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), CACHE_READ_TIMEOUT)
          void replica.then((v) => {
            clearTimeout(timer)
            late = false
            resolve(v)
          })
        }),
      ])
      if (generation !== this.generation) return
      if (late) {
        // Online without it: the edits it holds (made offline last time) still join the board when it answers, and reach the room.
        void replica.then((v) => {
          if (!v || generation !== this.generation) return
          try {
            this.apply(this.doc.mergeState(JSON.parse(v) as SyncDocState))
            this.hadCache = true
            if (this.status === 'online') this.sendState()
          } catch {
            // A corrupt cache is ignored.
          }
        })
      }
      if (!this.opts.clientKey) {
        if (typeof saved === 'string' && saved && saved.length <= 128) editorKeys.set(this.editor, saved)
        // Best effort: without it, a restart waits out the server's hold on its id.
        else void Promise.resolve().then(() => cache.set(keyAt, this.key())).catch(() => {})
      }
      try {
        if (raw) {
          const state = JSON.parse(raw) as SyncDocState
          this.hadCache = true
          this.apply(this.doc.mergeState(state))
          // A cached board shows its first page, not the editor's blank one (if it is still blank).
          const pages = e.getPages()
          if (blankPage && !this.doc.isAlive(blankPage) && pages.some((p) => p.id === blankPage) && pages.some((p) => p.id !== blankPage)) {
            if (![...e.store.ofType<ShapeRecord>('shape').values()].some((s) => s.pageId === blankPage)) {
              if (e.currentPageId === blankPage) e.setCurrentPage(pages.find((p) => p.id !== blankPage)!.id)
              e.mergeRemoteChanges(() => e.store.remove([blankPage]))
            }
          }
        }
      } catch {
        // A corrupt cache is ignored; the server copy wins.
      }
      // stop() (or a restart) may have come while the cache was being read.
      if (generation === this.generation) this.begin()
    })()
    return this
  }

  private begin() {
    const e = this.editor
    this.blank = e.store.ofType('shape').size === 0 && e.getPages().length === 1 && !e.canUndo ? new Set(e.getPages().map((p) => p.id)) : null
    this.localEdits = false
    this.kids = null
    this.doc.seed(e.store.all())
    this.seeded = this.blank && !this.hadCache ? this.doc.getState().records : null
    this.catchUp()
    this.offs.push(
      this.transport.onMessage((m) => this.receive(m)),
      this.transport.onStatus((s) => {
        this.status = s
        if (s !== 'online') {
          // What we knew about the room is stale once the link drops; the next hello rebuilds it.
          this.serverSeen = false
          this.legacy.clear()
        }
        if (s === 'online') this.hello()
        this.emit()
      }),
      e.on('change', (c) => {
        this.trackKids(c.diff, c.version)
        if (c.source === 'remote') return
        // The first edit of a client that is still blank: its shapes sit on a page no peer has heard of, so the document goes out with it.
        const firstEdit = !this.localEdits && this.isBlank()
        this.localEdits = true
        if (c.source === 'system') {
          // Document loaded from storage/file: share it.
          if (Object.keys(c.diff.added).length) {
            this.doc.seed(e.store.all())
            this.sendState()
          }
          return
        }
        const ops = this.doc.fromLocalDiff(c.diff)
        if (ops.length) this.queueOps(ops)
        if (firstEdit && ops.length) this.sendState()
        this.scheduleCache()
        // A tool or an undo can still write into a frame or page a peer has just deleted.
        const changed = new Map<string, string | undefined>()
        for (const id in c.diff.added) changed.set(id, undefined)
        for (const id in c.diff.updated) changed.set(id, (c.diff.updated[id]![0] as ShapeRecord).pageId)
        this.repair(changed, Object.keys(c.diff.removed))
      }),
      e.on('state', ({ keys }) => {
        if (keys.some((k) => k === 'selectedIds' || k === 'currentPageId' || k === 'laser' || k === 'cameras' || k === 'viewport' || k === 'toolId' || k === 'editingId')) this.schedulePresence()
      }),
      e.on('event', (info) => {
        if (info.type === 'pointer') {
          this.cursorInside = true
          this.schedulePresence()
        }
      }),
    )
    this.heartbeat = setInterval(() => {
      this.sendPresence()
      const now = Date.now()
      let changed = false
      for (const [id, at] of this.legacy) if (now - at > (this.opts.peerTimeout ?? 15_000)) this.legacy.delete(id)
      for (const [id, p] of this.peers) {
        if (now - p.lastSeen > (this.opts.peerTimeout ?? 15_000)) {
          this.peers.delete(id)
          changed = true
        }
      }
      if (changed) this.emit()
    }, 4000)
    const bye = () => {
      this.flushOutbox()
      this.transport.send({ t: 'bye', from: this.clientId })
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', bye)
      this.offs.push(() => window.removeEventListener('pagehide', bye))
    }
    this.transport.connect()
    // A transport that goes online inside connect() (BroadcastChannel, memory) has already greeted the room through the status listener.
    if (this.transport.status === 'online' && this.status !== 'online') {
      this.status = 'online'
      this.hello()
    }
    return this
  }

  /**
   * The ids the editor changed while this client was stopped. The replica only follows the editor while the client runs, so on the
   * next start these are compared with it and the difference goes out like any edit (a record seeded at start is not one of them).
   */
  private whileStopped: Set<string> | null = null
  private stopWatch: (() => void) | null = null

  /** Turn what the editor did while the client was stopped into ops (see `whileStopped`). */
  private catchUp() {
    this.stopWatch?.()
    this.stopWatch = null
    const ids = this.whileStopped
    this.whileStopped = null
    if (!ids?.size) return
    const e = this.editor
    const diff: RecordsDiff = { added: {}, updated: {}, removed: {} }
    for (const id of ids) {
      const now = e.store.get(id)
      const was = this.doc.getRecord(id)
      if (now && was) diff.updated[id] = [was, now]
      else if (now) diff.added[id] = now
      else if (was) diff.removed[id] = was
    }
    const ops = this.doc.fromLocalDiff(diff)
    if (!ops.length) return
    this.localEdits = true
    this.queueOps(ops)
    this.scheduleCache()
  }

  stop() {
    this.generation++
    if (!this.running) return
    this.running = false
    if (!this.stopWatch) {
      const ids = (this.whileStopped = new Set())
      this.stopWatch = this.editor.on('change', (c) => {
        for (const k in c.diff.added) ids.add(k)
        for (const k in c.diff.updated) ids.add(k)
        for (const k in c.diff.removed) ids.add(k)
      })
    }
    // Edits still waiting in the 16 ms batch go out before the goodbye: they exist nowhere else.
    this.flushOutbox()
    this.transport.send({ t: 'bye', from: this.clientId })
    for (const off of this.offs.splice(0)) off()
    if (this.heartbeat) clearInterval(this.heartbeat)
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.presenceTimer) clearTimeout(this.presenceTimer)
    this.heartbeat = this.flushTimer = this.presenceTimer = null
    this.kids = null
    if (this.cacheTimer) {
      clearTimeout(this.cacheTimer)
      this.cacheTimer = null
      if (this.opts.cache) this.writeCache(this.opts.cache)
    }
    this.transport.disconnect()
    // The status listener is gone by now, so it will not hear the transport go offline.
    this.status = 'offline'
    this.peers.clear()
    this.legacy.clear()
    this.serverSeen = false
    this.emit()
  }

  setUser(user: Partial<PresenceUser>) {
    Object.assign(this.user, user)
    this.sendPresence()
  }

  /** Pointer left the canvas: hide our cursor for others. */
  setCursorInside(inside: boolean) {
    this.cursorInside = inside
    this.schedulePresence()
  }

  private hello() {
    this.transport.send({ t: 'hello', from: this.clientId, room: this.opts.room, presence: this.presence(), v: PROTOCOL_VERSION, key: this.key() })
    // Send our state so peers catch up with edits made offline (a blank newcomer has nothing to share).
    if (this.receivedState || this.hadCache || !this.isPristine()) this.sendState()
  }

  private queueOps(ops: SyncOp[]) {
    // Not `push(...ops)`: spreading a very large batch (select all, delete) would overflow the call stack.
    for (const op of ops) this.outbox.push(op)
    if (this.flushTimer) return
    // Coalesce a frame's worth of ops into one message.
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flushOutbox()
    }, 16)
  }

  private flushOutbox() {
    const ops = this.outbox.splice(0)
    if (!ops.length) return
    const out = compactOps(ops)
    this.transport.send({ t: 'ops', from: this.clientId, ops: this.legacy.size ? toLegacyOps(out) : out })
  }

  /** Move the ids a committed change touched between the parents' sets (a change that does not follow the last one drops the index). */
  private trackKids(diff: RecordsDiff, version: number) {
    const kids = this.kids
    if (!kids) return
    if (version !== this.kidsVersion + 1 && version !== this.kidsVersion) {
      this.kids = null
      return
    }
    this.kidsVersion = version
    const leave = (r: { id: string; typeName: string }) => {
      if (r.typeName !== 'shape') return
      const set = kids.get((r as ShapeRecord).parentId)
      if (set?.delete(r.id) && !set.size) kids.delete((r as ShapeRecord).parentId)
    }
    const join = (r: { id: string; typeName: string }) => {
      if (r.typeName !== 'shape') return
      const parent = (r as ShapeRecord).parentId
      let set = kids.get(parent)
      if (!set) kids.set(parent, (set = new Set()))
      set.add(r.id)
    }
    for (const id in diff.removed) leave(diff.removed[id]!)
    for (const id in diff.updated) {
      leave(diff.updated[id]![0])
      join(diff.updated[id]![1])
    }
    for (const id in diff.added) join(diff.added[id]!)
  }

  /** The ids of the shapes whose parent is `parentId`, in paint order (what `editor.getSortedChildren` answers, without its rebuild). */
  private childIds(parentId: string): string[] {
    const e = this.editor
    if (!this.kids || this.kidsVersion !== e.store.version) {
      const kids = new Map<string, Set<string>>()
      for (const sh of e.store.ofType<ShapeRecord>('shape').values()) {
        let set = kids.get(sh.parentId)
        if (!set) kids.set(sh.parentId, (set = new Set()))
        set.add(sh.id)
      }
      this.kids = kids
      this.kidsVersion = e.store.version
    }
    const set = this.kids.get(parentId)
    if (!set) return []
    const out: ShapeRecord[] = []
    for (const id of set) {
      const sh = e.store.get(id)
      if (sh?.typeName === 'shape') out.push(sh as ShapeRecord)
    }
    return out.sort((a, b) => compareIndex(a.index, b.index) || (a.id < b.id ? -1 : 1)).map((sh) => sh.id)
  }

  private apply(r: { put: unknown[]; remove: string[] }) {
    if (!r.put.length && !r.remove.length) return
    this.scheduleCache()
    // The page each incoming shape was on, so the repair below knows which ones changed page.
    const before = new Map<string, string | undefined>()
    for (const p of r.put as AnyRecord[]) if (p && typeof p.id === 'string') before.set(p.id, this.editor.getShape(p.id)?.pageId)
    this.editor.mergeRemoteChanges(() => {
      // What a peer sends is data: a shape with props of the wrong kind would throw in every renderer and hit test.
      // The document lives under one id: a record of another kind there would take its place (loading a file refuses it the same way).
      const put = this.editor.cleanRemoteRecords((r.put as AnyRecord[]).filter((p) => (p.typeName === 'document') === (p.id === 'document')))
      // Pages and documents first so shapes always have a home.
      put.sort((a, b) => order(a.typeName) - order(b.typeName))
      this.editor.store.put(put)
      this.editor.store.remove(r.remove)
    })
    this.repair(before, r.remove)
  }

  /**
   * Concurrent edits can leave a record hanging off one that a peer deleted or moved at the same moment: a shape drawn into a
   * frame or onto a page as it was deleted, a binding to a shape that is gone or now on another page, two frames moved into each
   * other, a shape left on the old page of a frame that moved. No replica shows such a record. Every replica repairs what it
   * sees by the same rules and the repairs go out like edits, so the room settles on a document where everything is reachable:
   * a shape whose frame is gone moves onto its page (x and y are page coordinates already), one whose page is gone goes too, a
   * loop of frames is cut at its smallest id, a shape follows its frame's page, and a binding that no longer joins two shapes
   * on one page goes. A record this replica has never heard of may still be on its way, so what hangs off it is left alone.
   *
   * `changed` maps each written id to the page it was on before (undefined when it is new or not a shape).
   */
  private repair(changed: Map<string, string | undefined>, removed: Iterable<string>) {
    const e = this.editor
    if (e.isReadonly) return
    const doc = this.doc
    // Peers that each deleted a different page at the same moment leave the document with none, and whatever is drawn next would
    // land on a page that does not exist. Every replica brings back the same one: the page deleted last.
    if (!e.getPages().length) {
      const last = doc.lastDeleted('page')
      const page = last && e.cleanRemoteRecords([last])[0]
      if (page) {
        const ops = doc.fromLocalDiff({ added: { [page.id]: page }, updated: {}, removed: {} })
        e.mergeRemoteChanges(() => e.store.put([page]))
        e.setCurrentPage(page.id)
        this.queueOps(ops)
        this.scheduleCache()
      }
    }
    const put = new Map<string, ShapeRecord>()
    const drop = new Set<string>()
    const shapes: string[] = []
    const bindings = new Set<string>()
    const withBindings = (id: string) => {
      for (const b of e.getBindingsFromShape(id)) bindings.add(b.id)
      for (const b of e.getBindingsToShape(id)) bindings.add(b.id)
    }
    const withChildren = (id: string) => {
      for (const c of this.childIds(id)) shapes.push(c)
    }
    for (const [id, page] of changed) {
      const r = e.store.get(id)
      if (r?.typeName === 'binding') bindings.add(id)
      else if (r?.typeName === 'shape') {
        shapes.push(id)
        if ((r as ShapeRecord).pageId !== page) {
          withChildren(id)
          withBindings(id)
        }
      }
    }
    for (const id of removed) {
      withChildren(id)
      withBindings(id)
    }
    if (!shapes.length && !bindings.size) return
    const get = (id: string): AnyRecord | undefined => (drop.has(id) ? undefined : (put.get(id) ?? e.store.get(id)))
    const gone = (id: string) => drop.has(id) || (!e.store.get(id) && doc.isDeleted(id))
    const write = (s: ShapeRecord, pageMoved: boolean) => {
      put.set(s.id, s)
      shapes.push(s.id)
      if (!pageMoved) return
      withChildren(s.id)
      withBindings(s.id)
    }
    const dropTree = (id: string) => {
      const tree = [id]
      for (const d of tree) {
        // Dropped before, with everything under it: a deep nest that comes leaf first is walked once.
        if (drop.has(d)) continue
        drop.add(d)
        put.delete(d)
        withBindings(d)
        for (const c of this.childIds(d)) tree.push(c)
      }
    }
    // The member of a loop of parents that the loop is cut at, if the shape's parents loop. Shapes whose parents were walked to the end
    // are remembered, or a chain of nested frames would be walked again from each of its links
    // (a peer sending a few thousand of them would freeze everyone). A repair hangs a shape on its page, which leaves every walk that
    // ended still ending.
    const ends = new Set<string>()
    const loopCut = (s: ShapeRecord): ShapeRecord | undefined => {
      const seen = new Set<string>()
      const up = (p: AnyRecord): AnyRecord | undefined => get((p as ShapeRecord).parentId)
      for (let p: AnyRecord | undefined = s; p?.typeName === 'shape' && !ends.has(p.id); p = up(p)) {
        if (seen.has(p.id)) {
          let least: AnyRecord = p
          for (let q = up(p)!; q.id !== p.id; q = up(q)!) if (q.id < least.id) least = q
          return least as ShapeRecord
        }
        seen.add(p.id)
      }
      for (const id of seen) ends.add(id)
      return undefined
    }
    // Each repair re-queues what it touched; the cap only guards against rules that would never settle.
    const cap = (e.store.ofType('shape').size + 1) * 4
    for (let i = 0; i < shapes.length && i < cap; i++) {
      const s = get(shapes[i]!) as ShapeRecord | undefined
      if (s?.typeName !== 'shape') continue
      const page = get(s.pageId)
      if (!page) {
        if (gone(s.pageId)) dropTree(s.id)
        continue
      }
      if (page.typeName !== 'page') continue
      const parent = s.parentId === s.pageId ? page : get(s.parentId)
      if (!parent) {
        if (gone(s.parentId)) write({ ...s, parentId: s.pageId }, false)
      } else if (parent.typeName === 'page') {
        if (parent.id !== s.pageId) write({ ...s, pageId: parent.id }, true)
      } else if (parent.typeName !== 'shape') write({ ...s, parentId: s.pageId }, false)
      else if ((parent as ShapeRecord).pageId !== s.pageId) write({ ...s, pageId: (parent as ShapeRecord).pageId }, true)
      else {
        const cut = loopCut(s)
        if (cut) {
          write({ ...cut, parentId: cut.pageId }, false)
          if (get(cut.pageId)?.typeName === 'shape') ends.clear()
        }
      }
    }
    for (const id of bindings) {
      const b = get(id) as BindingRecord | undefined
      if (b?.typeName !== 'binding') continue
      const from = get(b.fromId) as ShapeRecord | undefined
      const to = get(b.toId) as ShapeRecord | undefined
      const dead = from && to ? from.typeName !== 'shape' || to.typeName !== 'shape' || from.pageId !== to.pageId : gone(b.fromId) || gone(b.toId)
      if (dead) drop.add(id)
    }
    if (!put.size && !drop.size) return
    const diff: RecordsDiff = { added: {}, updated: {}, removed: {} }
    for (const [id, s] of put) diff.updated[id] = [e.store.get(id)!, s]
    for (const id of drop) {
      const r = e.store.get(id)
      if (r) diff.removed[id] = r
    }
    const ops = doc.fromLocalDiff(diff)
    e.mergeRemoteChanges(() => {
      e.store.put(Array.from(put.values()))
      e.store.remove(Object.keys(diff.removed))
    })
    if (ops.length) this.queueOps(ops)
    this.scheduleCache()
  }

  private receive(m: Message) {
    // Messages come off the network: one malformed message must not break the ones after it.
    try {
      this.handle(m)
    } catch {
      // Dropped.
    }
  }

  private handle(m: Message) {
    if (!m || typeof m !== 'object' || typeof m.from !== 'string' || m.from === this.clientId) return
    // Who speaks which version: a hello, state or presence without `v` is a protocol v1 peer.
    if (m.t === 'hello' || m.t === 'state' || m.t === 'presence') {
      if (isModernVersion(m.v)) this.legacy.delete(m.from)
      else if (this.legacy.size < MAX_PEERS || this.legacy.has(m.from)) this.legacy.set(m.from, Date.now())
    }
    switch (m.t) {
      case 'hello':
        // A peer that says hello has just (re)started: its clock begins again, so its next presence wins
        // whatever its time. The old cursor stays up until then instead of blinking out.
        {
          const known = this.peers.get(m.from)
          if (known) known.presence = { ...known.presence, time: -Infinity }
        }
        if (m.presence) this.touchPeer(m.from, m.presence)
        // Once the server has answered us it holds the merged replica and answers every hello itself: another full state per
        // joiner from every client would make a room of N clients exchange N squared of them.
        // A blank client has nothing but its own empty page to offer, and that page may be dropped the moment the room's pages
        // arrive: a peer that was told about it would keep a page nobody else has. It goes out with the first edit instead.
        if (!this.serverSeen && !this.isBlank()) this.sendState(m.from)
        // Only the newcomer needs it: a broadcast reply from every client would make a room of N exchange N squared presences.
        this.sendPresence(true, m.from)
        break
      case 'state': {
        if (m.to && m.to !== this.clientId) return
        // A malformed state is not the room's document: keep waiting for a real one.
        if (!m.state || typeof m.state !== 'object' || !m.state.records || typeof m.state.records !== 'object') return
        if (m.server === true) this.serverSeen = true
        const pristine = !this.receivedState && !this.hadCache && this.isPristine()
        this.receivedState = true
        if (pristine) this.adopt(m.state)
        else this.apply(this.doc.mergeState(m.state))
        break
      }
      case 'ops':
        this.apply(this.doc.applyRemote(m.ops))
        break
      case 'presence':
        // A reply to someone else's hello (transports that cannot route deliver it to everyone).
        if (m.to !== undefined && m.to !== this.clientId) return
        this.touchPeer(m.from, m.presence)
        this.followIfNeeded(m.from)
        break
      case 'bye':
        this.legacy.delete(m.from)
        if (this.peers.delete(m.from)) this.emit()
        break
    }
  }

  /** A fresh, empty client takes the room's document instead of merging its blank page in. */
  private isPristine() {
    return this.blank !== null && !this.localEdits
  }

  /** Nothing of its own and nothing from the room yet. */
  private isBlank() {
    return !this.receivedState && !this.hadCache && this.isPristine()
  }

  private adopt(state: Parameters<SyncDoc['mergeState']>[0]) {
    const e = this.editor
    const hasRemotePages = Object.values(state.records).some((r) => r && typeof r === 'object' && r.values?.typeName === 'page' && (!r.deleted || (r.create && (r.create.c > r.deleted.c || (r.create.c === r.deleted.c && r.create.id > r.deleted.id)))))
    if (!hasRemotePages) {
      // Empty room: our blank document becomes the room's base (page + document records).
      this.apply(this.doc.mergeState(state))
      this.sendState()
      return
    }
    // Only the blank page this client began with is ever swapped out; pages that peers' edits brought in are the room's.
    const local = e.getPages().map((p) => p.id).filter((id) => this.blank?.has(id))
    // The room's document replaces what this client seeded. The seed (its blank page, and the `document` record that every editor
    // starts with) was never shared and carries this client's own stamps: merged into the room's, those would outrank its (a stamp
    // ties on the clock and goes by client id), so this replica would hold a `document` that no peer has, with nobody told. A peer
    // that later deletes or edits it then changes it here and not there, and the two never meet again, because a replica that
    // adopted answers no one with its state. What peers sent before the state arrived (ops can overtake it) is kept.
    const fresh = new SyncDoc(this.clientId)
    fresh.now = this.replica.now
    fresh.clock = this.replica.clock
    fresh.mergeState(this.withoutSeed())
    const r = fresh.mergeState(state)
    this.replica = fresh
    this.apply(r)
    // Remove our untouched default page (it was never shared).
    const remoteIds = new Set(Object.keys(state.records))
    const stale = local.filter((id) => !remoteIds.has(id))
    if (stale.length && e.getPages().length > stale.length) {
      const target = e.getPages().find((p) => !stale.includes(p.id))
      if (target) e.setCurrentPage(target.id)
      e.mergeRemoteChanges(() => e.store.remove(stale))
    }
    // Whatever else the editor holds that the room does not know of is ours to share, as at start.
    fresh.seed(e.store.all())
  }

  /** The replica minus the stamps `begin` seeded (stamp `{ c: 0, id }` of this client, with the value it was seeded with). */
  private withoutSeed(): SyncDocState {
    const now = this.replica.getState()
    const seeded = this.seeded
    if (!seeded) return now
    const mine = (a: { c: number; id: string } | undefined, b: { c: number; id: string } | undefined) => !!a && !!b && a.c === 0 && a.id === this.clientId && b.c === 0 && b.id === a.id
    const records: SyncDocState['records'] = {}
    for (const [id, rec] of Object.entries(now.records)) {
      const seed = Object.prototype.hasOwnProperty.call(seeded, id) ? seeded[id] : undefined
      if (!seed) {
        records[id] = rec
        continue
      }
      const values: typeof rec.values = {}
      const stamps: typeof rec.stamps = {}
      for (const k of Object.keys(rec.stamps)) {
        if (mine(rec.stamps[k], seed.stamps[k]) && JSON.stringify(rec.values[k]) === JSON.stringify(seed.values[k])) continue
        values[k] = rec.values[k]
        stamps[k] = rec.stamps[k]!
      }
      const create = mine(rec.create, seed.create) ? undefined : rec.create
      if (!create && !rec.deleted && !Object.keys(stamps).length) continue
      records[id] = { values, stamps, create, deleted: rec.deleted }
    }
    return { records, clock: now.clock }
  }

  private touchPeer(id: string, raw: Presence) {
    const presence = cleanPresence(id, raw)
    if (!presence) return
    // Presence can reach us by two routes (a live relay and a durable store): never step back to an older one.
    const known = this.peers.get(id)
    if (known && presence.time < known.presence.time) return
    // A flood of made-up ids must not grow the map without bound (they would only age out after the timeout).
    if (!known && this.peers.size >= MAX_PEERS) return
    this.peers.set(id, { presence, lastSeen: Date.now() })
    this.emit()
  }

  private presence(): Presence {
    const e = this.editor
    // Peers keep 500 ids, 200 laser points and short strings at most (see `cleanPresence`); sending more only bloats every
    // presence message, and a store that caps a message (Convex: 64 KB) would refuse the whole thing.
    const selectedIds: string[] = []
    let idChars = 0
    for (const id of e.getSelectedIds()) {
      if (selectedIds.length >= PRESENCE_MAX_IDS || idChars + id.length > PRESENCE_MAX_ID_CHARS) break
      if (id.length > PRESENCE_MAX_ID_LENGTH) continue
      selectedIds.push(id)
      idChars += id.length
    }
    const editingId = e.state.editingId
    const pageId = e.currentPageId
    return {
      user: { ...this.user, name: this.user.name.slice(0, 64) },
      cursor: this.cursorInside ? { x: tenth(e.inputs.currentPage.x), y: tenth(e.inputs.currentPage.y) } : null,
      pageId: pageId.length > PRESENCE_MAX_ID_LENGTH ? '' : pageId,
      selectedIds,
      viewport: e.getViewportPageBounds(),
      laser: e.state.laser.slice(-PRESENCE_MAX_LASER).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), t: Math.round(p.t) })),
      tool: e.state.toolId.slice(0, 64),
      editingId: editingId && editingId.length <= PRESENCE_MAX_ID_LENGTH ? editingId : null,
      time: Math.round(e.scheduler.now()),
    }
  }

  private schedulePresence() {
    if (this.presenceTimer) return
    const interval = this.opts.presenceInterval ?? 50
    const wait = Math.max(0, interval - (Date.now() - this.lastPresenceSent))
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null
      this.sendPresence()
    }, wait)
  }

  private sendPresence(force = false, to?: string) {
    if (this.status !== 'online' && !force) return
    // A directed reply is not a cursor update: it must not push back the next one.
    if (!to) this.lastPresenceSent = Date.now()
    this.transport.send({ t: 'presence', from: this.clientId, ...(to ? { to } : {}), presence: this.presence(), v: PROTOCOL_VERSION })
  }

  // -------------------------------------------------------------------------------------------
  // Follow mode

  follow(peerId: string | null) {
    this.editor.updateState({ followingId: peerId })
    if (peerId) this.followIfNeeded(peerId)
    this.emit()
  }

  private followIfNeeded(peerId: string) {
    const e = this.editor
    if (e.state.followingId !== peerId) return
    const p = this.peers.get(peerId)?.presence
    // A peer whose canvas has no size yet (a hidden tab) has nothing to follow.
    if (!p || p.viewport.w <= 0 || p.viewport.h <= 0) return
    if (p.pageId !== e.currentPageId && e.store.has(p.pageId)) e.setCurrentPage(p.pageId)
    const vp = p.viewport
    const { w, h } = e.state.viewport
    const z = Math.min(w / vp.w, h / vp.h)
    // Keep following after our own camera update.
    e.setCamera({ x: w / 2 / z - (vp.x + vp.w / 2), y: h / 2 / z - (vp.y + vp.h / 2), z })
    e.updateState({ followingId: peerId })
  }
}

/** What one presence message carries at most (peers drop the rest anyway). */
const PRESENCE_MAX_IDS = 500
const PRESENCE_MAX_ID_CHARS = 20_000
const PRESENCE_MAX_ID_LENGTH = 128
const PRESENCE_MAX_LASER = 200
/** Most distinct peers tracked at once. */
const MAX_PEERS = 1000

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** Hex, rgb() or hsl(): colors from peers end up in markup and inline styles, so nothing else gets through. */
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d.%\s,/-]{1,60}\))$/i

/** The ids a peer may select: strings of a sane length, at most as many (and as many characters) as `presence()` sends. */
function cleanIds(list: unknown[]): string[] {
  const out: string[] = []
  let chars = 0
  for (const s of list) {
    if (out.length >= PRESENCE_MAX_IDS) break
    if (typeof s !== 'string' || s.length > PRESENCE_MAX_ID_LENGTH) continue
    if (chars + s.length > PRESENCE_MAX_ID_CHARS) break
    out.push(s)
    chars += s.length
  }
  return out
}

/** Rebuild a peer's presence from validated fields only: what a peer sends is data, never trusted structure. */
function cleanPresence(id: string, p: unknown): Presence | null {
  const r = p as Partial<Presence> | null
  if (!r || typeof r !== 'object' || !r.user || typeof r.user !== 'object' || typeof r.user.name !== 'string' || !isNum(r.time)) return null
  const v = r.viewport
  const c = r.cursor
  return {
    user: { id, name: r.user.name.slice(0, 64), color: typeof r.user.color === 'string' && SAFE_COLOR.test(r.user.color) ? r.user.color : colorForId(id) },
    cursor: c && isNum(c.x) && isNum(c.y) ? { x: c.x, y: c.y } : null,
    pageId: typeof r.pageId === 'string' && r.pageId.length <= PRESENCE_MAX_ID_LENGTH ? r.pageId : '',
    selectedIds: Array.isArray(r.selectedIds) ? cleanIds(r.selectedIds) : [],
    viewport: v && isNum(v.x) && isNum(v.y) && isNum(v.w) && isNum(v.h) && v.w >= 0 && v.h >= 0 ? { x: v.x, y: v.y, w: v.w, h: v.h } : { x: 0, y: 0, w: 0, h: 0 },
    laser: Array.isArray(r.laser) ? r.laser.filter((l) => l && isNum(l.x) && isNum(l.y) && isNum(l.t)).slice(-200).map((l) => ({ x: l.x, y: l.y, t: l.t })) : [],
    tool: typeof r.tool === 'string' ? r.tool.slice(0, 64) : 'select',
    editingId: typeof r.editingId === 'string' && r.editingId.length <= PRESENCE_MAX_ID_LENGTH ? r.editingId : null,
    time: r.time,
  }
}

function order(t: string) {
  return t === 'document' ? 0 : t === 'page' ? 1 : t === 'asset' ? 2 : t === 'shape' ? 3 : 4
}

/** Merge consecutive patches to the same record (drags produce many). */
export function compactOps(ops: SyncOp[]): SyncOp[] {
  const out: SyncOp[] = []
  const lastPatch = new Map<string, number>()
  for (const op of ops) {
    if (op.t === 'patch') {
      const i = lastPatch.get(op.id)
      if (i !== undefined && out[i]!.t === 'patch') {
        const prev = out[i] as Extract<SyncOp, { t: 'patch' }>
        prev.fields = { ...prev.fields, ...op.fields }
        continue
      }
      lastPatch.set(op.id, out.length)
    } else lastPatch.delete(op.id)
    out.push(op.t === 'patch' ? { ...op, fields: { ...op.fields } } : op)
  }
  return out
}
