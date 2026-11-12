import { describe, expect, it, vi } from 'vitest'
import { Store } from '../../src/core/store/Store'
import { History } from '../../src/core/store/History'
import type { BaseRecord, AnyRecord } from '../../src/core/store/records'
import { SyncDoc, flattenRecord, unflattenRecord } from '../../src/core/sync/crdt'
import type { SyncOp } from '../../src/core/sync/crdt'
import { migrateSnapshot, registerMigration, SCHEMA_VERSION, toFile } from '../../src/core/editor/migrations'
import { Box } from '../../src/core/math/box'
import { Catalog, getCatalog, installPlugin, specToolId, type PluginManifest } from '../../src/core/plugins'
import type { ShapeSpec } from '../../src/core/shapes/SpecShape'
import { TestEditor } from './helpers'

interface R extends BaseRecord {
  v: number
  props?: Record<string, unknown>
}
const rec = (id: string, v: number, props?: Record<string, unknown>): R => ({ id, typeName: 't', v, props })

describe('1. store delivers changes in order', () => {
  it('a listener that mutates the store does not jump the queue', () => {
    const s = new Store<R>()
    const log: string[] = []
    s.listen((c) => {
      log.push(`A:${c.version}:${Object.keys(c.diff.added).concat(Object.keys(c.diff.updated)).join(',')}`)
      if (c.version === 1) s.put([rec('b', 2)])
    })
    s.listen((c) => log.push(`B:${c.version}:${Object.keys(c.diff.added).concat(Object.keys(c.diff.updated)).join(',')}`))
    s.put([rec('a', 1)])
    expect(log).toEqual(['A:1:a', 'B:1:a', 'A:2:b', 'B:2:b'])
    expect(s.version).toBe(2)
  })

  it('stays synchronous for the outermost call and survives a throwing listener', () => {
    const s = new Store<R>()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let seen = 0
    s.listen(() => {
      throw new Error('boom')
    })
    s.listen(() => seen++)
    s.put([rec('a', 1)])
    expect(seen).toBe(1)
    s.put([rec('a', 2)])
    expect(seen).toBe(2)
    spy.mockRestore()
  })

  it('editor caches stay correct when a listener edits during a move', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.getCurrentPageShapes() // warm caches
    let once = true
    t.editor.store.listen((c) => {
      if (once && c.diff.updated[a]) {
        once = false
        t.editor.updateShape({ id: b, x: 500 })
      }
    })
    t.editor.updateShape({ id: a, x: 50 })
    const list = t.editor.getCurrentPageShapes()
    expect(list.find((s) => s.id === a)!.x).toBe(50)
    expect(list.find((s) => s.id === b)!.x).toBe(500)
    expect(t.editor.getShapeAtPoint({ x: 550, y: 50 })?.id).toBe(b)
  })
})

describe('2. crdt keeps null apart from absent', () => {
  const nullish = (extra: Partial<AnyRecord> = {}) => ({ id: 'r', typeName: 'shape', x: 0, props: { a: 1, n: null }, meta: {}, ...extra }) as unknown as AnyRecord

  it('round-trips null and absent through flatten/unflatten', () => {
    const out = unflattenRecord('r', flattenRecord(nullish())) as unknown as { props: Record<string, unknown> }
    expect(out.props).toEqual({ a: 1, n: null })
    expect('n' in out.props).toBe(true)
    const gone = unflattenRecord('r', flattenRecord(nullish({ props: { a: 1 } } as never))) as unknown as { props: Record<string, unknown> }
    expect('n' in gone.props).toBe(false)
  })

  it('a value shaped like the null tag survives as itself, nested to any depth', () => {
    const odd = { __cfNull: true }
    const odder = { __cfNull: { v: odd } }
    const rec = nullish({ props: { a: odd, b: odder, c: { __cfNull: false }, n: null } } as never)
    const out = unflattenRecord('r', flattenRecord(rec)) as unknown as { props: Record<string, unknown> }
    expect(out.props).toEqual({ a: odd, b: odder, c: { __cfNull: false }, n: null })
    // And through a replica, not just flatten/unflatten.
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    b.applyRemote(a.fromLocalDiff({ added: { r: rec }, updated: {}, removed: {} }))
    expect((b.getRecords()[0] as unknown as { props: Record<string, unknown> }).props.a).toEqual(odd)
  })

  it('a wire-level null (old peers) still means cleared', () => {
    const doc = new SyncDoc('new')
    const stamp = { c: 1, id: 'old' }
    doc.applyRemote([{ t: 'put', id: 'r', create: stamp, fields: { typeName: ['shape', stamp], 'props.a': [1, stamp], 'props.gone': [null, stamp], props: ['{}', stamp] } }])
    const r = doc.getRecords()[0] as unknown as { props: Record<string, unknown> }
    expect(r.props).toEqual({ a: 1 })
  })

  it('null -> absent -> null converges on every replica in any delivery order', () => {
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    const c = new SyncDoc('c')
    const v1 = nullish()
    const v2 = nullish({ props: { a: 1 } } as never)
    const v3 = nullish({ props: { a: 1, n: null } } as never)
    const add = a.fromLocalDiff({ added: { r: v1 }, updated: {}, removed: {} })
    const toAbsent = a.fromLocalDiff({ added: {}, updated: { r: [v1, v2] }, removed: {} })
    const toNull = a.fromLocalDiff({ added: {}, updated: { r: [v2, v3] }, removed: {} })
    const all: SyncOp[][] = [add, toAbsent, toNull]
    const orders = [
      [0, 1, 2],
      [2, 1, 0],
      [1, 0, 2],
      [2, 0, 1],
    ]
    const results = orders.map((o) => {
      const d = new SyncDoc(`r${o.join('')}`)
      for (const i of o) d.applyRemote(all[i]!)
      return d.getRecords()
    })
    for (const r of results) expect(r).toEqual(results[0])
    const final = results[0]![0] as unknown as { props: Record<string, unknown> }
    expect(final.props).toEqual({ a: 1, n: null })
    expect(a.getRecords()).toEqual(results[0])
    void b
    void c
  })

  it('concurrent set-null vs clear resolves the same on both replicas', () => {
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    const base = nullish({ props: { a: 1, n: 5 } } as never)
    const seedOps = a.fromLocalDiff({ added: { r: base }, updated: {}, removed: {} })
    b.applyRemote(seedOps)
    const toNull = a.fromLocalDiff({ added: {}, updated: { r: [base, nullish()] }, removed: {} })
    const toAbsent = b.fromLocalDiff({ added: {}, updated: { r: [base, nullish({ props: { a: 1 } } as never)] }, removed: {} })
    a.applyRemote(toAbsent)
    b.applyRemote(toNull)
    expect(a.getRecords()).toEqual(b.getRecords())
  })

  it('full-state merge carries null values', () => {
    const a = new SyncDoc('a')
    a.fromLocalDiff({ added: { r: nullish() }, updated: {}, removed: {} })
    const b = new SyncDoc('b')
    b.mergeState(JSON.parse(JSON.stringify(a.getState())))
    expect((b.getRecords()[0] as unknown as { props: Record<string, unknown> }).props.n).toBeNull()
  })
})

describe('3. history drops no-op steps made of fresh objects', () => {
  it('a drag away and back leaves nothing to undo', () => {
    const s = new Store<R>()
    const h = new History<R>((d) => s.applyDiff(d), () => ({ selectedIds: [], pageId: '' }))
    s.put([rec('a', 1, { x: 1 })])
    s.listen((c) => h.record(c.diff))
    const changed = vi.fn()
    h.onChange(changed)
    h.begin('drag')
    s.put([rec('a', 5, { x: 1 })])
    expect(h.canUndo).toBe(true)
    s.put([rec('a', 1, { x: 1 })]) // fresh object, equal to the original
    h.end()
    expect(h.undos).toHaveLength(0)
    expect(h.canUndo).toBe(false)
    expect(changed).toHaveBeenCalled()
  })

  it('keeps other records of the same step', () => {
    const s = new Store<R>()
    const h = new History<R>((d) => s.applyDiff(d), () => ({ selectedIds: [], pageId: '' }))
    s.put([rec('a', 1), rec('b', 1)])
    s.listen((c) => h.record(c.diff))
    h.begin('drag')
    s.put([rec('a', 2), rec('b', 2)])
    s.put([rec('a', 1)])
    h.end()
    expect(h.undos).toHaveLength(1)
    expect(Object.keys(h.undos[0]!.diff.updated)).toEqual(['b'])
  })
})

describe('4. migrations', () => {
  it('keeps a future version and its records untouched', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const records = [{ id: 'x', typeName: 'shape', type: 'arrow', props: { kind: 'keep-me' } }] as unknown as AnyRecord[]
    const out = migrateSnapshot({ schemaVersion: SCHEMA_VERSION + 5, records })
    expect(out.schemaVersion).toBe(SCHEMA_VERSION + 5)
    expect(out.records).toEqual(records)
    warn.mockRestore()
  })

  it('a re-save from an older build does not downgrade the label', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = new TestEditor()
    t.editor.loadSnapshot({ schemaVersion: SCHEMA_VERSION + 3, records: t.editor.getSnapshot().records })
    expect(t.editor.getSnapshot().schemaVersion).toBe(SCHEMA_VERSION + 3)
    expect(toFile(t.editor.getSnapshot()).version).toBe(SCHEMA_VERSION + 3)
    t.editor.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: t.editor.getSnapshot().records })
    expect(t.editor.getSnapshot().schemaVersion).toBe(SCHEMA_VERSION)
    warn.mockRestore()
  })

  it('app migrations are idempotent-by-contract, deduped, skippable and unregisterable', () => {
    const mig = vi.fn((r: AnyRecord[]) => r.map((x) => ({ ...x, meta: { ...(x as { meta?: object }).meta, tagged: true } }) as AnyRecord))
    const off = registerMigration(mig)
    registerMigration(mig)
    const rs = [{ id: 'd', typeName: 'document', meta: {} }] as unknown as AnyRecord[]
    const once = migrateSnapshot({ schemaVersion: SCHEMA_VERSION, records: rs })
    expect(mig).toHaveBeenCalledTimes(1)
    const twice = migrateSnapshot(once)
    expect(twice.records).toEqual(once.records)
    off()
    mig.mockClear()
    migrateSnapshot({ schemaVersion: SCHEMA_VERSION, records: rs })
    expect(mig).not.toHaveBeenCalled()

    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const off2 = registerMigration(() => {
      throw new Error('bad app migration')
    })
    expect(migrateSnapshot({ schemaVersion: SCHEMA_VERSION, records: rs }).records).toEqual(rs)
    off2()
    err.mockRestore()
  })
})

describe('5. Box.isEmpty', () => {
  it('is true when either side has no extent', () => {
    expect(Box.isEmpty({ x: 0, y: 0, w: 0, h: 10 })).toBe(true)
    expect(Box.isEmpty({ x: 0, y: 0, w: 10, h: 0 })).toBe(true)
    expect(Box.isEmpty({ x: 0, y: 0, w: 0, h: 0 })).toBe(true)
    expect(Box.isEmpty({ x: 0, y: 0, w: 10, h: 10 })).toBe(false)
  })
})

describe('6. putContent parentId', () => {
  it('places top-level pasted shapes into the frame and keeps nested structure', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 600, h: 600 } })
    const a = t.rect(10, 10, 50, 50)
    const content = t.editor.getContent([a])!
    const ids = t.editor.putContent(content, { parentId: frame, preservePosition: true })
    expect(ids).toHaveLength(1)
    expect(t.editor.getShape(ids[0]!)!.parentId).toBe(frame)
    expect(t.editor.getSelectedIds()).toEqual(ids)
  })

  it('ignores a missing parent', () => {
    const t = new TestEditor()
    const a = t.rect(10, 10)
    const ids = t.editor.putContent(t.editor.getContent([a])!, { parentId: 'shape:nope' })
    const s = t.editor.getShape(ids[0]!)!
    expect(s.parentId).toBe(s.pageId)
  })

  it('keeps pasted children under their pasted parent', () => {
    const t = new TestEditor()
    const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 400, h: 400 } })
    const inner = t.editor.createShape({ type: 'frame', x: 20, y: 20, props: { w: 100, h: 100 } })
    const child = t.rect(30, 30, 20, 20)
    t.editor.reparentShapes([child], inner)
    const ids = t.editor.putContent(t.editor.getContent([inner])!, { parentId: frame, preservePosition: true })
    const shapes = ids.map((id) => t.editor.getShape(id)!)
    const top = shapes.find((s) => s.type === 'frame')!
    const kid = shapes.find((s) => s.type === 'geo')!
    expect(top.parentId).toBe(frame)
    expect(kid.parentId).toBe(top.id)
  })
})

describe('7. getShapesAtPoint and locked shapes', () => {
  it('includes locked by default (a query), excludes them on request; getShapeAtPoint skips them', () => {
    const t = new TestEditor()
    const id = t.rect(0, 0)
    t.editor.updateShape({ id, locked: true })
    const p = { x: 50, y: 50 }
    expect(t.editor.getShapesAtPoint(p).map((s) => s.id)).toEqual([id])
    expect(t.editor.getShapesAtPoint(p, { includeLocked: false })).toEqual([])
    expect(t.editor.getShapeAtPoint(p)).toBeUndefined()
    expect(t.editor.getShapeAtPoint(p, { includeLocked: true })?.id).toBe(id)
  })
})

describe('8. catalog with shared shape ids', () => {
  const spec = (name: string): ShapeSpec => ({ id: 'shared.star', version: 1, name, viewBox: [0, 0, 10, 10], paths: [{ d: 'M0 0 L10 0 L10 10 Z', fill: 'style', stroke: 'style' }] })
  const plugin = (id: string, name: string): PluginManifest => ({ id, name: id, version: '1.0.0', shapes: [spec(name)], library: [] })

  it('removing one provider hands the shape to the other', () => {
    const c = new Catalog()
    c.add(plugin('p.a', 'from A'))
    c.add(plugin('p.b', 'from B'))
    expect(c.shapes.get('shared.star')!.pluginId).toBe('p.b')
    c.remove('p.b')
    expect(c.shapes.get('shared.star')!.pluginId).toBe('p.a')
    expect(c.shapes.get('shared.star')!.spec.name).toBe('from A')
    c.remove('p.a')
    expect(c.shapes.has('shared.star')).toBe(false)
  })

  it('removing the older provider leaves the newer one in place', () => {
    const c = new Catalog()
    c.add(plugin('p.a', 'from A'))
    c.add(plugin('p.b', 'from B'))
    c.remove('p.a')
    expect(c.shapes.get('shared.star')!.pluginId).toBe('p.b')
  })

  it('the creation tool survives while another plugin still provides it', () => {
    const t = new TestEditor()
    const offA = installPlugin(t.editor, plugin('p.a', 'A'))
    const offB = installPlugin(t.editor, plugin('p.b', 'B'))
    const toolId = specToolId('shared.star')
    offB()
    expect(t.editor.root.children![toolId]).toBeDefined()
    expect(getCatalog(t.editor).shapes.get('shared.star')!.pluginId).toBe('p.a')
    offA()
    expect(t.editor.root.children![toolId]).toBeUndefined()
    expect(getCatalog(t.editor).shapes.has('shared.star')).toBe(false)
  })
})
