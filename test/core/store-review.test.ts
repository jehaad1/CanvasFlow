import { describe, expect, it } from 'vitest'
import { Store } from '../../src/core/store/Store'
import { History } from '../../src/core/store/History'
import { deepEqual } from '../../src/core/store/diff'
import type { BaseRecord } from '../../src/core/store/records'
import { SyncDoc } from '../../src/core/sync/crdt'
import type { SyncOp, Stamp } from '../../src/core/sync/crdt'
import { memoryStorage, persistencePlugin } from '../../src/core/persistence'
import { validatePluginManifest } from '../../src/core/plugins'
import { TestEditor } from './helpers'

interface R extends BaseRecord {
  v: number
  props?: Record<string, unknown>
}
const rec = (id: string, v: number, props?: Record<string, unknown>, typeName = 't'): R => ({ id, typeName, v, props })
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('store review', () => {
  it('unsubscribing side effects twice does not remove another handler', () => {
    const s = new Store<R>()
    const calls: string[] = []
    const offA = s.registerSideEffects('t', { afterCreate: () => void calls.push('a') })
    s.registerSideEffects('t', { afterCreate: () => void calls.push('b') })
    offA()
    offA()
    s.put([rec('x', 1)])
    expect(calls).toEqual(['b'])
  })

  it('a side effect that unsubscribes itself does not skip the next handler', () => {
    const s = new Store<R>()
    const calls: string[] = []
    const off = s.registerSideEffects('t', {
      afterCreate: () => {
        calls.push('a')
        off()
      },
    })
    s.registerSideEffects('t', { afterCreate: () => void calls.push('b') })
    s.put([rec('x', 1)])
    expect(calls).toEqual(['a', 'b'])
  })

  it('a listener removed during delivery is not called afterwards', () => {
    const s = new Store<R>()
    const calls: string[] = []
    let offB = () => {}
    s.listen(() => {
      calls.push('a')
      offB()
    })
    offB = s.listen(() => void calls.push('b'))
    s.put([rec('x', 1)])
    expect(calls).toEqual(['a'])
  })

  it('a throwing transaction commits exactly what it did and keeps the store consistent', () => {
    const s = new Store<R>()
    const seen: string[][] = []
    s.listen((c) => seen.push(Object.keys(c.diff.added)))
    expect(() =>
      s.transact(() => {
        s.put([rec('a', 1)])
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(s.get('a')).toBeDefined()
    expect(seen).toEqual([['a']])
    expect(s.isInTransaction).toBe(false)
    s.put([rec('b', 1)])
    expect(seen).toEqual([['a'], ['b']])
  })

  it('replacing a record with another type under the same id leaves no stale index entry', () => {
    const s = new Store<R>()
    s.put([rec('a', 1, undefined, 'one')])
    s.put([rec('a', 2, undefined, 'two')])
    expect(s.ofType('one').has('a')).toBe(false)
    expect(s.ofType('two').has('a')).toBe(true)
    s.remove(['a'])
    expect(s.ofType('two').has('a')).toBe(false)
  })

  it('treats NaN fields as equal so re-putting does not create an update', () => {
    expect(deepEqual({ a: NaN }, { a: NaN })).toBe(true)
    const s = new Store<R>()
    s.put([rec('a', NaN)])
    let changes = 0
    s.listen(() => changes++)
    s.put([rec('a', NaN)])
    expect(changes).toBe(0)
  })

  it('remove then re-add in one batch nets to an update, add then remove to nothing', () => {
    const s = new Store<R>()
    s.put([rec('a', 1)])
    const diffs: Array<{ added: string[]; updated: string[]; removed: string[] }> = []
    s.listen((c) => diffs.push({ added: Object.keys(c.diff.added), updated: Object.keys(c.diff.updated), removed: Object.keys(c.diff.removed) }))
    s.transact(() => {
      s.remove(['a'])
      s.put([rec('a', 2)])
      s.put([rec('b', 1)])
      s.remove(['b'])
    })
    expect(diffs).toEqual([{ added: [], updated: ['a'], removed: [] }])
  })
})

describe('history review', () => {
  const make = () => {
    const s = new Store<R>()
    let now = 0
    const h = new History<R>((diff) => s.applyDiff(diff, { source: 'user' }), () => ({ selectedIds: [], pageId: 'p' }), { now: () => now })
    s.listen((c) => h.record(c.diff))
    return { s, h, advance: (ms: number) => (now += ms) }
  }

  it('drops a merged step whose net change is nothing (nudge right then left)', () => {
    const { s, h } = make()
    const home = rec('a', 0)
    s.put([home])
    h.clear()
    h.begin('nudge', 'nudge')
    s.put([rec('a', 1)])
    h.end()
    h.begin('nudge', 'nudge')
    s.put([home])
    h.end()
    expect(h.undos).toHaveLength(0)
    expect(h.canUndo).toBe(false)
  })

  it('a throwing listener does not stop the others or break undo', () => {
    const { s, h } = make()
    let seen = 0
    h.onChange(() => {
      throw new Error('bad listener')
    })
    h.onChange(() => seen++)
    s.put([rec('a', 1)])
    expect(seen).toBeGreaterThan(0)
    expect(() => h.undo()).not.toThrow()
    expect(s.has('a')).toBe(false)
    expect(h.canRedo).toBe(true)
  })

  it('bail without begin is a no-op and a new change clears redo', () => {
    const { s, h } = make()
    h.bail()
    s.put([rec('a', 1)])
    h.undo()
    expect(h.canRedo).toBe(true)
    s.put([rec('b', 1)])
    expect(h.canRedo).toBe(false)
  })

  it('bail reverts everything the open step recorded', () => {
    const { s, h } = make()
    s.put([rec('a', 1)])
    h.begin('drag')
    s.put([rec('a', 2)])
    s.put([rec('b', 1)])
    h.bail()
    expect(s.get('a')!.v).toBe(1)
    expect(s.has('b')).toBe(false)
    expect(h.undos).toHaveLength(1)
  })
})

const S = (c: number, id = 'x'): Stamp => ({ c, id })

describe('crdt review', () => {
  it('never lets remote keys change prototypes', () => {
    const doc = new SyncDoc('a')
    const evil = JSON.parse('{"__proto__": [{"typeName": "evil"}, {"c": 1, "id": "x"}], "props.__proto__": [{"polluted": true}, {"c": 1, "id": "x"}]}') as Record<string, [unknown, Stamp]>
    const op: SyncOp = { t: 'put', id: 'r', create: S(1), fields: { typeName: ['shape', S(1)], ...evil } }
    const r = doc.applyRemote([op])
    const out = r.put[0] as unknown as Record<string, unknown>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(out.typeName).toBe('shape')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    const props = out.props as object | undefined
    if (props) expect(Object.getPrototypeOf(props)).toBe(Object.prototype)
    expect(Object.keys(doc.getState().records)).toEqual(['r'])
  })

  it('a remote op cannot rewrite the record id', () => {
    const doc = new SyncDoc('a')
    const r = doc.applyRemote([{ t: 'put', id: 'r', create: S(1), fields: { typeName: ['shape', S(1)], id: ['victim', S(1)] } }])
    expect(r.put[0]!.id).toBe('r')
  })

  it('ignores ops with bogus stamps and keeps the clock sane', () => {
    const doc = new SyncDoc('a')
    const bad = [Infinity, NaN, -1, 1.5, 2 ** 60]
    for (const c of bad) {
      doc.applyRemote([{ t: 'put', id: 'r', create: S(c), fields: { typeName: ['shape', S(c)] } }])
      doc.applyRemote([{ t: 'del', id: 'r', stamp: S(c) }])
    }
    expect(Number.isSafeInteger(doc.clock)).toBe(true)
    expect(doc.clock).toBe(0)
    expect(doc.getRecords()).toEqual([])
  })

  it('skips malformed ops instead of throwing half way through a batch', () => {
    const doc = new SyncDoc('a')
    const ops = [
      null,
      { t: 'put', id: 'bad', create: S(1), fields: null },
      { t: 'patch', id: 'bad2', fields: { x: 5 } },
      { t: 'wat', id: 'q' },
      { t: 'put', id: 'good', create: S(1), fields: { typeName: ['shape', S(1)] } },
    ] as unknown as SyncOp[]
    let r: ReturnType<SyncDoc['applyRemote']> | undefined
    expect(() => (r = doc.applyRemote(ops))).not.toThrow()
    expect(r!.put.map((x) => x.id)).toEqual(['good'])
  })

  it('field names that exist on Object.prototype still merge', () => {
    const doc = new SyncDoc('a')
    const fields: Record<string, [unknown, Stamp]> = { typeName: ['shape', S(1)] }
    Object.defineProperty(fields, 'constructor', { value: ['mine', S(2)], enumerable: true })
    const r = doc.applyRemote([{ t: 'put', id: 'r', create: S(1), fields }])
    expect((r.put[0] as unknown as Record<string, unknown>).constructor).toBe('mine')
  })

  it('converges for every delivery order of delete, resurrect and patch', () => {
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    const base = rec('r', 1, { w: 1 }, 'shape') as unknown as never
    const ops: SyncOp[] = []
    ops.push(...a.fromLocalDiff({ added: { r: base }, updated: {}, removed: {} }))
    b.applyRemote(ops.slice())
    const patch = b.fromLocalDiff({ added: {}, updated: { r: [base, rec('r', 2, { w: 1 }, 'shape') as unknown as never] }, removed: {} })
    const del = a.fromLocalDiff({ added: {}, updated: {}, removed: { r: base } })
    const again = a.fromLocalDiff({ added: { r: rec('r', 3, { w: 9 }, 'shape') as unknown as never }, updated: {}, removed: {} })
    const all = [...ops, ...patch, ...del, ...again]
    const results = new Set<string>()
    const perms = [all, [...all].reverse(), [all[2]!, all[0]!, all[3]!, all[1]!], [all[3]!, all[2]!, all[1]!, all[0]!]]
    for (const order of perms) {
      const d = new SyncDoc('z')
      for (const op of order) d.applyRemote([op])
      d.applyRemote(order) // idempotent re-apply
      results.add(JSON.stringify(d.getRecords()))
    }
    expect(results.size).toBe(1)
    expect(JSON.parse([...results][0]!)[0].v).toBe(3)
  })
})

describe('persistence review', () => {
  it('a throwing synchronous adapter does not reject flush or throw on dispose', async () => {
    const storage = {
      get: () => null,
      set: () => {
        throw new Error('quota')
      },
    }
    const p = persistencePlugin({ key: 'q', storage, delay: 1 })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    t.rect(0, 0)
    await expect(p.controller.flush()).resolves.toBeUndefined()
    expect(() => t.editor.dispose()).not.toThrow()
    await tick(5)
  })

  it('flushSync still saves the document when the session write throws', async () => {
    const data = new Map<string, string>()
    const storage = { get: () => null, set: () => {}, setSync: (k: string, v: string) => void data.set(k, v) }
    const session = {
      get: () => null,
      set: () => {},
      setSync: () => {
        throw new Error('quota')
      },
    }
    const p = persistencePlugin({ key: 's', storage, sessionStorage: session, delay: 1000 })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    t.rect(0, 0)
    p.controller.flushSync()
    expect(data.has('canvasflow:doc:s')).toBe(true)
  })

  it('disposing before the stored document loads resolves `loaded` and keeps the saved session', async () => {
    const storage = memoryStorage({ 'canvasflow:session:k': JSON.stringify({ theme: 'dark' }) })
    const slow = { ...storage, get: async (k: string) => (await tick(10), storage.get(k)) }
    const p = persistencePlugin({ key: 'k', storage: slow })
    const t = new TestEditor({ plugins: [p] })
    t.editor.dispose()
    expect(await p.controller.loaded).toBe(false)
    expect(storage.data.get('canvasflow:session:k')).toBe(JSON.stringify({ theme: 'dark' }))
    expect(storage.data.has('canvasflow:doc:k')).toBe(false)
  })

  it('never overwrites the stored document after a failed read', async () => {
    const storage = memoryStorage({ 'canvasflow:doc:r': 'precious' })
    const states: string[] = []
    const flaky = {
      ...storage,
      get: () => {
        throw new Error('offline')
      },
    }
    const p = persistencePlugin({ key: 'r', storage: flaky, delay: 1, onStatus: (s) => states.push(s) })
    const t = new TestEditor({ plugins: [p] })
    expect(await p.controller.loaded).toBe(false)
    t.rect(0, 0)
    await p.controller.flush()
    await tick(10)
    expect(storage.data.get('canvasflow:doc:r')).toBe('precious')
    expect(p.controller.status).toBe('error')
  })

  it('keeps a copy of a corrupt document before replacing it', async () => {
    const storage = memoryStorage({ 'canvasflow:doc:c': '{"records": [' })
    const p = persistencePlugin({ key: 'c', storage, delay: 1 })
    const t = new TestEditor({ plugins: [p] })
    expect(await p.controller.loaded).toBe(false)
    expect(storage.data.get('canvasflow:doc:c:corrupt')).toBe('{"records": [')
    t.rect(0, 0)
    await p.controller.flush()
    expect(JSON.parse(storage.data.get('canvasflow:doc:c')!).records.length).toBeGreaterThan(0)
  })

  it('survives a snapshot the editor cannot load', async () => {
    const storage = memoryStorage({ 'canvasflow:doc:m': JSON.stringify({ schemaVersion: 1, records: [null, 5] }) })
    const p = persistencePlugin({ key: 'm', storage, delay: 1 })
    const t = new TestEditor({ plugins: [p] })
    await expect(p.controller.loaded).resolves.toBeDefined()
    expect(t.editor.getPages().length).toBeGreaterThan(0)
  })

  it('restores only the configured session keys', async () => {
    const storage = memoryStorage({ 'canvasflow:session:o': JSON.stringify({ theme: 'dark', readonly: true }) })
    const p = persistencePlugin({ key: 'o', storage })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    expect(t.editor.state.theme).toBe('dark')
    expect(t.editor.state.readonly).toBe(false)
  })
})

describe('plugin manifest review', () => {
  const ok = { id: 'acme.kit', name: 'Kit', version: '1.0.0' }
  const spec = { id: 'acme.badge', version: 1, name: 'Badge', viewBox: [0, 0, 10, 10], paths: [{ d: 'M0 0 L10 10' }] }
  const content = (extra: Record<string, unknown> = {}) => ({ kind: 'canvasflow/content', version: 1, shapes: [], bindings: [], assets: [], ...extra })

  it('reports non-array shapes and null entries instead of throwing', () => {
    expect(() => validatePluginManifest({ ...ok, shapes: {} })).not.toThrow()
    expect(validatePluginManifest({ ...ok, shapes: {} }).ok).toBe(false)
    expect(validatePluginManifest({ ...ok, shapes: 'abc' }).ok).toBe(false)
    expect(() => validatePluginManifest({ ...ok, shapes: [null] })).not.toThrow()
    expect(validatePluginManifest({ ...ok, shapes: [null, 5] }).ok).toBe(false)
  })

  it('reports malformed library items instead of throwing', () => {
    const bad = [
      { ...ok, library: {} },
      { ...ok, library: [null] },
      { ...ok, library: [{ id: 'item', name: 'Item', content: content({ assets: {} }) }] },
      { ...ok, library: [{ id: 'item', name: 'Item', content: content({ assets: [null] }) }] },
    ]
    for (const m of bad) {
      expect(() => validatePluginManifest(m)).not.toThrow()
      expect(validatePluginManifest(m).ok).toBe(false)
    }
  })

  it('validates shape specs carried by library assets', () => {
    const asset = (data: unknown) => ({ id: 'asset:1', typeName: 'asset', type: 'shape', props: { src: '', w: 1, h: 1, mimeType: 'x', name: 'n', data } })
    const bad = { ...spec, paths: [{ d: 'M0 0 L10 10', fill: 'url(javascript:alert(1))' }] }
    const m = (data: unknown) => ({ ...ok, library: [{ id: 'item', name: 'Item', content: content({ assets: [asset(data)] }) }] })
    expect(validatePluginManifest(m(spec)).ok).toBe(true)
    expect(validatePluginManifest(m(bad)).ok).toBe(false)
  })

  it('flags duplicate library ids and non-string authors', () => {
    const item = { id: 'item', name: 'Item', content: content() }
    expect(validatePluginManifest({ ...ok, library: [item, item] }).ok).toBe(false)
    expect(validatePluginManifest({ ...ok, author: { evil: true } }).ok).toBe(false)
    expect(validatePluginManifest({ ...ok, library: [item], author: 'Acme' }).ok).toBe(true)
  })

  it('rejects an oversized manifest before walking it', () => {
    const shapes = Array.from({ length: 50 }, (_, i) => ({ ...spec, id: `acme.s${i}` }))
    const r = validatePluginManifest({ ...ok, shapes }, { maxShapes: 500, maxLibrary: 10, maxBytes: 1000 })
    expect(r.ok).toBe(false)
    expect(r.errors).toHaveLength(1)
  })

  it('does not validate past the shape limit', () => {
    const shapes = Array.from({ length: 20 }, (_, i) => (i < 5 ? { ...spec, id: `acme.s${i}` } : null))
    const r = validatePluginManifest({ ...ok, shapes }, { maxShapes: 5, maxLibrary: 10, maxBytes: 1e6 })
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toContain('max 5')
  })
})

describe('installPlugin lifecycle', () => {
  const manifest = (id: string) => ({ id, name: id, version: '1.0.0', shapes: [{ id: `${id}.box`, version: 1, name: 'Box', viewBox: [0, 0, 10, 10] as [number, number, number, number], paths: [{ d: 'M0 0 L10 0 L10 10 Z' }] }] })

  it('a stale uninstaller from an earlier install of the same id does nothing', async () => {
    const { installPlugin, getCatalog } = await import('../../src/core/plugins')
    const { createEditor } = await import('../../src/core/defaults')
    const editor = createEditor()
    const first = installPlugin(editor, manifest('acme.p') as never)
    const second = installPlugin(editor, manifest('acme.p') as never)
    first()
    expect(getCatalog(editor).shapes.size).toBe(1)
    second()
    expect(getCatalog(editor).shapes.size).toBe(0)
  })
})

describe('installPlugin reinstall', () => {
  it('reinstalling with fewer shapes removes the tools of the earlier version', async () => {
    const { installPlugin, specToolId } = await import('../../src/core/plugins')
    const { createEditor } = await import('../../src/core/defaults')
    const editor = createEditor()
    const spec = (id: string) => ({ id, version: 1, name: id, viewBox: [0, 0, 10, 10] as [number, number, number, number], paths: [{ d: 'M0 0 L10 0 L10 10 Z' }] })
    installPlugin(editor, { id: 'acme.kit', name: 'Kit', version: '1.0.0', shapes: [spec('acme.a'), spec('acme.b')] } as never)
    const off = installPlugin(editor, { id: 'acme.kit', name: 'Kit', version: '1.1.0', shapes: [spec('acme.a')] } as never)
    const tools = () => Object.keys((editor.root as unknown as { children: Record<string, unknown> }).children)
    expect(tools()).toContain(specToolId('acme.a'))
    expect(tools()).not.toContain(specToolId('acme.b'))
    off()
    expect(tools()).not.toContain(specToolId('acme.a'))
  })
})

describe('history at commit time', () => {
  it('a change made by a listener honors the history.ignore and undo scope of its caller', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    let fired = false
    e.on('change', () => {
      if (fired) return
      fired = true
      e.batch(() => e.updateShapes([{ id, x: 50 }]), { history: 'ignore' })
    })
    e.updateShapes([{ id, y: 10 }])
    expect(e.getShape(id)!.x).toBe(50)
    e.undo()
    // The ignored move is not an undo step: only the y change is reverted.
    expect(e.getShape(id)!.y).toBe(0)
    expect(e.getShape(id)!.x).toBe(50)
  })
})

describe('merged history steps', () => {
  it('a merge that nets to nothing, or that leaves a no-op update, does not keep a dead step', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    e.history.clear()
    for (const dx of [10, -10]) e.batch(() => e.updateShapes([{ id, x: e.getShape(id)!.x + dx }]), { label: 'nudge', mergeKey: 'nudge' })
    expect(e.getShape(id)!.x).toBe(0)
    expect(e.history.canUndo).toBe(false)
  })
})
