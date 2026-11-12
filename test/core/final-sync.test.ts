import { describe, expect, it } from 'vitest'
import { SyncDoc, type SyncOp } from '../../src/core'
import type { AnyRecord } from '../../src/core'

/** mulberry32: a small seeded PRNG so a failing seed replays exactly. */
function prng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!,
    shuffle: <T>(xs: T[]): T[] => {
      const o = xs.slice()
      for (let i = o.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1))
        ;[o[i], o[j]] = [o[j]!, o[i]!]
      }
      return o
    },
  }
}

const IDS = ['shape:a', 'shape:b', 'shape:c', 'page:p']
const VALUES: unknown[] = [0, 1, 'x', 'y', true, null, { __cfNull: true }, { w: 1 }, [1, 2]]

function randomRecord(r: ReturnType<typeof prng>, id: string): AnyRecord {
  const props: Record<string, unknown> = {}
  for (const k of ['w', 'h', 'text', 'color']) if (r.next() < 0.6) props[k] = r.pick(VALUES)
  return { id, typeName: id.startsWith('page') ? 'page' : 'shape', x: r.int(5), y: r.int(5), props, meta: r.next() < 0.3 ? { n: r.int(3) } : {} } as unknown as AnyRecord
}

function mutate(r: ReturnType<typeof prng>, rec: AnyRecord): AnyRecord {
  const o = JSON.parse(JSON.stringify(rec)) as Record<string, any>
  const pick = r.int(4)
  if (pick === 0) o.x = r.int(5)
  else if (pick === 1) o.props[r.pick(['w', 'h', 'text', 'color'])] = r.pick(VALUES)
  else if (pick === 2) delete o.props[r.pick(['w', 'h', 'text', 'color'])]
  else o.meta = r.next() < 0.5 ? {} : { n: r.int(3) }
  return o as AnyRecord
}

/** Full replica state, key-sorted, so two replicas that merged the same ops compare byte for byte. */
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)])) : v
const norm = (d: SyncDoc) => JSON.stringify(sortKeys(d.getRecords().sort((a, b) => a.id.localeCompare(b.id))))
const full = (d: SyncDoc) => JSON.stringify(sortKeys(d.getState().records))

function history(seed: number, replicas: number, steps: number) {
  const r = prng(seed)
  const docs = Array.from({ length: replicas }, (_, i) => new SyncDoc(`c${i}`))
  const log: SyncOp[] = []
  for (let s = 0; s < steps; s++) {
    const d = r.pick(docs)
    const id = r.pick(IDS)
    const live = d.getRecords().find((x) => x.id === id)
    let ops: SyncOp[]
    if (!live) ops = d.fromLocalDiff({ added: { [id]: randomRecord(r, id) }, updated: {}, removed: {} })
    else if (r.next() < 0.25) ops = d.fromLocalDiff({ added: {}, updated: {}, removed: { [id]: live } })
    else ops = d.fromLocalDiff({ added: {}, updated: { [id]: [live, mutate(r, live)] }, removed: {} })
    log.push(...JSON.parse(JSON.stringify(ops)))
    // Partial, reordered, duplicated delivery to a random other replica while the history is still being made.
    if (r.next() < 0.5) {
      const to = r.pick(docs)
      const subset = r.shuffle(log).slice(0, 1 + r.int(log.length))
      to.applyRemote(JSON.parse(JSON.stringify(subset.concat(subset.slice(0, 2)))))
    }
  }
  return { r, docs, log }
}

describe('SyncDoc convergence (randomized, seeded)', () => {
  it('replicas applying the same ops in any order, with duplicates, end identical', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const { r, log } = history(seed, 3, 40)
      const fresh = Array.from({ length: 4 }, (_, i) => new SyncDoc(`fresh${i}`))
      for (const d of fresh) {
        const order = r.shuffle(log)
        // Duplicates anywhere in the stream.
        const stream = order.concat(r.shuffle(log).slice(0, r.int(log.length + 1)))
        d.applyRemote(JSON.parse(JSON.stringify(r.shuffle(stream))))
      }
      const [a, ...rest] = fresh
      for (const d of rest) {
        expect(norm(d), `seed ${seed}`).toBe(norm(a!))
        expect(full(d), `seed ${seed}`).toBe(full(a!))
      }
    }
  })

  it('the originating replicas converge to the same state once everything is exchanged', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { docs, log } = history(seed, 3, 40)
      for (const d of docs) d.applyRemote(JSON.parse(JSON.stringify(log)))
      for (const d of docs.slice(1)) {
        expect(norm(d), `seed ${seed}`).toBe(norm(docs[0]!))
        expect(full(d), `seed ${seed}`).toBe(full(docs[0]!))
      }
    }
  })

  it('partial op delivery plus full-state merges (any interleaving) matches pure op delivery', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const { r, docs, log } = history(seed, 3, 40)
      const expected = new SyncDoc('expected')
      expected.applyRemote(JSON.parse(JSON.stringify(log)))
      const joiner = new SyncDoc('joiner')
      const shuffled = r.shuffle(log)
      const cut = r.int(shuffled.length + 1)
      joiner.applyRemote(JSON.parse(JSON.stringify(shuffled.slice(0, cut))))
      // A state transfer from a replica that has seen only part of the history, then the rest of the ops.
      joiner.mergeState(JSON.parse(JSON.stringify(r.pick(docs).getState())))
      joiner.applyRemote(JSON.parse(JSON.stringify(shuffled.slice(cut))))
      // Whatever the originators had not seen is covered by the ops: bring everyone up to the full log.
      joiner.applyRemote(JSON.parse(JSON.stringify(log)))
      expect(norm(joiner), `seed ${seed}`).toBe(norm(expected))
      expect(full(joiner), `seed ${seed}`).toBe(full(expected))
    }
  })

  it('state merge is commutative, associative and idempotent', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { docs } = history(seed, 3, 40)
      const states = docs.map((d) => JSON.parse(JSON.stringify(d.getState())))
      const x = new SyncDoc('x')
      const y = new SyncDoc('y')
      for (const s of states) x.mergeState(JSON.parse(JSON.stringify(s)))
      for (const s of states.slice().reverse().concat(states)) y.mergeState(JSON.parse(JSON.stringify(s)))
      expect(full(y), `seed ${seed}`).toBe(full(x))
      expect(norm(y), `seed ${seed}`).toBe(norm(x))
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Persistence

import { TestEditor } from './helpers'
import { persistencePlugin } from '../../src/core/persistence'
import { History } from '../../src/core/store/History'
import { emptyDiff } from '../../src/core/store/diff'
import { migrateSnapshot, registerMigration, SCHEMA_VERSION } from '../../src/core/editor/migrations'
import { installPlugin, getCatalog, specToolId, type PluginManifest } from '../../src/core/plugins'

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('persistence races', () => {
  function shared(slowKey?: string, slowMs = 0) {
    const data = new Map<string, string>()
    const listeners = new Set<{ key: string; cb: () => void; owner: unknown }>()
    const tab = () => {
      const owner = {}
      const put = (k: string, v: string) => {
        data.set(k, v)
        for (const l of listeners) if (l.owner !== owner && l.key === k) l.cb()
      }
      return {
        get: (k: string) => data.get(k) ?? null,
        set: async (k: string, v: string) => {
          if (k === slowKey) await wait(slowMs)
          put(k, v)
        },
        setSync: put,
        remove: (k: string) => void data.delete(k),
        subscribe: (key: string, cb: () => void) => {
          const l = { key, cb, owner }
          listeners.add(l)
          return () => void listeners.delete(l)
        },
      }
    }
    return { data, tab }
  }
  const setup = async (storage: ReturnType<ReturnType<typeof shared>['tab']>) => {
    const p = persistencePlugin({ key: 'doc', storage, delay: 5 })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    return { p, t }
  }

  it('resolving a conflict while the side copy is still being written leaves no side copy behind', async () => {
    const s = shared('canvasflow:doc:doc:conflict', 80)
    const a = await setup(s.tab())
    const b = await setup(s.tab())
    b.t.rect(500, 500)
    a.t.rect(0, 0)
    await a.p.controller.flush()
    await wait(30)
    expect(b.p.controller.status).toBe('conflict')
    // The side-copy write is still in flight when the user picks the other tab's document.
    await b.p.controller.resolveConflict('external')
    await wait(200)
    expect(s.data.has('canvasflow:doc:doc:conflict')).toBe(false)
  })

  it('a failed save that lands while another save is already scheduled keeps one timer, so dispose stops all of them', async () => {
    let sets = 0
    const storage = {
      get: () => null,
      set: async () => {
        sets++
        await wait(20)
        throw new Error('quota')
      },
    }
    const p = persistencePlugin({ key: 'x', storage, delay: 30 })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    t.rect(0, 0) // save starts at ~30 ms and fails at ~50 ms
    await wait(40)
    t.rect(100, 0) // schedules another save for ~70 ms, before the first one has failed
    await wait(15) // ~55 ms: the failure has landed
    t.editor.dispose()
    await wait(60) // the dispose flush settles
    const atDispose = sets
    await wait(150)
    expect(sets).toBe(atDispose)
  })
})

// ---------------------------------------------------------------------------------------------
// History

describe('History', () => {
  const make = (limit: number) => {
    const state = new Map<string, number>()
    const h = new History<any>(
      (diff) => {
        for (const id in diff.added) state.set(id, diff.added[id].v)
        for (const id in diff.updated) state.set(id, diff.updated[id][1].v)
        for (const id in diff.removed) state.delete(id)
      },
      () => ({ selectedIds: [], pageId: 'p' }),
      { limit, now: () => 0 },
    )
    const set = (id: string, v: number) => {
      const prev = state.get(id)
      state.set(id, v)
      const d = emptyDiff<any>()
      if (prev === undefined) d.added[id] = { id, typeName: 't', v }
      else d.updated[id] = [{ id, typeName: 't', v: prev }, { id, typeName: 't', v }]
      h.record(d)
    }
    return { h, state, set }
  }

  it('keeps exactly `limit` steps and undoing them all rolls back to the state before the oldest kept one', () => {
    const { h, state, set } = make(3)
    for (let i = 1; i <= 8; i++) set('a', i)
    expect(h.undos).toHaveLength(3)
    while (h.canUndo) h.undo()
    expect(state.get('a')).toBe(5)
    while (h.canRedo) h.redo()
    expect(state.get('a')).toBe(8)
  })

  it('a new edit after an undo clears redo, an open gesture is not counted against the limit, and undo mid-gesture keeps order', () => {
    const { h, state, set } = make(2)
    set('a', 1)
    set('a', 2)
    h.undo()
    expect(h.canRedo).toBe(true)
    set('a', 3)
    expect(h.canRedo).toBe(false)
    h.begin('drag')
    set('a', 4)
    set('a', 5)
    expect(h.undos).toHaveLength(2)
    h.end()
    expect(h.undos).toHaveLength(2)
    h.undo()
    expect(state.get('a')).toBe(3)
    h.undo()
    expect(state.get('a')).toBe(1)
  })

  it('a gesture that ends where it began leaves no step behind and clears no redo', () => {
    const { h, set } = make(5)
    set('a', 1)
    set('a', 2)
    h.undo()
    h.begin('drag')
    set('a', 3)
    set('a', 2 - 1)
    h.end()
    expect(h.undos).toHaveLength(1)
    expect(h.canRedo).toBe(true)
  })

  it('model check: random do / undo / redo / gesture / bail sequences agree with a plain model', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = prng(seed)
      const limit = 1 + r.int(5)
      const { h, state, set } = make(limit)
      const model: { undos: number[]; redos: number[]; cur: number } = { undos: [], redos: [], cur: 0 }
      let value = 0
      for (let step = 0; step < 40; step++) {
        const op = r.int(5)
        if (op <= 1) {
          value += 1
          model.undos.push(model.cur)
          if (model.undos.length > limit) model.undos.shift()
          model.redos = []
          model.cur = value
          set('a', value)
        } else if (op === 2) {
          h.undo()
          if (model.undos.length) {
            model.redos.push(model.cur)
            model.cur = model.undos.pop()!
          }
        } else if (op === 3) {
          h.redo()
          if (model.redos.length) {
            model.undos.push(model.cur)
            model.cur = model.redos.pop()!
          }
        } else {
          // A cancelled gesture changes nothing.
          h.begin('g')
          set('a', ++value)
          set('a', ++value)
          h.bail()
          if (state.get('a') !== undefined) expect(state.get('a'), `seed ${seed}`).toBe(model.cur || undefined)
        }
        if (model.cur !== 0) expect(state.get('a'), `seed ${seed} step ${step}`).toBe(model.cur)
        expect(h.undos.length, `seed ${seed}`).toBe(model.undos.length)
        expect(h.redos.length, `seed ${seed}`).toBe(model.redos.length)
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Migrations

describe('migrations', () => {
  const arrow = (props: Record<string, unknown>) => ({ id: 'shape:a', typeName: 'shape', type: 'arrow', props })

  it('is idempotent on its own output', () => {
    const snap = { schemaVersion: 0, records: [arrow({ start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: 20 }), { id: 'shape:l', typeName: 'shape', type: 'line', props: { spline: 'smooth' } }] as any[] }
    const once = migrateSnapshot(snap)
    const twice = migrateSnapshot({ schemaVersion: 0, records: once.records })
    expect(twice.records).toEqual(once.records)
  })

  it('a hostile bend or endpoint never puts NaN in a record', () => {
    for (const props of [
      { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: { evil: true } },
      { start: { x: 'a', y: 0 }, end: { x: 100, y: 0 }, bend: 20 },
      { start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: 'big' },
      { start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, bend: 1e308 },
    ]) {
      const out = migrateSnapshot({ schemaVersion: 1, records: [arrow(props)] as any[] })
      expect(JSON.stringify(out.records), JSON.stringify(props)).not.toMatch(/null|NaN|Infinity/)
    }
  })

  it('an app migration that returns something other than an array is skipped, not adopted', () => {
    const off = registerMigration(() => undefined as never)
    try {
      const out = migrateSnapshot({ schemaVersion: SCHEMA_VERSION, records: [{ id: 'a', typeName: 'x' }] as any[] })
      expect(Array.isArray(out.records)).toBe(true)
      expect(out.records).toHaveLength(1)
    } finally {
      off()
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Plugins

describe('plugin install / uninstall symmetry', () => {
  const spec = (id: string, extra = '') => ({ id, version: 1, name: id + extra, viewBox: [0, 0, 10, 10], paths: [{ d: 'M0,0L10,10', fill: 'none', stroke: 'style', strokeWidth: 1 }] })
  const manifest = (id: string, shapes: string[]): PluginManifest => ({ id, name: id, version: '1.0.0', shapes: shapes.map((s) => spec(s, id)) as never })

  it('any install/uninstall order leaves exactly the tools and catalog entries of the plugins still installed', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const r = prng(seed)
      const t = new TestEditor()
      const e = t.editor
      const baseline = Object.keys(e.root.children ?? {}).sort()
      const all = ['p.one', 'p.two', 'p.three']
      const shapes = ['s.a', 's.b']
      const installed = new Map<string, { m: PluginManifest; off: () => void }>()
      const order: string[] = []
      for (let step = 0; step < 14; step++) {
        const id = r.pick(all)
        const cur = installed.get(id)
        if (cur && r.next() < 0.5) {
          cur.off()
          installed.delete(id)
          order.splice(order.indexOf(id), 1)
        } else {
          const m = manifest(id, shapes.filter(() => r.next() < 0.7))
          if (cur) order.splice(order.indexOf(id), 1)
          installed.set(id, { m, off: installPlugin(e, m) })
          order.push(id)
        }
        // Stale uninstallers do nothing.
        const cat = getCatalog(e)
        expect([...cat.plugins.keys()].sort(), `seed ${seed}`).toEqual([...installed.keys()].sort())
        const want = new Set(order.flatMap((p) => installed.get(p)!.m.shapes!.map((s) => s.id)))
        expect([...cat.shapes.keys()].sort(), `seed ${seed}`).toEqual([...want].sort())
        for (const sid of want) expect(cat.providerOf(sid), `seed ${seed}`).toBe([...order].reverse().find((p) => installed.get(p)!.m.shapes!.some((s) => s.id === sid)))
        const tools = Object.keys(e.root.children ?? {}).filter((k) => k.startsWith('spec:')).sort()
        expect(tools, `seed ${seed}`).toEqual([...want].map(specToolId).sort())
      }
      for (const { off } of installed.values()) off()
      expect(Object.keys(e.root.children ?? {}).sort(), `seed ${seed}`).toEqual(baseline)
      expect(getCatalog(e).shapes.size).toBe(0)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// Store diffs

import { Store } from '../../src/core/store/Store'
import { invertDiff, squashDiffs, type RecordsDiff } from '../../src/core/store/diff'

describe('Store diffs (randomized)', () => {
  const rec = (id: string, v: number, extra?: number) => ({ id, typeName: 't', v, props: { a: extra ?? 0 } }) as any
  const snapshot = (s: Store<any>) => JSON.stringify(sortKeys(s.all().sort((a, b) => a.id.localeCompare(b.id))))

  it('the diff of a transaction applied to the start state gives the end state, and its inverse gives the start state back', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = prng(seed)
      const store = new Store<any>()
      store.put([rec('a', 1), rec('b', 1)])
      const start = snapshot(store)
      const startRecords = store.all()
      const diffs: RecordsDiff<any>[] = []
      store.listen((c) => diffs.push(c.diff))
      store.transact(() => {
        for (let i = 0; i < 12; i++) {
          const id = r.pick(['a', 'b', 'c', 'd'])
          const cur = store.get(id)
          const k = r.int(3)
          if (k === 0) store.put([rec(id, r.int(4), r.int(3))])
          else if (k === 1 && cur) store.remove([id])
          else if (cur) store.update(id, (x) => ({ ...x, v: r.int(4) }))
        }
      })
      const end = snapshot(store)
      expect(diffs.length).toBeLessThanOrEqual(1)
      const d = diffs[0] ?? { added: {}, updated: {}, removed: {} }
      const fwd = new Store<any>()
      fwd.load(startRecords)
      fwd.applyDiff(d)
      expect(snapshot(fwd), `seed ${seed}`).toBe(end)
      store.applyDiff(invertDiff(d))
      expect(snapshot(store), `seed ${seed}`).toBe(start)
    }
  })

  it('squashing many committed diffs equals the net change', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = prng(seed)
      const store = new Store<any>()
      store.put([rec('a', 1)])
      const startRecords = store.all()
      const diffs: RecordsDiff<any>[] = []
      store.listen((c) => diffs.push(c.diff))
      for (let i = 0; i < 15; i++) {
        const id = r.pick(['a', 'b', 'c'])
        const cur = store.get(id)
        const k = r.int(3)
        if (k === 0) store.put([rec(id, r.int(4))])
        else if (k === 1 && cur) store.remove([id])
        else if (cur) store.update(id, (x) => ({ ...x, v: r.int(4) }))
      }
      const net = squashDiffs(diffs)
      const fwd = new Store<any>()
      fwd.load(startRecords)
      fwd.applyDiff(net)
      expect(snapshot(fwd), `seed ${seed}`).toBe(snapshot(store))
    }
  })
})
