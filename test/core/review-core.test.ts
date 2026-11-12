import { afterEach, describe, expect, it, vi } from 'vitest'
import { TestEditor } from './helpers'
import { memoryStorage, persistencePlugin } from '../../src/core/persistence'
import { exportToSvgString } from '../../src/core/render/export'
import { installPlugin, placeSpec } from '../../src/core/plugins'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

afterEach(() => vi.restoreAllMocks())

describe('SVG export is always well-formed XML', () => {
  it('drops characters XML cannot carry from the embedded font CSS', () => {
    const t = new TestEditor()
    t.rect(0, 0)
    const r = exportToSvgString(t.editor, { fontCss: '@font-face{src:url(x)}\u0000\u0001\u000b￾]]>' })!
    // Anything below U+0020 other than tab, newline and carriage return, and U+FFFE/U+FFFF, makes an XML parser reject the file.
    expect(r.svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/)
    // The CSS itself, and the CDATA escape, are still there.
    expect(r.svg).toContain('@font-face{src:url(x)}')
    expect(r.svg).toContain(']]]]><![CDATA[>')
  })
})

describe('host callbacks that throw cannot break autosave', () => {
  it('an onStatus that throws still lets the plugin load and save', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const storage = memoryStorage()
    const p = persistencePlugin({
      key: 'k',
      storage,
      delay: 2,
      onStatus: () => {
        throw new Error('boom')
      },
    })
    // Setting the plugin up reports 'loading': that must not make the editor's constructor throw.
    const t = new TestEditor({ plugins: [p] })
    expect(await Promise.race([p.controller.loaded, sleep(200).then(() => 'hung')])).toBe(false)
    t.rect(0, 0)
    await p.controller.flush()
    expect(storage.data.has('canvasflow:doc:k')).toBe(true)
    expect(p.controller.status).toBe('saved')
  })

  it('an onLoaded that throws still settles `loaded`', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const p = persistencePlugin({
      key: 'k',
      storage: memoryStorage(),
      onLoaded: () => {
        throw new Error('boom')
      },
    })
    new TestEditor({ plugins: [p] })
    expect(await Promise.race([p.controller.loaded, sleep(200).then(() => 'hung')])).toBe(false)
  })

  it('a storage adapter whose subscribe throws still loads and saves', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const storage = Object.assign(memoryStorage(), {
      subscribe: () => {
        throw new Error('no BroadcastChannel')
      },
    })
    const p = persistencePlugin({ key: 'k', storage, delay: 2 })
    const t = new TestEditor({ plugins: [p] })
    expect(await Promise.race([p.controller.loaded, sleep(200).then(() => 'hung')])).toBe(false)
    t.rect(0, 0)
    await p.controller.flush()
    expect(storage.data.has('canvasflow:doc:k')).toBe(true)
  })
})

describe('action registry listeners', () => {
  it('a listener that throws does not starve the others or abort register / rebind', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = new TestEditor()
    const calls: string[] = []
    t.editor.actions.onChange(() => {
      calls.push('bad')
      throw new Error('boom')
    })
    t.editor.actions.onChange(() => calls.push('good'))
    const off = t.editor.actions.register({ id: 'x.test', label: 'Test', run: () => {} })
    expect(calls).toEqual(['bad', 'good'])
    expect(t.editor.actions.get('x.test')).toBeDefined()
    t.editor.actions.rebind('x.test', 'mod+shift+9')
    expect(calls).toEqual(['bad', 'good', 'bad', 'good'])
    off()
  })
})

describe('plugins in a view-only editor', () => {
  it('placeSpec returns null and writes nothing', () => {
    const t = new TestEditor()
    installPlugin(t.editor, { id: 'acme.ro', name: 'RO', version: '1.0.0', shapes: [{ id: 'acme.ro-box', version: 1, name: 'Box', viewBox: [0, 0, 10, 10], paths: [{ d: 'M0,0L10,0L10,10L0,10Z' }] }] })
    t.editor.setReadonly(true)
    const records = t.editor.store.size
    expect(placeSpec(t.editor, 'acme.ro-box', { x: 0, y: 0 })).toBeNull()
    expect(t.editor.store.size).toBe(records)
    expect(t.editor.canUndo).toBe(false)
  })
})
