import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { memoryStorage, persistencePlugin } from '../../src/core/persistence'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('persistence', () => {
  it('saves, restores, and keeps shapes drawn while loading', async () => {
    const storage = memoryStorage()
    const p1 = persistencePlugin({ key: 'doc', storage, delay: 5 })
    const a = new TestEditor({ plugins: [p1] })
    await p1.controller.loaded
    a.rect(0, 0)
    a.editor.setCamera({ x: 10, y: 20, z: 2 })
    await p1.controller.flush()
    expect(storage.data.has('canvasflow:doc:doc')).toBe(true)

    const p2 = persistencePlugin({ key: 'doc', storage, delay: 5 })
    const b = new TestEditor({ plugins: [p2] })
    b.rect(500, 500) // before load finished
    await p2.controller.loaded
    await tick(20)
    expect(b.editor.getCurrentPageShapes()).toHaveLength(2)
    expect(b.editor.camera.z).toBe(2)
  })

  it('retries failed saves and reports status', async () => {
    let fail = true
    const states: string[] = []
    const storage = { get: () => null, set: () => { if (fail) throw new Error('quota') } }
    const p = persistencePlugin({ key: 'x', storage, delay: 1, onStatus: (s) => states.push(s) })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    t.rect(0, 0)
    await tick(20)
    expect(states).toContain('error')
    fail = false
    await p.controller.flush()
    expect(p.controller.status).toBe('saved')
  })
})

describe('persistence across tabs', () => {
  /** A memory adapter two "tabs" share: each tab gets its own handle, and a write by one notifies the other. */
  function sharedStorage() {
    const data = new Map<string, string>()
    const listeners = new Set<{ key: string; cb: () => void; owner: unknown }>()
    const tab = () => {
      const owner = {}
      const write = (k: string, v: string) => {
        data.set(k, v)
        for (const l of listeners) if (l.owner !== owner && l.key === k) l.cb()
      }
      return {
        get: (k: string) => data.get(k) ?? null,
        set: write,
        setSync: write,
        remove: (k: string) => void data.delete(k),
        subscribe: (key: string, cb: () => void) => {
          const l = { key, cb, owner }
          listeners.add(l)
          return () => void listeners.delete(l)
        },
      }
    }
    return { data, tab, listeners }
  }
  const setup = async (storage: ReturnType<ReturnType<typeof sharedStorage>['tab']>, states: string[] = []) => {
    const p = persistencePlugin({ key: 'doc', storage, delay: 5, onStatus: (s) => states.push(s) })
    const t = new TestEditor({ plugins: [p] })
    await p.controller.loaded
    return { p, t }
  }

  it('a clean tab reloads when another tab saves, without echoing the document back', async () => {
    const shared = sharedStorage()
    const a = await setup(shared.tab())
    const writes: string[] = []
    const storageB = shared.tab()
    const setB = storageB.set
    storageB.set = (k, v) => (writes.push(k), setB(k, v))
    const b = await setup(storageB)
    a.t.rect(0, 0)
    await a.p.controller.flush()
    await tick(20)
    expect(b.t.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(b.p.controller.status).toBe('saved')
    // Loading what A wrote was not an edit: B wrote nothing back.
    expect(writes.filter((k) => k === 'canvasflow:doc:doc')).toHaveLength(0)
  })

  it('a notification for the text this tab just wrote is an echo: no conflict, no reload', async () => {
    const shared = sharedStorage()
    const states: string[] = []
    const storage = shared.tab()
    // This adapter reports its own writes back (a storage that cannot tell who wrote).
    let notify: (() => void) | null = null
    const echoing = { ...storage, subscribe: (_k: string, cb: () => void) => ((notify = cb), () => {}) }
    const a = await setup(echoing as never, states)
    a.t.rect(0, 0)
    await a.p.controller.flush()
    a.t.rect(100, 0)
    notify!()
    await tick(30)
    expect(states).not.toContain('conflict')
    expect(a.t.editor.getCurrentPageShapes()).toHaveLength(2)
  })

  it('a tab that edited and finished saving is clean again: the next external save loads, it is not a conflict', async () => {
    const shared = sharedStorage()
    const statesB: string[] = []
    const a = await setup(shared.tab())
    const b = await setup(shared.tab(), statesB)
    b.t.rect(500, 500)
    await b.p.controller.flush()
    await tick(20)
    expect(b.p.controller.status).toBe('saved')
    a.t.rect(0, 0)
    await a.p.controller.flush()
    await tick(30)
    expect(statesB).not.toContain('conflict')
    expect(b.p.controller.status).toBe('saved')
  })

  it('a tab with unsaved edits keeps them, reports a conflict, and leaves the other tab document alone', async () => {
    const shared = sharedStorage()
    const statesB: string[] = []
    const a = await setup(shared.tab())
    const b = await setup(shared.tab(), statesB)
    // B has an edit that is not saved yet when A's document arrives.
    const mine = b.t.rect(500, 500)
    a.t.rect(0, 0)
    a.t.rect(100, 0)
    await a.p.controller.flush()
    await tick(30)
    expect(statesB).toContain('conflict')
    expect(b.p.controller.status).toBe('conflict')
    expect(b.t.editor.getShape(mine as never)).toBeDefined()
    expect(b.t.editor.getCurrentPageShapes()).toHaveLength(1)
    // B's edits went to the side copy; A's document was not overwritten.
    const doc = JSON.parse(shared.data.get('canvasflow:doc:doc')!) as { records: { typeName: string }[] }
    expect(doc.records.filter((r) => r.typeName === 'shape')).toHaveLength(2)
    const side = JSON.parse(shared.data.get('canvasflow:doc:doc:conflict')!) as { records: { typeName: string }[] }
    expect(side.records.filter((r) => r.typeName === 'shape')).toHaveLength(1)
    expect(b.p.controller.status).toBe('conflict')
  })

  it('resolveConflict("external") takes the stored document, ("local") overwrites it', async () => {
    for (const choice of ['external', 'local'] as const) {
      const shared = sharedStorage()
      const a = await setup(shared.tab())
      const b = await setup(shared.tab())
      b.t.rect(500, 500)
      a.t.rect(0, 0)
      a.t.rect(100, 0)
      await a.p.controller.flush()
      await tick(30)
      expect(b.p.controller.status).toBe('conflict')
      await b.p.controller.resolveConflict(choice)
      expect(b.p.controller.status).toBe('saved')
      expect(shared.data.has('canvasflow:doc:doc:conflict')).toBe(false)
      const stored = JSON.parse(shared.data.get('canvasflow:doc:doc')!) as { records: { typeName: string }[] }
      const shapesStored = stored.records.filter((r) => r.typeName === 'shape').length
      if (choice === 'external') {
        expect(b.t.editor.getCurrentPageShapes()).toHaveLength(2)
        expect(shapesStored).toBe(2)
      } else {
        expect(b.t.editor.getCurrentPageShapes()).toHaveLength(1)
        expect(shapesStored).toBe(1)
      }
    }
  })

  it('ignores a notification with no usable document, and stops listening on dispose', async () => {
    const shared = sharedStorage()
    const a = await setup(shared.tab())
    const b = await setup(shared.tab())
    a.t.rect(0, 0)
    await a.p.controller.flush()
    await tick(20)
    expect(b.t.editor.getCurrentPageShapes()).toHaveLength(1)
    // A third writer stores garbage: both tabs keep their documents and stay saved.
    shared.tab().set('canvasflow:doc:doc', 'not json')
    await tick(20)
    expect(b.t.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(b.p.controller.status).toBe('saved')
    expect(shared.listeners.size).toBe(2)
    b.t.editor.dispose()
    expect(shared.listeners.size).toBe(1)
  })
})
