import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TestEditor } from './helpers'
import { SCHEMA_VERSION } from '../../src/core/editor/migrations'
import { memoryStorage, persistencePlugin } from '../../src/core/persistence'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const settle = (ms = 2000) => vi.advanceTimersByTimeAsync(ms)

describe('autosave does not write what the user did not change', () => {
  it('opening a stored document leaves it untouched', async () => {
    const storage = memoryStorage()
    const p1 = persistencePlugin({ key: 'd', storage, delay: 5 })
    const a = new TestEditor({ plugins: [p1] })
    await settle(10)
    a.rect(0, 0)
    await p1.controller.flush()
    const docKey = 'canvasflow:doc:d'
    const writes: string[] = []
    const set = storage.set
    storage.set = (k, v) => {
      writes.push(k)
      return set(k, v)
    }
    const p2 = persistencePlugin({ key: 'd', storage, delay: 5 })
    const b = new TestEditor({ plugins: [p2] })
    await settle()
    expect(b.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(writes.filter((k) => k === docKey)).toEqual([])
    // An edit after the open is still saved.
    b.rect(300, 300)
    await settle()
    expect(writes.filter((k) => k === docKey).length).toBeGreaterThan(0)
  })

  it('a board from a newer version is not rewritten by merely viewing it', async () => {
    const storage = memoryStorage()
    const src = new TestEditor()
    src.rect(0, 0)
    const snap = src.editor.getSnapshot()
    // A record this build cannot keep (no string id) would be dropped by a re-save.
    const text = JSON.stringify({ ...snap, schemaVersion: SCHEMA_VERSION + 1, records: [...snap.records, { typeName: 'future', n: 1 }] })
    storage.data.set('canvasflow:doc:n', text)
    const p = persistencePlugin({ key: 'n', storage, delay: 5 })
    const t = new TestEditor({ plugins: [p] })
    await settle()
    expect(t.editor.isFromNewerVersion).toBe(true)
    expect(storage.data.get('canvasflow:doc:n')).toBe(text)
  })

  it('shapes drawn while the document loads are still saved', async () => {
    const storage = memoryStorage()
    const p1 = persistencePlugin({ key: 'e', storage, delay: 5 })
    const a = new TestEditor({ plugins: [p1] })
    await settle(10)
    a.rect(0, 0)
    await p1.controller.flush()
    const p2 = persistencePlugin({ key: 'e', storage, delay: 5 })
    const b = new TestEditor({ plugins: [p2] })
    b.rect(500, 500)
    await settle()
    const saved = JSON.parse(storage.data.get('canvasflow:doc:e')!) as { records: { typeName: string }[] }
    expect(saved.records.filter((r) => r.typeName === 'shape')).toHaveLength(2)
  })
})

describe('restoring the session', () => {
  it('a restored current page reports whether it is empty', async () => {
    const storage = memoryStorage()
    const p1 = persistencePlugin({ key: 's', storage, delay: 5 })
    const a = new TestEditor({ plugins: [p1] })
    await settle(10)
    const second = a.editor.createPage('two')
    a.rect(0, 0)
    expect(a.editor.currentPageId).toBe(second)
    await p1.controller.flush()
    const p2 = persistencePlugin({ key: 's', storage, delay: 5 })
    const b = new TestEditor({ plugins: [p2] })
    await settle()
    expect(b.editor.currentPageId).toBe(second)
    expect(b.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(b.editor.state.isEmpty).toBe(false)
  })
})
