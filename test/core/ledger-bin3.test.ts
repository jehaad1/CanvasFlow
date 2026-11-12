import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { memoryStorage, persistencePlugin } from '../../src/core/persistence'
import { validateShapeSpec } from '../../src/core/shapes/SpecShape'
import { validatePluginManifest } from '../../src/core/plugins'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

describe('ledger bin3: persistence', () => {
  it('shapes drawn while a new key loads are not duplicated', async () => {
    const storage = memoryStorage()
    const p = persistencePlugin({ key: 'fresh', storage, delay: 5 })
    const t = new TestEditor({ plugins: [p] })
    t.rect(10, 10) // before the (empty) load finished
    await p.controller.loaded
    await tick(20)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })

  it('shapes drawn while a corrupt document loads are not duplicated', async () => {
    const storage = memoryStorage({ 'canvasflow:doc:bad': '{not json' })
    const p = persistencePlugin({ key: 'bad', storage, delay: 5 })
    const t = new TestEditor({ plugins: [p] })
    t.rect(10, 10)
    await p.controller.loaded
    await tick(20)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(storage.data.get('canvasflow:doc:bad:corrupt')).toBe('{not json')
  })

  it('a store whose set() throws synchronously cannot wedge loading of a corrupt document', async () => {
    const storage = {
      get: () => '{not json',
      set: () => {
        throw new Error('quota')
      },
    }
    const p = persistencePlugin({ key: 'bad2', storage, delay: 5 })
    new TestEditor({ plugins: [p] })
    const found = await Promise.race([p.controller.loaded, tick(200).then(() => 'hung' as const)])
    expect(found).toBe(false)
  })
})

describe('ledger bin3: shape spec validation (untrusted data)', () => {
  const base = { id: 'acme.x', version: 1, name: 'X', viewBox: [0, 0, 10, 10], paths: [{ d: 'M0 0 L10 10' }] }

  it('rejects tags that are not a list of short strings', () => {
    expect(validateShapeSpec({ ...base, tags: 'abc' }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, tags: [1] }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, tags: ['ok'] }).ok).toBe(true)
  })

  it('a manifest with bad tags is rejected before it can break catalog search', () => {
    const m = { id: 'acme.kit', name: 'Kit', version: '1.0.0', shapes: [{ ...base, tags: [5] }] }
    expect(validatePluginManifest(m).ok).toBe(false)
  })

  it('rejects non-string author and description', () => {
    expect(validateShapeSpec({ ...base, author: 5 }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, description: {} }).ok).toBe(false)
  })

  it('rejects a default size given as strings', () => {
    expect(validateShapeSpec({ ...base, defaultSize: { w: '5', h: '5' } }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, defaultSize: { w: 50, h: 40 } }).ok).toBe(true)
  })

  it('rejects a label box with a negative size', () => {
    expect(validateShapeSpec({ ...base, label: { x: 0, y: 0, w: -5, h: 4 } }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, label: { x: 0, y: 0, w: 5, h: 4 } }).ok).toBe(true)
  })

  it('counts the outline toward the size limit and requires a string', () => {
    expect(validateShapeSpec({ ...base, outline: 5 }).ok).toBe(false)
    const huge = 'M0 0 L1 1 '.repeat(40_000)
    expect(validateShapeSpec({ ...base, outline: huge }).ok).toBe(false)
  })
})

describe('ledger bin3: spec shape hit-testing matches the painted fill', () => {
  it('an open path with a fill is hit inside, because SVG fills it as if it were closed', async () => {
    const { installPlugin, placeSpec } = await import('../../src/core/plugins')
    const t = new TestEditor()
    installPlugin(t.editor, {
      id: 'acme.open',
      name: 'Open',
      version: '1.0.0',
      shapes: [{ id: 'acme.tri', version: 1, name: 'Tri', viewBox: [0, 0, 100, 100], paths: [{ d: 'M0 100 L50 0 L100 100', fill: '#336699', stroke: 'none' }], defaultSize: { w: 200, h: 200 } }],
    })
    const id = placeSpec(t.editor, 'acme.tri', { x: 300, y: 300 })!
    expect(id).toBeTruthy()
    // Well inside the triangle, far from every stroke.
    expect(t.editor.getShapeAtPoint({ x: 300, y: 360 }, { margin: 1 })?.id).toBe(id)
    // Outside the triangle but inside the bounding box.
    expect(t.editor.getShapeAtPoint({ x: 215, y: 215 }, { margin: 1 })).toBeUndefined()
  })
})
