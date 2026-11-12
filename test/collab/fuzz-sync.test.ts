/**
 * Seeded randomized fuzzing of the collaboration stack: many replicas, random edits, random disconnects, delayed / duplicated /
 * reordered delivery, restarts from cache, a real relay server, the Convex adapter and hostile peers.
 *
 * Every scenario runs over many seeds. A failure names its seed: rerun it alone with `FUZZ_SEED=<n>`; run more with
 * `FUZZ_SEEDS=<count>` (and `FUZZ_FROM=<first>`). Every violation found this way is minimized into `fuzz-regressions.test.ts`.
 */
import { createServer as createNetServer } from 'node:net'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it, vi } from 'vitest'
import { SyncDoc, createEditor, exportToSvgString, toLegacyOps, toLegacyState, type AnyRecord, type Editor, type ShapeRecord, type StorageAdapter, type SyncDocState } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import type { Message, Transport, TransportStatus } from '../../src/collab/protocol'
import { roomFileName, startServer } from '../../src/collab/server'
import { WebSocketTransport } from '../../src/collab/transports'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'
import { fakeConvex, type FakeConvex } from '../convex/fake-convex'

// ---------------------------------------------------------------------------------------------
// Seeds

/** How many seeds a scenario runs (override with FUZZ_SEEDS) and where it starts (FUZZ_FROM); FUZZ_SEED runs exactly one. */
const ENV = process.env
const one = ENV.FUZZ_SEED !== undefined ? Number(ENV.FUZZ_SEED) : undefined
const seedsFor = (fallback: number) => {
  if (one !== undefined) return [one]
  const n = ENV.FUZZ_SEEDS ? Number(ENV.FUZZ_SEEDS) : fallback
  const from = Number(ENV.FUZZ_FROM ?? 0)
  return Array.from({ length: n }, (_, i) => from + i)
}

class Rng {
  private s: number
  constructor(seed: number) {
    this.s = (seed * 2654435761 + 0x9e3779b9) >>> 0
    for (let i = 0; i < 4; i++) this.f()
  }
  /** mulberry32 */
  f(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(n: number): number {
    return Math.floor(this.f() * n)
  }
  range(a: number, b: number): number {
    return a + this.int(b - a + 1)
  }
  chance(p: number): boolean {
    return this.f() < p
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(list.length)]!
  }
  shuffle<T>(list: T[]): T[] {
    const out = list.slice()
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1)
      ;[out[i], out[j]] = [out[j]!, out[i]!]
    }
    return out
  }
}

/** Run `fn` for every seed; a failure is rethrown with the seed that caused it. */
async function eachSeed(name: string, fallback: number, fn: (seed: number) => void | Promise<void>) {
  const kinds = new Map<string, { n: number; first: number }>()
  for (const seed of seedsFor(fallback)) {
    if (ENV.FUZZ_PROGRESS) process.stderr.write(`seed ${seed}\n`)
    try {
      await fn(seed)
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      if (ENV.FUZZ_COLLECT) {
        // Keep going and group the failures by what they say (digits and ids folded), to see which kinds there are.
        const kind = err.message.replace(/(shape|page|binding|group|asset):\w+/g, '$1').replace(/\d+/g, '#').slice(0, 110)
        const k = kinds.get(kind)
        if (k) k.n++
        else kinds.set(kind, { n: 1, first: seed })
        vi.useRealTimers()
        vi.clearAllTimers()
        continue
      }
      err.message = `[${name} seed ${seed}] ${err.message}`
      throw err
    }
  }
  if (kinds.size) throw new Error(`[${name}] ${kinds.size} kinds of failure:\n${[...kinds].map(([k, v]) => `  x${v.n} (first seed ${v.first}) ${k}`).join('\n')}`)
}

// ---------------------------------------------------------------------------------------------
// Comparing replicas

const sortKeys = (_k: string, v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v
const canon = (v: unknown) => JSON.stringify(v, sortKeys)

/** The records of an editor's store by id (instance state such as selection and camera is not in the store). */
const storeOf = (e: Editor): Record<string, unknown> => Object.fromEntries(e.store.all().map((r) => [r.id, r]))
const recordsOf = (list: AnyRecord[]): Record<string, unknown> => Object.fromEntries(list.map((r) => [r.id, r]))

function diffReport(a: Record<string, unknown>, b: Record<string, unknown>, la: string, lb: string): string {
  const out: string[] = []
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[id]
    const y = b[id]
    if (canon(x) === canon(y)) continue
    out.push(`${id}\n    ${la}: ${x === undefined ? '(absent)' : canon(x).slice(0, 400)}\n    ${lb}: ${y === undefined ? '(absent)' : canon(y).slice(0, 400)}`)
    if (out.length >= 4) break
  }
  return out.join('\n  ')
}

function expectSame(a: Record<string, unknown>, b: Record<string, unknown>, la: string, lb: string) {
  if (canon(a) === canon(b)) return
  throw new Error(`${la} differs from ${lb}:\n  ${diffReport(a, b, la, lb)}`)
}

// ---------------------------------------------------------------------------------------------
// Random edits

/**
 * Whether random values may be shaped like the null tag. A protocol v1 peer writes such a value as it is, and a current peer
 * cannot tell it from a real null, so rooms with a v1 client in them leave these out.
 */
let tagLookalikes = true
/** Whether random values may hold a `null`. Any peer without `v` (a hostile one too) puts the room in protocol v1 mode, where a null is "cleared". */
let nulls = true

/** Values that have broken serializers before: nulls, null tags and things shaped like them. */
function weird(r: Rng, depth = 0): unknown {
  const v = weirdRaw(r, depth)
  const text = JSON.stringify(v)
  return (!tagLookalikes && text.includes('__cfNull')) || (!nulls && text.includes('null')) ? 'plain' : v
}

function weirdRaw(r: Rng, depth: number): unknown {
  switch (r.int(depth > 1 ? 13 : 16)) {
    case 0:
      return null
    case 1:
      return { __cfNull: true }
    case 2:
      return { __cfNull: { v: null } }
    case 3:
      return { __cfNull: { v: { __cfNull: true } } }
    case 4:
      return { __cfNull: 1 }
    case 5:
      return { __cfNull: true, extra: 1 }
    case 6:
      return ''
    case 7:
      return 0
    case 8:
      return false
    case 9:
      return []
    case 10:
      return 'v' + r.int(1000)
    case 11:
      return { __cfNull: { v: 'x' } }
    case 12:
      return r.int(100) / 4
    case 13:
      return [null, { __cfNull: true }, r.int(5)]
    case 14:
      return { a: null, b: weird(r, depth + 1) }
    default:
      return { k: weird(r, depth + 1), __cfNull: undefined }
  }
}

const TEXTS = ['', 'a', 'hello', 'مرحبا', '👩‍💻', 'line\nbreak', '__proto__', 'constructor', '{"__cfNull":true}', 'null', 'x'.repeat(40)]

/** One random edit on one editor, through the editor's own API (so undo, side effects and bindings all take part). */
function randomEdit(r: Rng, e: Editor) {
  const shapes = Array.from(e.store.ofType<ShapeRecord>('shape').values())
  const some = () => (shapes.length ? r.pick(shapes) : undefined)
  const several = () => r.shuffle(shapes).slice(0, 1 + r.int(3)).map((s) => s.id)
  const op = r.int(30)
  if (op < 6 || !shapes.length) {
    const type = r.pick(['geo', 'geo', 'text', 'note', 'frame', 'arrow'] as const)
    const frames = shapes.filter((s) => s.type === 'frame' && s.pageId === e.currentPageId)
    const parentId = frames.length && r.chance(0.4) ? r.pick(frames).id : undefined
    const props: Record<string, unknown> = {}
    if (type === 'geo' || type === 'text' || type === 'note') props.text = r.pick(TEXTS)
    if (r.chance(0.3)) props.zz = weird(r)
    e.createShape({ type, x: r.int(500), y: r.int(500), parentId, props })
    return
  }
  const s = some()!
  if (op < 10) e.updateShape({ id: s.id, x: r.int(500), y: r.int(500) })
  else if (op < 13) e.updateShape({ id: s.id, props: { text: r.pick(TEXTS) + r.int(5) } })
  else if (op < 16) {
    const meta: Record<string, never> = {}
    for (let i = 0; i < 1 + r.int(3); i++) (meta as Record<string, unknown>)[`m${r.int(4)}`] = weird(r)
    e.updateShape({ id: s.id, meta })
  } else if (op < 18) e.updateShape({ id: s.id, props: { [`p${r.int(3)}`]: weird(r) } })
  else if (op < 20) e.deleteShapes(r.chance(0.5) ? [s.id] : several())
  else if (op < 21) {
    const frames = shapes.filter((f) => f.type === 'frame' && f.pageId === s.pageId && f.id !== s.id)
    e.reparentShapes([s.id], frames.length && r.chance(0.6) ? r.pick(frames).id : s.pageId)
  } else if (op < 23) r.pick([() => e.bringToFront([s.id]), () => e.sendToBack([s.id]), () => e.bringForward([s.id]), () => e.sendBackward([s.id])])()
  else if (op < 24) e.groupShapes(several())
  else if (op < 25) e.ungroupShapes(several())
  else if (op < 27) {
    const arrows = shapes.filter((a) => a.type === 'arrow')
    const targets = shapes.filter((t) => t.type !== 'arrow')
    if (arrows.length && targets.length) e.bindArrow(r.pick(arrows).id, r.pick(['start', 'end'] as const), r.pick(targets).id, { x: r.int(100) / 100, y: r.int(100) / 100 }, r.chance(0.5))
  } else if (op < 28) {
    const arrows = shapes.filter((a) => a.type === 'arrow')
    if (arrows.length) e.unbindArrow(r.pick(arrows).id, r.pick(['start', 'end'] as const))
  } else if (op < 29) {
    if (r.chance(0.5) || e.getPages().length < 2) e.createPage(undefined, { switchTo: r.chance(0.5) })
    else r.chance(0.5) ? e.deletePage(r.pick(e.getPages()).id) : e.renamePage(r.pick(e.getPages()).id, r.pick(TEXTS))
  } else r.chance(0.5) ? e.undo() : e.redo()
}

// ---------------------------------------------------------------------------------------------
// In-memory network with faults (peer to peer, like a BroadcastChannel)

interface Wire {
  /** Every message handed to a transport, whether or not it arrived (the replay needs what was said, not what was heard). */
  sent: Message[]
}

class Net implements Wire {
  nodes = new Map<string, NetTransport>()
  sent: Message[] = []
  constructor(
    readonly r: Rng,
    readonly maxDelay: number,
    readonly dupP: number,
  ) {}
  transport(id: string) {
    const t = new NetTransport(this, id)
    this.nodes.set(id, t)
    return t
  }
}

class NetTransport implements Transport {
  status: TransportStatus = 'offline'
  private fns = new Set<(m: Message) => void>()
  private sfns = new Set<(s: TransportStatus) => void>()
  constructor(
    private net: Net,
    readonly id: string,
  ) {}
  onMessage(fn: (m: Message) => void) {
    this.fns.add(fn)
    return () => this.fns.delete(fn)
  }
  onStatus(fn: (s: TransportStatus) => void) {
    this.sfns.add(fn)
    return () => this.sfns.delete(fn)
  }
  private set(s: TransportStatus) {
    if (s === this.status) return
    this.status = s
    for (const fn of [...this.sfns]) fn(s)
  }
  connect() {
    this.set('online')
  }
  disconnect() {
    this.set('offline')
  }
  /** Network drop: the status flips without the client having asked. */
  drop() {
    this.set('offline')
  }
  deliver(m: Message) {
    for (const fn of [...this.fns]) fn(m)
  }
  send(msg: Message) {
    const text = JSON.stringify(msg)
    if (msg.t === 'ops' || msg.t === 'state') this.net.sent.push(JSON.parse(text) as Message)
    if (this.status !== 'online') return
    const { r } = this.net
    for (const [id, peer] of this.net.nodes) {
      if (id === this.id) continue
      const copies = 1 + (r.chance(this.net.dupP) ? 1 + r.int(2) : 0)
      for (let i = 0; i < copies; i++) {
        const copy = JSON.parse(text) as Message
        setTimeout(() => {
          if (peer.status === 'online' && this.net.nodes.get(id) === peer) peer.deliver(copy)
        }, r.int(this.net.maxDelay + 1))
      }
    }
  }
}

/** A storage adapter that keeps its value in memory and answers a tick late, like IndexedDB. */
function memoryCache(): StorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v) }
}

/** Structural invariants of a converged document: nothing hangs off a record that is gone. */
function orphans(store: Record<string, unknown>): string[] {
  const bad: string[] = []
  const rec = (id: unknown) => store[id as string] as Record<string, unknown> | undefined
  for (const r of Object.values(store) as Record<string, unknown>[]) {
    if (r.typeName === 'shape') {
      if (rec(r.pageId)?.typeName !== 'page') bad.push(`${r.id} is on page ${r.pageId}, which does not exist`)
      const parent = rec(r.parentId)
      if (!parent || (parent.typeName !== 'page' && parent.typeName !== 'shape')) bad.push(`${r.id} has parent ${r.parentId}, which does not exist`)
      else if (parent.typeName === 'shape' && parent.pageId !== r.pageId) bad.push(`${r.id} is on a different page than its parent ${r.parentId}`)
    } else if (r.typeName === 'binding') {
      if (rec(r.fromId)?.typeName !== 'shape' || rec(r.toId)?.typeName !== 'shape') bad.push(`${r.id} binds ${r.fromId} -> ${r.toId}, and one of them does not exist`)
    }
  }
  return bad
}

function expectNoOrphans(store: Record<string, unknown>) {
  const bad = orphans(store)
  if (bad.length) throw new Error(`orphans: ${bad.slice(0, 3).join('; ')}`)
}

/** What a plain replica ends up with when it hears everything that was ever said, in any order. */
function replayOf(sent: Message[], r: Rng, extra: SyncDocState[] = []): Record<string, unknown> {
  const doc = new SyncDoc('replay')
  const msgs = sent.filter((m) => m.t === 'ops' || m.t === 'state')
  for (const s of extra) doc.mergeState(JSON.parse(JSON.stringify(s)))
  for (const m of r.shuffle(msgs)) {
    if (m.t === 'ops') doc.applyRemote(JSON.parse(JSON.stringify(m.ops)))
    else if (m.t === 'state') doc.mergeState(JSON.parse(JSON.stringify(m.state)))
  }
  return recordsOf(doc.getRecords())
}

// ---------------------------------------------------------------------------------------------
// Scenario 1a: N editors with CollabClients on a faulty in-memory network

interface Actor {
  id: string
  editor: Editor
  client: CollabClient
  transport: NetTransport
  cache?: ReturnType<typeof memoryCache>
  started: boolean
  /** The editor held a document before the client started (it came from somewhere else, which a restart reloads; the cache only knows what changed since). */
  loaded?: boolean
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Ids come from `crypto`: make them a function of the seed, so a failing seed is the same run every time. */
function seedIds(seed: number) {
  const ids = new Rng(seed ^ 0x5bd1e995)
  vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => (a.forEach((_, i) => (a[i] = ids.int(256))), a) })
  // Reconnect jitter and the like.
  const jitter = new Rng(seed ^ 0x27d4eb2f)
  vi.spyOn(Math, 'random').mockImplementation(() => jitter.f())
}

async function runNet(seed: number) {
  vi.useFakeTimers()
  seedIds(seed)
  const r = new Rng(seed)
  const net = new Net(r, r.pick([0, 5, 40, 300]), r.pick([0, 0.1, 0.4]))
  const n = r.range(2, 5)
  const actors: Actor[] = []
  const mk = (i: number, id = `c${i}`, cache = r.chance(0.5) ? memoryCache() : undefined): Actor => {
    const editor = createEditor({ clientId: id })
    const transport = net.transport(id)
    const client = new CollabClient(editor, transport, { room: 'r', cache })
    return { id, editor, client, transport, cache, started: false }
  }
  for (let i = 0; i < n; i++) {
    const a = mk(i)
    // Some editors already hold a document of their own before they ever connect.
    if (r.chance(0.3)) {
      for (let k = 0; k < r.range(1, 4); k++) randomEdit(r, a.editor)
      a.loaded = true
    }
    actors.push(a)
  }
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const steps = r.range(20, 90)
  for (let step = 0; step < steps; step++) {
    const a = r.pick(actors)
    const roll = r.int(100)
    // step ${step} ${a.id} roll ${roll} started=${a.started} ${a.transport.status} pages=${a.editor.getPages().map((p) => p.id.slice(5, 9))}`)
    if (!a.started) {
      if (roll < 40) {
        a.client.start()
        a.started = true
      }
    } else if (roll < 6) {
      // The network drops, or comes back.
      if (a.transport.status === 'online') a.transport.drop()
      else a.transport.connect()
    } else if (roll < 9 && a.cache && (!a.loaded || [...a.cache.data.keys()].some((k) => k.startsWith('canvasflow:sync:')))) {
      // A restart from the cache (graceful: the replica is written on the way out).
      a.client.stop()
      a.editor.dispose()
      net.nodes.delete(a.id)
      // The cache write is asynchronous: a process restart takes longer than that.
      await advance(0)
      const fresh = mk(0, a.id, a.cache)
      Object.assign(a, fresh, { started: true })
      a.client.start()
    } else if (roll < 11 && !a.cache) {
      // A restart without a cache: a new client with a new id, blank. Whatever it held that nobody else heard is gone with
      // it (that is the cache's job), so it only restarts once its edits have reached a peer that is still there.
      if (a.transport.status !== 'online' || ![...net.nodes.values()].some((t) => t !== a.transport && t.status === 'online')) continue
      await advance(net.maxDelay * 2 + 100)
      if (![...net.nodes.values()].some((t) => t !== a.transport && t.status === 'online')) continue
      a.client.stop()
      a.editor.dispose()
      net.nodes.delete(a.id)
      const fresh = mk(0, `${a.id}r${step}`, undefined)
      Object.assign(a, fresh, { started: true })
      a.client.start()
    } else {
      for (let k = 0, m = r.range(1, 4); k < m; k++) randomEdit(r, a.editor)
    }
    await advance(r.pick([0, 1, 5, 20, 100]))
  }
  // Everyone comes back and the network drains.
  for (const a of actors) {
    if (!a.started) {
      a.client.start()
      a.started = true
    }
    if (a.transport.status !== 'online') a.transport.connect()
  }
  await advance(3000)
  const stores = actors.map((a) => storeOf(a.editor))
  const expected = replayOf(net.sent, r)
  for (let i = 0; i < actors.length; i++) {
    expectSame(stores[i]!, expected, `editor ${actors[i]!.id}`, 'replay')
    // The replica a client keeps is the same document as its editor shows.
    expectSame(recordsOf(actors[i]!.client.doc.getRecords()), stores[i]!, `replica ${actors[i]!.id}`, `editor ${actors[i]!.id}`)
  }
  // A shape made inside a frame or page that a peer deleted at the same time is repaired, the same way on every replica.
  expectNoOrphans(stores[0]!)
  for (const a of actors) {
    a.client.stop()
    a.editor.dispose()
  }
  vi.clearAllTimers()
}

describe('fuzz: editors over a faulty in-memory network', () => {
  it('converge on one document equal to a replay of everything said', async () => {
    await eachSeed('net', 220, runNet)
  }, 120_000)
})

// ---------------------------------------------------------------------------------------------
// Scenario 1b: the same, through a real relay server over real sockets

import { setImmediate as nextTurn, setTimeout as realSleep } from 'node:timers/promises'

const FAKE = { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as ('setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'Date')[] }

/**
 * A port nobody uses right now, below the range the system hands out to outgoing connections: a server that restarts on its port
 * would otherwise now and then find a client's own socket sitting on it.
 */
async function freePort(): Promise<number> {
  for (let tries = 0; tries < 100; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 25_000)
    const free = await new Promise<boolean>((resolve) => {
      const srv = createNetServer()
      srv.once('error', () => resolve(false))
      srv.listen(port, () => srv.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error('no free port')
}

/** Let sockets, microtasks and I/O callbacks run (virtual time does not move). */
async function settle(turns = 3) {
  for (let i = 0; i < turns; i++) await nextTurn()
}

/**
 * Drive virtual time until every transport is online (real sockets take real milliseconds to connect, which virtual turns do not
 * measure), then let the traffic that follows drain.
 */
async function untilOnline(transports: { status: TransportStatus }[]) {
  for (let i = 0; i < 400 && !transports.every((t) => t.status === 'online'); i++) {
    await run(100, 50)
    await realSleep(1)
  }
  await realSleep(5)
}

/** Advance virtual time in small steps, letting real sockets run between them. */
async function run(ms: number, step = 25) {
  for (let left = ms; left > 0; left -= step) {
    vi.advanceTimersByTime(Math.min(step, left))
    await settle()
  }
}

/** Wraps a transport: what comes in is delayed, reordered and duplicated; what goes out is logged for the replay. */
class FaultyTransport implements Transport {
  constructor(
    readonly inner: Transport,
    private r: Rng,
    private maxDelay: number,
    private dupP: number,
    private sent: Message[],
  ) {}
  get status() {
    return this.inner.status
  }
  send(msg: Message) {
    if (msg.t === 'ops' || msg.t === 'state') this.sent.push(JSON.parse(JSON.stringify(msg)) as Message)
    this.inner.send(msg)
  }
  onMessage(fn: (m: Message) => void) {
    let live = true
    const off = this.inner.onMessage((m) => {
      const text = JSON.stringify(m)
      for (let i = 0, n = 1 + (this.r.chance(this.dupP) ? 1 : 0); i < n; i++) {
        const copy = JSON.parse(text) as Message
        setTimeout(() => live && fn(copy), this.r.int(this.maxDelay + 1))
      }
    })
    return () => {
      live = false
      off()
    }
  }
  onStatus(fn: (s: TransportStatus) => void) {
    return this.inner.onStatus(fn)
  }
  connect() {
    this.inner.connect()
  }
  disconnect() {
    this.inner.disconnect()
  }
}

interface RelayActor {
  id: string
  editor: Editor
  client: CollabClient
  transport: FaultyTransport
  cache?: ReturnType<typeof memoryCache>
  started: boolean
  loaded?: boolean
}

async function runRelay(seed: number, port: number, server: ReturnType<typeof startServer>) {
  vi.useFakeTimers(FAKE)
  seedIds(seed)
  const r = new Rng(seed)
  const room = `s${seed}`
  const sent: Message[] = []
  const maxDelay = r.pick([0, 5, 60])
  const dupP = r.pick([0, 0.2])
  const n = r.range(2, 4)
  const actors: RelayActor[] = []
  const mk = (id: string, cache?: ReturnType<typeof memoryCache>): RelayActor => {
    const editor = createEditor({ clientId: id })
    const ws = new WebSocketTransport(`ws://127.0.0.1:${port}/${room}`, { maxDelay: 300 })
    const transport = new FaultyTransport(ws, r, maxDelay, dupP, sent)
    return { id, editor, client: new CollabClient(editor, transport, { room, cache }), transport, cache, started: false }
  }
  for (let i = 0; i < n; i++) {
    const a = mk(`c${i}`, r.chance(0.5) ? memoryCache() : undefined)
    if (r.chance(0.3)) {
      for (let k = 0; k < r.range(1, 4); k++) randomEdit(r, a.editor)
      a.loaded = true
    }
    actors.push(a)
  }
  const online = (a: RelayActor) => a.transport.status === 'online'
  const steps = r.range(10, 40)
  for (let step = 0; step < steps; step++) {
    const a = r.pick(actors)
    const roll = r.int(100)
    if (!a.started) {
      if (roll < 50) {
        a.client.start()
        a.started = true
      }
    } else if (roll < 7) {
      // The connection drops (the transport reconnects by itself) or is cut by the client and comes back.
      if (r.chance(0.5)) (a.transport.inner as unknown as { ws: { close(): void } | null }).ws?.close()
      else if (online(a)) a.transport.disconnect()
      else a.transport.connect()
    } else if (roll < 10 && a.cache && (!a.loaded || [...a.cache.data.keys()].some((k) => k.startsWith('canvasflow:sync:')))) {
      a.client.stop()
      a.editor.dispose()
      await settle()
      const fresh = mk(a.id, a.cache)
      Object.assign(a, fresh, { started: true })
      a.client.start()
    } else {
      for (let k = 0, m = r.range(1, 4); k < m; k++) randomEdit(r, a.editor)
    }
    await run(r.pick([0, 5, 20, 80]))
  }
  for (const a of actors) {
    if (!a.started) {
      a.client.start()
      a.started = true
    }
    a.transport.connect()
  }
  const joined = () => actors.every((a) => a.transport.status === 'online') && server.rooms.get(room)?.clients.size === actors.length
  for (let i = 0; i < 600 && !joined(); i++) {
    await run(100, 50)
    await realSleep(2)
  }
  if (!joined()) throw new Error(`clients never rejoined: ${actors.map((a) => `${a.id}:${a.transport.status}`)} server count ${server.rooms.get(room)?.clients.size}`)
  await realSleep(5)
  // Let reconnects, hellos and states drain until every editor shows the same thing (or give up).
  const same = () => {
    const first = canon(storeOf(actors[0]!.editor))
    return actors.every((a) => canon(storeOf(a.editor)) === first)
  }
  for (let i = 0; i < 60 && !(i > 12 && same()); i++) await run(250, 50)
  await run(1500, 50)
  const stores = actors.map((a) => storeOf(a.editor))
  const expected = replayOf(sent, r)
  const roomDoc = server.rooms.get(room)?.doc
  for (let i = 0; i < actors.length; i++) {
    expectSame(stores[i]!, expected, `editor ${actors[i]!.id}`, 'replay')
    if (roomDoc) expectSame(stores[i]!, recordsOf(roomDoc.getRecords()), `editor ${actors[i]!.id}`, 'server room')
  }
  expectNoOrphans(stores[0]!)
  for (const a of actors) {
    a.client.stop()
    a.editor.dispose()
  }
  await run(100)
  vi.clearAllTimers()
  vi.useRealTimers()
}

describe('fuzz: editors through a real relay server', () => {
  it('converge on the server document and on a replay of everything said', async () => {
    const port = await freePort()
    const server = startServer({ port, log: () => {}, maxMessagesPerSecond: 0, maxRooms: 1e9 })
    await settle(10)
    try {
      await eachSeed('relay', 300, (seed) => runRelay(seed, port, server))
    } finally {
      vi.useRealTimers()
      await server.close()
    }
  }, 120_000)
})

// ---------------------------------------------------------------------------------------------
// Scenario 2: the Convex adapter on the fake Convex, with compaction running at random

/** A transport as a protocol v1 client would use it: no `v`, and real nulls written the old way (plain `null`, no tag). */
class LegacyTransport implements Transport {
  constructor(readonly inner: Transport) {}
  get status() {
    return this.inner.status
  }
  send(msg: Message) {
    const m = { ...msg } as Message & { v?: number }
    delete m.v
    if (m.t === 'ops') m.ops = toLegacyOps(m.ops)
    else if (m.t === 'state') m.state = toLegacyState(m.state)
    this.inner.send(m)
  }
  onMessage(fn: (m: Message) => void) {
    return this.inner.onMessage(fn)
  }
  onStatus(fn: (s: TransportStatus) => void) {
    return this.inner.onStatus(fn)
  }
  connect() {
    this.inner.connect()
  }
  disconnect() {
    this.inner.disconnect()
  }
}

/** The same document with every `null` field left out: how a room with a protocol v1 client in it reads a real null. */
function withoutNulls(store: Record<string, unknown>): Record<string, unknown> {
  const strip = (v: unknown): unknown => {
    if (!v || typeof v !== 'object') return v
    if (Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, k === 'props' || k === 'meta' ? strip(x) : x]))
  }
  return Object.fromEntries(Object.entries(store).map(([id, rec]) => [id, strip(rec)]))
}

interface CxEnv {
  cx: FakeConvex
  /** Every function call runs one at a time, like Convex's serializable transactions; what a client does in between is up to chance. */
  queue: Promise<unknown>
  subs: Set<{ fn: unknown; args: unknown; cb: (v: unknown) => void; last?: string; busy: boolean; up: () => boolean }>
  pushes: { kind: 'ops' | 'state'; payload: string }[]
  errors: unknown[]
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function serial<T>(env: CxEnv, fn: () => Promise<T>): Promise<T> {
  const p = env.queue.then(fn, fn)
  env.queue = p.catch(() => {})
  return p
}

function notify(env: CxEnv) {
  for (const sub of env.subs) void evaluate(env, sub)
}

async function evaluate(env: CxEnv, sub: CxEnv['subs'] extends Set<infer S> ? S : never) {
  if (sub.busy || !sub.up()) return
  sub.busy = true
  try {
    const value = await serial(env, () => env.cx.run(sub.fn as never, sub.args))
    const text = JSON.stringify(value)
    if (text !== sub.last && env.subs.has(sub)) {
      sub.last = text
      sub.cb(value)
    }
  } catch {
    // a failing subscription is simply not updated
  } finally {
    sub.busy = false
  }
}

/** A client of the fake Convex with a network of its own: calls take a random time, and while it is down queries fail and mutations wait. */
function convexClient(env: CxEnv, r: Rng, maxDelay: number) {
  const net = { up: true, waiters: [] as (() => void)[] }
  const delay = () => sleep(r.int(maxDelay + 1))
  const whenUp = () => (net.up ? Promise.resolve() : new Promise<void>((resolve) => net.waiters.push(resolve)))
  const client: ConvexClientLike = {
    async query(fn, args) {
      await delay()
      if (!net.up) throw new Error('offline')
      return serial(env, () => env.cx.run(fn, args))
    },
    async mutation(fn, args) {
      await delay()
      await whenUp()
      if (fn === env.cx.fns.push) env.pushes.push({ kind: args.kind, payload: args.payload })
      const out = await serial(env, () => env.cx.run(fn, args))
      notify(env)
      return out
    },
    onUpdate(fn, args, cb) {
      const sub = { fn, args, cb, busy: false, up: () => net.up } as CxEnv['subs'] extends Set<infer S> ? S : never
      env.subs.add(sub)
      void delay().then(() => evaluate(env, sub))
      return () => void env.subs.delete(sub)
    },
  }
  return {
    client,
    net,
    setUp(up: boolean) {
      net.up = up
      if (up) {
        for (const w of net.waiters.splice(0)) w()
        notify(env)
      }
    },
  }
}

/** A snapshot of an earlier version, with real content in it (a few shapes, pages, nulls), built the way a client would have. */
function oldBoard(r: Rng): SyncDocState {
  const e = createEditor({ clientId: 'old' })
  for (let i = 0; i < r.range(2, 8); i++) randomEdit(r, e)
  const doc = new SyncDoc('old')
  doc.fromLocalDiff({ added: Object.fromEntries(e.store.all().map((rec) => [rec.id, rec])), updated: {}, removed: {} })
  e.dispose()
  return doc.getState()
}

function cutText(text: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + size)
    const c = text.charCodeAt(end - 1)
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end++
    out.push(text.slice(i, end))
    i = end
  }
  return out
}

/** What a fresh client ends up with: the records (all pages of them), then the log after them. */
async function convexView(cx: FakeConvex): Promise<Record<string, unknown>> {
  const { state, seq } = await cx.loadAll()
  const doc = new SyncDoc('view')
  doc.mergeState(state)
  for (let after = seq; ; ) {
    const pulled = await cx.call('pull', { room: 'r', after })
    if (pulled.reload) throw new Error('pull asked a fresh reader to reload')
    if (!pulled.entries.length) break
    for (const e of pulled.entries) {
      if (e.kind === 'state') doc.mergeState(JSON.parse(e.payload))
      else doc.applyRemote(JSON.parse(e.payload))
      after = e.seq
    }
  }
  return recordsOf(doc.getRecords())
}

async function runConvex(seed: number) {
  vi.useFakeTimers(FAKE)
  seedIds(seed)
  const r = new Rng(seed)
  const cx = fakeConvex(
    {
      compactEvery: r.pick([1, 2, 3, 7, 1_000_000]),
      compactBatch: r.pick([1, 2, 5, 200]),
      compactBytes: r.pick([1, 3000, 40_000, 4_000_000]),
      snapshotChunkBytes: r.pick([500, 2000, 900_000]),
      loadInlineBytes: r.pick([300, 4000, 4_000_000]),
    },
    undefined,
    { readBytes: 2 * 1024 * 1024 },
  )
  const env: CxEnv = { cx, queue: Promise.resolve(), subs: new Set(), pushes: [], errors: [] }
  // The room may begin in an older format, with a board and a log behind it.
  tagLookalikes = true
  const base: SyncDocState[] = []
  const format = r.pick(['fresh', 'fresh', 'legacy', 'chunked'] as const)
  if (format !== 'fresh') {
    const old = oldBoard(r)
    base.push(old)
    if (format === 'legacy') cx.seed('cf_snapshots', [{ room: 'r', upToSeq: 3, state: JSON.stringify(old) }])
    else {
      const parts = cutText(JSON.stringify(old), r.pick([300, 1500, 900_000]))
      cx.seed('cf_snapshot_chunks', parts.map((data, seq) => ({ room: 'r', generation: 1, seq, bytes: Buffer.byteLength(data), data })))
      cx.seed('cf_snapshot_heads', [{ room: 'r', generation: 1, upToSeq: 3, chunks: parts.length, bytes: parts.reduce((n, p) => n + Buffer.byteLength(p), 0) }])
    }
  }
  const mixed = r.chance(0.35)
  // Some rooms also have a peer pushing nonsense straight into the log.
  const hostile = r.chance(0.3)
  if (hostile) nulls = false
  tagLookalikes = !mixed && !hostile
  const n = r.range(2, 4)
  const maxDelay = r.pick([0, 10, 120])
  interface CxActor {
    id: string
    editor: Editor
    client: CollabClient
    transport: ConvexTransport
    link: ReturnType<typeof convexClient>
    cache?: ReturnType<typeof memoryCache>
    legacy: boolean
    started: boolean
  }
  const actors: CxActor[] = []
  const mk = (id: string, legacy: boolean, cache?: ReturnType<typeof memoryCache>): CxActor => {
    const editor = createEditor({ clientId: id })
    const link = convexClient(env, r, maxDelay)
    const transport = new ConvexTransport(link.client, cx.fns as never, 'r', { maxPushBytes: r.pick([3000, 40_000, 400_000]), onError: (e) => env.errors.push(e), presenceInterval: 5000 })
    const client = new CollabClient(editor, legacy ? new LegacyTransport(transport) : transport, { room: 'r', cache })
    return { id, editor, client, transport, link, cache, legacy, started: false }
  }
  for (let i = 0; i < n; i++) actors.push(mk(`c${i}`, mixed && i === 0, r.chance(0.5) ? memoryCache() : undefined))
  const compact = () => void serial(env, () => cx.call('compact', { room: 'r' })).then(() => notify(env), () => {})
  const steps = r.range(10, 45)
  for (let step = 0; step < steps; step++) {
    const a = r.pick(actors)
    const roll = r.int(100)
    if (!a.started) {
      if (roll < 55) {
        a.client.start()
        a.started = true
      }
    } else if (roll < 8) a.link.setUp(!a.link.net.up)
    else if (roll < 12 && a.cache) {
      a.client.stop()
      a.editor.dispose()
      await vi.advanceTimersByTimeAsync(0)
      const fresh = mk(a.id, a.legacy, a.cache)
      Object.assign(a, fresh, { started: true })
      a.client.start()
    } else if (roll < 22) compact()
    else if (hostile && roll < 40) {
      const msg = evilMessage(r, [])
      const kind = r.chance(0.5) ? ('ops' as const) : ('state' as const)
      const payload = (() => {
        try {
          return JSON.stringify(kind === 'ops' ? (msg as { ops: unknown }).ops : (msg as { state: unknown }).state)
        } catch {
          return undefined
        }
      })()
      if (payload !== undefined) {
        env.pushes.push({ kind, payload })
        void serial(env, () => cx.call('push', { room: 'r', clientId: 'evil', kind, payload })).then(() => notify(env), () => {})
      }
    } else for (let k = 0, m = r.range(1, 4); k < m; k++) randomEdit(r, a.editor)
    await vi.advanceTimersByTimeAsync(r.pick([0, 2, 20, 100, 700]))
  }
  for (const a of actors) {
    if (!a.started) {
      a.client.start()
      a.started = true
    }
    a.link.setUp(true)
  }
  const same = () => {
    const first = canon(storeOf(actors[0]!.editor))
    return actors.every((a) => canon(storeOf(a.editor)) === first)
  }
  // (A client whose loads kept failing backs off up to 30 s between tries.)
  for (let i = 0; i < 400 && !(i > 10 && same()); i++) await vi.advanceTimersByTimeAsync(300)
  await vi.advanceTimersByTimeAsync(3000)
  // The server side: whatever state compaction is in, a fresh reader sees exactly what was pushed ...
  const pushed = env.pushes.map((p) => ({ ...p }))
  const expected = (() => {
    const doc = new SyncDoc('replay')
    for (const b of base) doc.mergeState(JSON.parse(JSON.stringify(b)))
    for (const p of r.shuffle(pushed)) {
      if (p.kind === 'state') doc.mergeState(JSON.parse(p.payload))
      else doc.applyRemote(JSON.parse(p.payload))
    }
    return recordsOf(doc.getRecords())
  })()
  expectSame(await serial(env, () => convexView(cx)), expected, 'a fresh reader', 'replay of the pushes')
  // ... and still does once compaction has folded the whole log.
  await serial(env, () => cx.drain('r', 5000))
  expectSame(await serial(env, () => convexView(cx)), expected, 'a fresh reader after compaction', 'replay of the pushes')
  // The clients: one document, equal to the server's (a v1 client in the room reads a real null as cleared, so nulls are not compared then).
  const norm = mixed ? withoutNulls : (x: Record<string, unknown>) => x
  if (hostile) {
    // What a peer pushed is cleaned on the way into an editor, so the editors are compared with each other, and must hold usable records.
    for (const a of actors.slice(1)) expectSame(storeOf(a.editor), storeOf(actors[0]!.editor), `editor ${a.id}`, `editor ${actors[0]!.id}`)
    for (const rec of Object.values(storeOf(actors[0]!.editor)) as Record<string, unknown>[]) {
      const why = brokenRecord(rec)
      if (why) throw new Error(`${why}: ${canon(rec).slice(0, 300)}`)
    }
    expectPrototypesClean()
  } else {
    for (const a of actors) expectSame(norm(storeOf(a.editor)), norm(expected), `editor ${a.id}`, 'replay of the pushes')
    expectNoOrphans(storeOf(actors[0]!.editor))
  }
  // A query made while the link was down fails by design, and a load that compaction keeps moving under (pages of a few hundred
  // bytes, a fold after every push) gives up and retries by itself; anything else the transport reports is a bug.
  const unexpected = env.errors.filter((e) => !(e instanceof Error && (e.message === 'offline' || e.message.includes('kept changing while it loaded'))))
  if (unexpected.length) throw new Error(`transport errors: ${unexpected.slice(0, 3).map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`)
  for (const a of actors) {
    a.client.stop()
    a.editor.dispose()
  }
  await vi.advanceTimersByTimeAsync(100)
  vi.clearAllTimers()
  vi.useRealTimers()
  tagLookalikes = true
  nulls = true
}

describe('fuzz: the Convex adapter with compaction at random', () => {
  it('keeps every client, and a fresh reader, equal to a replay of everything pushed', async () => {
    await eachSeed('convex', 350, runConvex)
  }, 120_000)
})

// ---------------------------------------------------------------------------------------------
// Scenario 3: the relay server with a data directory, restarts, tombstone compaction and room names that differ only in case

/** Ask a room what it holds, the way a client does: connect, say hello, read the state the server answers with. */
function probeRoom(port: number, room: string): Promise<SyncDocState> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/${room}`)
    const timer = globalThis.setTimeout(() => reject(new Error(`room ${room} did not answer a hello`)), 5000)
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', from: 'probe', room, v: 2 }))
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Message
      if (m.t !== 'state') return
      globalThis.clearTimeout(timer)
      ws.close()
      resolve(m.state)
    }
    ws.onerror = () => reject(new Error('probe socket error'))
  })
}

const liveOf = (state: SyncDocState) => {
  const doc = new SyncDoc('live')
  doc.mergeState(JSON.parse(JSON.stringify(state)))
  return recordsOf(doc.getRecords())
}

async function runPersist(seed: number) {
  vi.useFakeTimers(FAKE)
  seedIds(seed)
  const r = new Rng(seed)
  const dir = mkdtempSync(join(tmpdir(), 'cf-fuzz-'))
  try {
    const names = r.pick([['Room'], ['Room', 'room'], ['ROOM', 'Room', 'room'], ['A-b_C', 'a-B_c'], ['x', 'X', 'x1']])
    const ttl = r.pick([undefined, 150, 3000] as const)
    const port = await freePort()
    const open = () => startServer({ port, dataDir: dir, tombstoneTtlMs: ttl, log: (m) => ENV.FUZZ_PROGRESS && process.stderr.write(`  server: ${m}\n`), maxMessagesPerSecond: 0, maxRooms: 1e9 })
    const uncaught = (e: Error) => process.stderr.write(`  UNCAUGHT ${e.message}\n`)
    process.on('uncaughtException', uncaught)
    let server = open()
    await settle(10)
    interface PActor {
      id: string
      room: string
      editor: Editor
      client: CollabClient
      transport: WebSocketTransport
      sent: Message[]
    }
    const sentBy = new Map<string, Message[]>(names.map((n) => [n, []]))
    const actors: PActor[] = []
    for (const room of names) {
      for (let i = 0; i < r.range(1, 2); i++) {
        const id = `${room}.${i}`
        const editor = createEditor({ clientId: id })
        const ws = new WebSocketTransport(`ws://127.0.0.1:${port}/${room}`, { maxDelay: 300 })
        const sent = sentBy.get(room)!
        const transport = new Proxy(ws, {
          get(target, prop, recv) {
            if (prop !== 'send') return Reflect.get(target, prop, target)
            return (msg: Message) => {
              if (msg.t === 'ops' || msg.t === 'state') sent.push(JSON.parse(JSON.stringify(msg)) as Message)
              target.send(msg)
            }
          },
        })
        const client = new CollabClient(editor, transport, { room })
        actors.push({ id, room, editor, client, transport, sent })
      }
    }
    for (const a of actors) a.client.start()
    const steps = r.range(10, 35)
    for (let step = 0; step < steps; step++) {
      const roll = r.int(100)
      if (roll < 14) {
        // The server goes away and comes back from its data directory. What it held must still be there.
        const before = new Map<string, Record<string, unknown>>()
        for (const room of names) {
          const doc = server.rooms.get(room)?.doc
          if (doc) before.set(room, recordsOf(doc.getRecords()))
        }
        await server.close()
        await settle(5)
        server = open()
        await settle(10)
        for (const room of names) {
          const was = before.get(room)
          if (!was) continue
          const now = liveOf(await probeRoom(port, room))
          for (const [id, rec] of Object.entries(was)) if (canon(now[id]) !== canon(rec)) throw new Error(`after a restart room ${room} lost or changed ${id}: ${canon(rec).slice(0, 200)} -> ${now[id] === undefined ? '(absent)' : canon(now[id]).slice(0, 200)}`)
        }
      } else if (roll < 22) {
        const a = r.pick(actors)
        if (r.chance(0.5)) (a.transport as unknown as { ws: { close(): void } | null }).ws?.close()
        else if (a.transport.status === 'online') a.transport.disconnect()
        else a.transport.connect()
      } else {
        const a = r.pick(actors)
        for (let k = 0, m = r.range(1, 4); k < m; k++) randomEdit(r, a.editor)
      }
      // Now and then a long quiet spell: tombstones age past the TTL while the server keeps the room.
      await run(r.chance(0.12) ? r.pick([200, 1500, 6000]) : r.pick([0, 5, 30, 120]), 100)
    }
    for (const a of actors) a.transport.connect()
    const groups = new Map<string, PActor[]>()
    for (const a of actors) groups.set(a.room, [...(groups.get(a.room) ?? []), a])
    // "Online" on a client can be a socket the server has just closed: wait until the server itself counts everyone in.
    const joined = () => actors.every((a) => a.transport.status === 'online') && [...groups].every(([room, g]) => server.rooms.get(room)?.clients.size === g.length)
    for (let i = 0; i < 600 && !joined(); i++) {
      await run(100, 50)
      await realSleep(2)
    }
    if (!joined()) {
      const inner = (a: PActor) => a.transport as unknown as { closed: boolean; timer: unknown; ws: { readyState: number } | null; attempts: number }
      throw new Error(
        `clients never rejoined: ${actors.map((a) => `${a.id}:${a.transport.status} closed=${inner(a).closed} timer=${inner(a).timer !== null} ws=${inner(a).ws?.readyState} attempts=${inner(a).attempts}`)} server counts ${[...groups.keys()].map((room) => `${room}:${server.rooms.get(room)?.clients.size}`)}; a probe says: ${await probeRoom(port, 'zz').then(() => 'answers', (e) => String(e))}`,
      )
    }
    await realSleep(5)
    const converged = () =>
      [...groups.values()].every((g) => {
        const first = canon(storeOf(g[0]!.editor))
        return g.every((a) => canon(storeOf(a.editor)) === first)
      })
    for (let i = 0; i < 60 && !(i > 12 && converged()); i++) await run(250, 50)
    await run(1500, 50)
    // Compare what the server holds with what every client shows.
    const heldByServer = new Map<string, Record<string, unknown>>()
    for (const room of names) {
      const group = groups.get(room)
      if (!group) continue
      const oracle = replayOf(sentBy.get(room)!, r)
      const live = recordsOf(server.rooms.get(room)?.doc.getRecords() ?? [])
      heldByServer.set(room, live)
      // With a TTL the server forgets old tombstones. A client that was away longer and still held the shape brings it back on the
      // server (the documented trade-off), while a client that kept the tombstone never sees it return, so server and clients
      // may differ about deleted shapes. A record someone still has alive must never be lost or changed, anywhere.
      for (const [id, rec] of Object.entries(oracle))
        if (canon(live[id]) !== canon(rec)) {
          const raw = server.rooms.get(room)?.doc.getState().records[id]
          const history = sentBy
            .get(room)!
            .map((m, i) => {
              if (m.t === 'ops') return m.ops.filter((o) => o.id === id).map((o) => `#${i} ${m.from} ${o.t} ${JSON.stringify(o.t === 'del' ? o.stamp : o.t === 'put' ? o.create : '')}`)
              if (m.t === 'state') return m.state.records[id] ? [`#${i} ${m.from} state create=${JSON.stringify(m.state.records[id]!.create)} del=${JSON.stringify(m.state.records[id]!.deleted)}`] : []
              return []
            })
            .flat()
          throw new Error(`server room ${room} (ttl ${ttl}, rooms ${[...server.rooms.keys()]}) lost or changed ${id}: ${canon(rec).slice(0, 120)} -> ${live[id] === undefined ? '(absent)' : canon(live[id]).slice(0, 120)}; server record ${raw ? JSON.stringify({ create: raw.create, deleted: raw.deleted }) : 'none'}\n${history.slice(0, 30).join('\n')}`)
        }
      for (const a of group) {
        const store = storeOf(a.editor)
        if (ttl === undefined) expectSame(store, live, `editor ${a.id}`, `server room ${room}`)
        // A record is gone only if someone deleted it; with a TTL a deleted one may come back, but a live one never goes.
        for (const [id, rec] of Object.entries(oracle)) if (canon(store[id]) !== canon(rec)) throw new Error(`editor ${a.id} lost or changed ${id} in room ${room}: ${canon(rec).slice(0, 200)} -> ${store[id] === undefined ? '(absent)' : canon(store[id]).slice(0, 200)}`)
        if (ttl === undefined) expectSame(store, oracle, `editor ${a.id}`, 'replay')
      }
    }
    for (const a of actors) {
      a.client.stop()
      a.editor.dispose()
    }
    await run(100)
    const before = heldByServer
    await server.close()
    // On disk: one file per room name, even when the names differ only in case.
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
    for (const room of names) if (before.get(room) && Object.keys(before.get(room)!).length && !files.includes(roomFileName(room))) throw new Error(`room ${room} was not saved as ${roomFileName(room)} (files: ${files.join(', ')})`)
    if (new Set(files.map((f) => f.toLowerCase())).size !== files.length) throw new Error(`two rooms share a file: ${files.join(', ')}`)
    server = open()
    await settle(10)
    for (const room of names) {
      const was = before.get(room)
      if (!was) continue
      const now = liveOf(await probeRoom(port, room))
      expectSame(now, was, `room ${room} after the last restart`, `room ${room} before it`)
    }
    await server.close()
  } finally {
    process.removeAllListeners('uncaughtException')
    vi.clearAllTimers()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('fuzz: the relay server with a data directory', () => {
  it('keeps every live record through restarts and tombstone compaction, one room per name', async () => {
    await eachSeed('persist', 150, runPersist)
  }, 120_000)
})

// ---------------------------------------------------------------------------------------------
// Scenario 4: hostile peers

const PROTOTYPE_KEYS = Object.getOwnPropertyNames(Object.prototype).sort().join()

/** Nothing a peer sent may leave a mark on the shared prototypes. */
function expectPrototypesClean() {
  if (Object.getOwnPropertyNames(Object.prototype).sort().join() !== PROTOTYPE_KEYS) throw new Error(`Object.prototype changed: ${Object.getOwnPropertyNames(Object.prototype)}`)
  const probe = {} as Record<string, unknown>
  for (const k of ['polluted', 'evil', 'x', 'c', 'id', 'values', 'stamps', 'create', 'deleted', 'props', 'text', 'isAdmin']) if (k in probe) throw new Error(`a plain object now has "${k}" (prototype pollution)`)
  if (([] as unknown as Record<string, unknown>).polluted !== undefined) throw new Error('Array.prototype polluted')
}

const EVIL_IDS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype', 'document', 'shape:evil', 'page:evil', '', 'a.b', '__cfNull', 'x'.repeat(5000)]
const EVIL_KEYS = ['__proto__', 'constructor', 'prototype', 'props.__proto__', 'meta.__proto__', 'props.constructor', 'id', 'typeName', 'props', 'meta', 'x', 'y', 'rotation', 'opacity', 'locked', 'groupIds', 'parentId', 'pageId', 'index', 'type', 'props.x', 'props.a.b', 'toString', '', 'props.', '.props', 'name', 'props.polluted']

const bigThings = new Map<string, unknown>()
/** Built once and shared: hostile values are big, and nothing may change a message it was given. */
function cached<T>(key: string, make: () => T): T {
  if (!bigThings.has(key)) bigThings.set(key, make())
  return bigThings.get(key) as T
}

function deep(n: number, leaf: unknown = 1): unknown {
  return cached(`deep${n}:${String(leaf)}`, () => {
    let v: unknown = leaf
    for (let i = 0; i < n; i++) v = { a: v }
    return v
  })
}
const longText = (n: number) => cached(`text${n}`, () => 'x'.repeat(n))

function evilNumber(r: Rng): unknown {
  return r.pick([NaN, Infinity, -Infinity, -0, 0, -1, 1.5, 2 ** 31, 2 ** 48, 2 ** 53, 2 ** 53 - 1, Number.MAX_VALUE, 1e308, 'NaN', '1', null, undefined, true, [], {}, 7])
}

function evilStamp(r: Rng): unknown {
  if (r.chance(0.3)) return r.pick([null, undefined, 5, 'x', [], {}, { c: 1 }, { id: 'x' }])
  return { c: r.chance(0.5) ? r.int(100) : evilNumber(r), id: r.chance(0.7) ? r.pick(['evil', 'c0', 'c1', '__proto__', '']) : evilNumber(r) }
}

function evilValue(r: Rng, depth = 0): unknown {
  switch (r.int(depth > 1 ? 12 : 17)) {
    case 0:
      return evilNumber(r)
    case 1:
      return null
    case 2:
      return longText(r.pick([0, 10, 5000, 50_000]))
    case 3:
      return deep(r.pick([10, 63, 64, 65, 200, 5000]))
    case 4:
      return JSON.parse('{"__proto__":{"polluted":1,"isAdmin":true},"constructor":{"prototype":{"evil":1}}}')
    case 5:
      return { __cfNull: true }
    case 6:
      return { __cfNull: { v: deep(70) } }
    case 7:
      return { __cfNull: {} }
    case 8:
      return []
    case 9:
      return 'javascript:alert(1)'
    case 10:
      return '</svg><script>alert(1)</script>'
    case 11:
      return r.pick([true, false, 0, 1, -1, 'red', '#fff', 'url(#x)'])
    case 12:
      return [evilValue(r, depth + 1), evilValue(r, depth + 1)]
    case 13:
      return { k: evilValue(r, depth + 1) }
    case 14:
      return Object.create({ inherited: 1 })
    default:
      return Array.from({ length: 3 }, () => evilValue(r, depth + 1))
  }
}

function evilFields(r: Rng): unknown {
  if (r.chance(0.15)) return r.pick([null, 5, 'x', [], [[1, 2]], true])
  const out: Record<string, unknown> = {}
  for (let i = 0; i < r.range(0, 5); i++) {
    const k = r.pick(EVIL_KEYS)
    if (k === '__proto__') Object.defineProperty(out, k, { value: [evilValue(r), evilStamp(r)], enumerable: true, configurable: true, writable: true })
    else out[k] = r.chance(0.1) ? evilValue(r) : [evilValue(r), evilStamp(r)]
  }
  return out
}

function evilOp(r: Rng): unknown {
  if (r.chance(0.1)) return r.pick([null, 5, 'x', [], undefined, [1, 2, 3]])
  const t = r.pick(['put', 'patch', 'del', 'put', 'patch', 'boom', 5, undefined])
  const id = r.chance(0.6) ? r.pick(EVIL_IDS) : r.chance(0.8) ? `shape:e${r.int(5)}` : evilValue(r)
  return { t, id, create: evilStamp(r), stamp: evilStamp(r), fields: evilFields(r) }
}

function evilRecordState(r: Rng): unknown {
  if (r.chance(0.1)) return r.pick([null, 5, 'x', [], { values: 5 }, { values: {}, stamps: 5 }])
  const values: Record<string, unknown> = {}
  const stamps: Record<string, unknown> = {}
  for (let i = 0; i < r.range(0, 6); i++) {
    const k = r.pick(EVIL_KEYS)
    const v = r.chance(0.3) ? r.pick(['shape', 'page', 'binding', 'asset', 'document', 'instance', 5, null]) : evilValue(r)
    Object.defineProperty(values, k, { value: k === 'typeName' && r.chance(0.7) ? r.pick(['shape', 'page', 'binding', 'asset', 'document']) : v, enumerable: true, configurable: true, writable: true })
    Object.defineProperty(stamps, k, { value: evilStamp(r), enumerable: true, configurable: true, writable: true })
  }
  return { values, stamps, create: evilStamp(r), deleted: r.chance(0.4) ? evilStamp(r) : undefined }
}

function evilState(r: Rng): unknown {
  if (r.chance(0.1)) return r.pick([null, 5, 'x', [], { records: null }, { records: [] }, { records: 'x' }])
  const records: Record<string, unknown> = {}
  for (let i = 0; i < r.range(0, 6); i++) Object.defineProperty(records, r.pick(EVIL_IDS.concat(['shape:e1', 'shape:e2'])), { value: evilRecordState(r), enumerable: true, configurable: true, writable: true })
  return { records, clock: r.chance(0.5) ? r.int(100) : evilNumber(r) }
}

function evilPresence(r: Rng): unknown {
  if (r.chance(0.2)) return r.pick([null, 5, 'x', [], { user: 5 }])
  return {
    user: r.chance(0.8) ? { id: evilValue(r), name: r.chance(0.7) ? r.pick(['<img src=x onerror=alert(1)>', longText(50_000), 'ok', '']) : evilValue(r), color: r.pick(['red', 'javascript:alert(1)', 'url(x)', '#fff', 5, '"><script>']) } : evilValue(r),
    cursor: r.chance(0.6) ? { x: evilNumber(r), y: evilNumber(r) } : evilValue(r),
    pageId: r.chance(0.6) ? r.pick(['page:x', '', longText(50_000)]) : evilValue(r),
    selectedIds: r.chance(0.6) ? cached(`ids${r.pick([0, 3, 1000, 20_000])}`, () => Array.from({ length: 1000 }, (_, i) => `shape:s${i}`)).slice(0, r.pick([0, 3, 1000])).concat(r.chance(0.2) ? (Array.from({ length: 5 }, () => evilValue(r)) as string[]) : []) : evilValue(r),
    viewport: { x: evilNumber(r), y: evilNumber(r), w: evilNumber(r), h: evilNumber(r) },
    laser: r.chance(0.5) ? Array.from({ length: r.pick([0, 5, 300]) }, () => ({ x: r.chance(0.8) ? 1 : evilNumber(r), y: 2, t: 3 })) : evilValue(r),
    tool: r.chance(0.7) ? 'select' : evilValue(r),
    editingId: r.chance(0.5) ? null : evilValue(r),
    time: evilNumber(r),
  }
}

/** One message from a peer that means no good. */
function evilMessage(r: Rng, honest: string[]): unknown {
  // (A message that claims an honest client's id is ignored by that client and read by the rest: nothing but impersonation can do that, on any transport.)
  const from = r.chance(0.85) ? r.pick(['evil', 'evil2', '__proto__', 'constructor', '', 'x'.repeat(10_000)]) : evilValue(r)
  const base = r.pick(['hello', 'state', 'ops', 'presence', 'bye', 'hello', 'state', 'ops', 'ops', 'nope', 5, undefined])
  const msg: Record<string, unknown> = { t: base, from }
  if (r.chance(0.7)) msg.v = r.pick([2, 1, 99, '2', NaN, null])
  // (A directed state reaches one client only, on any transport; the others rightly differ from it, so only presence is directed.)
  if (base === 'presence' && r.chance(0.5)) msg.to = r.pick([...honest, 'evil', 5, null])
  msg.room = r.pick(['r', 'x', 5, null])
  msg.presence = evilPresence(r)
  msg.state = evilState(r)
  msg.ops = r.chance(0.1) ? evilValue(r) : Array.from({ length: r.pick([0, 1, 2, 5, 40]) }, () => evilOp(r))
  if (r.chance(0.2)) msg.server = r.pick([true, 'true', 1])
  if (r.chance(0.7)) for (const k of r.shuffle(['presence', 'state', 'ops', 'room', 'to']).slice(0, r.int(4))) delete msg[k]
  return r.chance(0.04) ? r.pick([null, 5, 'x', [], [msg], true]) : msg
}

/** Reads and exercises a document the way an app would: nothing in it may make the editor throw. */
function exercise(e: Editor, r: Rng, label: string) {
  try {
    for (const page of e.getPages()) {
      e.setCurrentPage(page.id)
      for (const s of e.getPageShapes(page.id)) {
        e.getShapePageBounds(s)
        e.getShapeGeometry(s)
        e.getSortedChildren(s.id)
      }
      exportToSvgString(e, { ids: e.getPageShapes(page.id).map((s) => s.id) })
      e.getContent(e.getPageShapes(page.id).map((s) => s.id), page.id)
    }
    for (let i = 0; i < 4; i++) randomEdit(r, e)
    e.undo()
    e.redo()
  } catch (err) {
    throw new Error(`${label} threw on a document a peer wrote: ${err instanceof Error ? (err.stack ?? err.message).split('\n').slice(0, 4).join(' | ') : String(err)}`)
  }
}

/** The kinds of things a record must be for the rest of the app to read it. */
function brokenRecord(rec: Record<string, unknown>): string | null {
  const isObj = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)
  if (typeof rec.id !== 'string' || !rec.id) return 'no id'
  if (rec.typeName === 'shape') {
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
    if (typeof rec.type !== 'string' || typeof rec.pageId !== 'string' || typeof rec.parentId !== 'string' || typeof rec.index !== 'string') return 'shape with a field of the wrong kind'
    if (!num(rec.x) || !num(rec.y) || !num(rec.rotation) || !num(rec.opacity)) return 'shape with a number that is not one'
    if (typeof rec.locked !== 'boolean' || typeof rec.hidden !== 'boolean' || !Array.isArray(rec.groupIds) || !isObj(rec.props) || !isObj(rec.meta)) return 'shape with a flag, list or object of the wrong kind'
  } else if (rec.typeName === 'page') {
    if (typeof rec.name !== 'string' || typeof rec.index !== 'string') return 'page with a name or index of the wrong kind'
  } else if (rec.typeName === 'binding') {
    if (typeof rec.fromId !== 'string' || typeof rec.toId !== 'string' || !isObj(rec.props)) return 'binding with a field of the wrong kind'
  } else if (rec.typeName === 'asset') {
    if (!isObj(rec.props)) return 'asset without props'
  } else if (typeof rec.typeName !== 'string' || !rec.typeName) return `a record with no kind`
  return null
}

async function runHostileClients(seed: number) {
  vi.useFakeTimers()
  seedIds(seed)
  nulls = false
  tagLookalikes = false
  const r = new Rng(seed)
  const net = new Net(r, r.pick([0, 20]), 0)
  const n = r.range(2, 3)
  const actors: Actor[] = []
  for (let i = 0; i < n; i++) {
    const editor = createEditor({ clientId: `c${i}` })
    const transport = net.transport(`c${i}`)
    actors.push({ id: `c${i}`, editor, client: new CollabClient(editor, transport, { room: 'r' }), transport, started: true })
  }
  // The first client holds a document, so the others join an existing room.
  for (let k = 0; k < 4; k++) randomEdit(r, actors[0]!.editor)
  for (const a of actors) a.client.start()
  await vi.advanceTimersByTimeAsync(200)
  const honest = actors.map((a) => a.id)
  const attacks = r.range(5, 60)
  for (let i = 0; i < attacks; i++) {
    const msg = evilMessage(r, honest)
    for (const a of actors) {
      try {
        a.transport.deliver(msg as Message)
      } catch (err) {
        throw new Error(`a message from a peer made the transport throw: ${err instanceof Error ? err.message : String(err)}\n${canon(msg).slice(0, 300)}`)
      }
    }
    if (r.chance(0.4)) randomEdit(r, r.pick(actors).editor)
    await vi.advanceTimersByTimeAsync(r.pick([0, 1, 30]))
  }
  await vi.advanceTimersByTimeAsync(2000)
  expectPrototypesClean()
  // The honest editors still agree with each other, and the document is one the app can use.
  const stores = actors.map((a) => storeOf(a.editor))
  for (let i = 1; i < actors.length; i++) expectSame(stores[i]!, stores[0]!, `editor ${actors[i]!.id}`, `editor ${actors[0]!.id}`)
  for (const rec of Object.values(stores[0]!) as Record<string, unknown>[]) {
    const why = brokenRecord(rec)
    if (why) throw new Error(`${why}: ${canon(rec).slice(0, 300)}`)
  }
  for (const a of actors) exercise(a.editor, r, `editor ${a.id}`)
  // What the exercise did (a page made and undone, say) settles first: a shape drawn on a page a peer is deleting goes with it.
  await vi.advanceTimersByTimeAsync(2000)
  // Editing still works, and an edit still reaches the others: the clock was not wedged.
  const id = actors[0]!.editor.createShape({ type: 'geo', x: 1, y: 2 })
  actors[0]!.editor.updateShape({ id, x: 9 })
  await vi.advanceTimersByTimeAsync(2000)
  for (const a of actors) if ((a.editor.getShape(id) as ShapeRecord | undefined)?.x !== 9) throw new Error(`editor ${a.id} did not receive an edit made after the attack`)
  expectPrototypesClean()
  for (const a of actors) {
    a.client.stop()
    a.editor.dispose()
  }
  vi.clearAllTimers()
  nulls = true
  tagLookalikes = true
}

describe('fuzz: hostile peers against honest clients', () => {
  it('leave honest editors equal, valid and editable, and the prototypes untouched', async () => {
    await eachSeed('hostile-clients', 200, runHostileClients)
  }, 120_000)
})

// Hostile peers against a real relay server, over real sockets.

/** A raw WebSocket client that remembers how it was closed. */
function rawSocket(port: number, path: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/${path}`)
  const state = { open: false, closed: false, code: 0, reason: '' }
  ws.onopen = () => (state.open = true)
  ws.onclose = (e) => Object.assign(state, { closed: true, code: e.code, reason: e.reason })
  ws.onerror = () => {}
  return { ws, state }
}

async function waitFor(cond: () => boolean, what: string, ms = 3000) {
  for (let waited = 0; !cond() && waited < ms; waited += 2) {
    vi.advanceTimersByTime(10)
    await realSleep(2)
  }
  if (!cond()) throw new Error(`timed out waiting for ${what}`)
}

/** The text of one hostile frame: structured nonsense, or bytes that are not JSON at all. */
function hostileFrame(r: Rng, honest: string[], maxPayload: number): string | Uint8Array {
  switch (r.int(9)) {
    case 0:
      return '{"t":"ops","from":"evil","ops":[{"t":"put","id":"shape:p","create":{"c":1,"id":"evil"},"fields":{"__proto__":[{"polluted":1},{"c":1,"id":"evil"}],"props.__proto__":[{"isAdmin":true},{"c":1,"id":"evil"}],"constructor":[{"prototype":{"evil":1}},{"c":2,"id":"evil"}]}}]}'
    case 1:
      return '['.repeat(r.pick([1000, 100_000])) + ']'.repeat(r.pick([0, 1000]))
    case 2:
      return r.pick(['', '{', '{"t":', 'null', '5', '"x"', '[]', '{"t":5}', '{"t":"ops"}', '{"t":"state","from":"e","state":null}', '\u0000\ud800'])
    case 3:
      return new Uint8Array(r.pick([0, 10, 1000])).map(() => r.int(256))
    case 4:
      return JSON.stringify({ t: 'ops', from: 'evil', ops: [{ t: 'put', id: 'shape:deep', create: { c: 1, id: 'evil' }, fields: { 'props.a': [deep(r.pick([60, 70, 3000])), { c: 1, id: 'evil' }] } }] })
    case 5:
      return frameText({ t: 'hello', from: 'evil', room: 'x', presence: evilPresence(r), v: r.pick([undefined, 2, 1]) })
    case 6:
      return frameText({ t: 'presence', from: 'evil', to: r.pick(honest), presence: evilPresence(r) })
    default:
      return frameText(evilMessage(r, honest))
  }
}

/**
 * The JSON text of a generated message. `JSON.stringify` recurses, and a value thousands deep overflows the stack on some
 * Node versions (22 fails at about 4 000 levels); such a frame is sent as the same nesting written out by hand.
 */
function frameText(msg: unknown): string {
  try {
    return JSON.stringify(msg)
  } catch (err) {
    if (!(err instanceof RangeError)) throw err
    return `{"t":"ops","from":"evil","ops":[{"t":"put","id":"shape:deep","create":{"c":1,"id":"evil"},"fields":{"props.a":[${'{"a":'.repeat(5000)}1${'}'.repeat(5000)},{"c":1,"id":"evil"}]}}]}`
  }
}

async function runHostileServer(seed: number, port: number, server: ReturnType<typeof startServer>, limits: { maxPayload: number; maxClients: number }) {
  vi.useFakeTimers(FAKE)
  seedIds(seed)
  nulls = false
  tagLookalikes = false
  const r = new Rng(seed)
  const room = `h${seed}`
  const honest: { id: string; editor: Editor; client: CollabClient; transport: WebSocketTransport }[] = []
  const join = (id: string, edits = 0) => {
    const editor = createEditor({ clientId: id })
    for (let k = 0; k < edits; k++) randomEdit(r, editor)
    const transport = new WebSocketTransport(`ws://127.0.0.1:${port}/${room}`, { maxDelay: 300 })
    const client = new CollabClient(editor, transport, { room }).start()
    honest.push({ id, editor, client, transport })
    return honest[honest.length - 1]!
  }
  join('h0', 3)
  join('h1')
  await waitFor(() => honest.every((h) => h.transport.status === 'online'), 'the honest clients to connect')
  const attackers = Array.from({ length: r.range(1, 3) }, () => rawSocket(port, room))
  await waitFor(() => attackers.every((a) => a.state.open), 'the attackers to connect')
  const sendAll = (frame: string | Uint8Array) => {
    for (const a of attackers) if (a.ws.readyState === 1) a.ws.send(frame as string)
  }
  const rounds = r.range(5, 30)
  for (let i = 0; i < rounds; i++) {
    sendAll(hostileFrame(r, honest.map((h) => h.id), limits.maxPayload))
    if (r.chance(0.4)) randomEdit(r, r.pick(honest).editor)
    vi.advanceTimersByTime(r.pick([0, 5, 40]))
    await realSleep(1)
  }
  // The limits. Each closes only the offender, with the code that says why.
  const probeLimit = r.pick(['payload', 'rate', 'room', 'name', 'none'] as const)
  if (probeLimit === 'payload') {
    const big = rawSocket(port, room)
    await waitFor(() => big.state.open, 'a socket to connect')
    big.ws.send('x'.repeat(limits.maxPayload + 1))
    await waitFor(() => big.state.closed, 'the oversize frame to close its socket')
    if (big.state.code !== 1009) throw new Error(`an oversize frame closed with ${big.state.code} (${big.state.reason}), not 1009`)
  } else if (probeLimit === 'rate') {
    const flood = rawSocket(port, room)
    await waitFor(() => flood.state.open, 'a socket to connect')
    for (let i = 0; i < 500; i++) if (flood.ws.readyState === 1) flood.ws.send('{"t":"bye","from":"flood"}')
    await waitFor(() => flood.state.closed, 'the flood to be cut off')
    if (flood.state.code !== 1008) throw new Error(`a flood closed with ${flood.state.code} (${flood.state.reason}), not 1008`)
  } else if (probeLimit === 'room') {
    const extra = Array.from({ length: limits.maxClients + 1 }, () => rawSocket(port, room))
    await waitFor(() => extra.some((e) => e.state.closed), 'a socket past the room limit to be refused')
    const refused = extra.filter((e) => e.state.closed)
    if (refused.some((e) => e.state.code !== 1013)) throw new Error(`a full room closed with ${refused.map((e) => e.state.code)}, not 1013`)
    for (const e of extra) e.ws.close()
  } else if (probeLimit === 'name') {
    const bad = rawSocket(port, r.pick(['bad%20name', '..%2Fx', 'a'.repeat(129), 'x%00y', '%E0%A4%A', 'room!']))
    await waitFor(() => bad.state.closed, 'a bad room name to be refused')
    if (bad.state.code !== 1008) throw new Error(`a bad room name closed with ${bad.state.code}, not 1008`)
  }
  for (const a of attackers) a.ws.close()
  // The server is alive and the honest clients are unharmed.
  const equal = () => honest.every((h) => h.transport.status === 'online') && honest.every((h) => canon(storeOf(h.editor)) === canon(storeOf(honest[0]!.editor)))
  const drain = async (cond: () => boolean) => {
    for (let i = 0, ok = 0; i < 300 && ok < 4; i++) {
      vi.advanceTimersByTime(100)
      await realSleep(1)
      ok = cond() ? ok + 1 : 0
    }
  }
  await waitFor(() => honest.every((h) => h.transport.status === 'online'), 'the honest clients to be online')
  await drain(equal)
  const late = join('h2')
  await waitFor(() => late.transport.status === 'online', 'a late joiner to connect')
  await drain(equal)
  expectPrototypesClean()
  const stores = honest.map((h) => storeOf(h.editor))
  for (let i = 1; i < honest.length; i++) expectSame(stores[i]!, stores[0]!, `editor ${honest[i]!.id}`, `editor ${honest[0]!.id}`)
  for (const rec of Object.values(stores[0]!) as Record<string, unknown>[]) {
    const why = brokenRecord(rec)
    if (why) throw new Error(`${why}: ${canon(rec).slice(0, 300)}`)
  }
  const doc = server.rooms.get(room)?.doc
  if (!doc) throw new Error('the room is gone')
  JSON.stringify(doc.getState())
  for (const h of honest) exercise(h.editor, r, `editor ${h.id}`)
  // What the exercise did (a page made and undone, say) settles first: a shape drawn on a page a peer is deleting goes with it.
  await drain(equal)
  const id = honest[0]!.editor.createShape({ type: 'geo', x: 1, y: 2 })
  await drain(() => honest.every((h) => !!h.editor.getShape(id)))
  for (const h of honest) if (!h.editor.getShape(id)) throw new Error(`editor ${h.id} did not receive an edit made after the attack`)
  for (const h of honest) {
    h.client.stop()
    h.editor.dispose()
  }
  vi.clearAllTimers()
  vi.useRealTimers()
  nulls = true
  tagLookalikes = true
}

describe('fuzz: hostile peers against a real relay server', () => {
  it('survives them, cuts the offender off with the right code, and leaves honest clients unharmed', async () => {
    const port = await freePort()
    const limits = { maxPayload: 200_000, maxClients: 6 }
    const server = startServer({ port, log: () => {}, maxPayload: limits.maxPayload, maxClientsPerRoom: limits.maxClients, maxMessagesPerSecond: 100, maxRooms: 1e9, closeTimeoutMs: 200 })
    await settle(10)
    try {
      await eachSeed('hostile-server', 80, (seed) => runHostileServer(seed, port, server, limits))
    } finally {
      vi.useRealTimers()
      await server.close()
    }
  }, 120_000)
})

