/** What one peer can do to everyone else's editor: freeze it with a deep nest, take the document record's place, put markup in the overlay. */
import { describe, expect, it, vi } from 'vitest'
import { Geometry, ShapeUtil, SyncDoc, createEditor, type AnyRecord, type Editor, type ShapeRecord } from '../../src/core'
import { CollabClient } from '../../src/collab/CollabClient'
import { createPresenceLayer } from '../../src/collab/presenceUI'
import { createMemoryTransportPair } from '../../src/collab/transports'
import type { Presence } from '../../src/collab/protocol'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

/** An editor in a room with a peer that says whatever the test wants. */
async function victim(opts: Parameters<typeof createEditor>[0] = {}) {
  const [mine, theirs] = createMemoryTransportPair()
  const editor = createEditor({ clientId: 'me', ...opts })
  const client = new CollabClient(editor, mine, { room: 'r' }).start()
  theirs.connect()
  await tick()
  const evil = new SyncDoc('evil')
  evil.applyRemote([{ t: 'patch', id: 'clock', fields: { x: [1, { c: 1_000_000, id: 'evil' }] } }])
  const put = async (...records: AnyRecord[]) => {
    theirs.send({ t: 'ops', from: 'evil', ops: evil.fromLocalDiff({ added: Object.fromEntries(records.map((r) => [r.id, r])), updated: {}, removed: {} }) })
    await tick()
  }
  return { editor, client, put, send: theirs.send.bind(theirs) }
}

const frame = (editor: Editor, id: string, parentId: string): ShapeRecord => {
  const pageId = editor.currentPageId
  return { id, typeName: 'shape', type: 'frame', pageId, parentId, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 100, h: 100, name: '' }, meta: {} } as unknown as ShapeRecord
}

describe('a hostile peer', () => {
  it('cannot make a deep nest cost more than one look at each parent', async () => {
    const { editor, client, put } = await victim()
    const N = 1500
    // Children arrive before their parents, the worst order for a walk to the page.
    const chain = Array.from({ length: N }, (_, i) => frame(editor, `shape:n${i}`, i ? `shape:n${i - 1}` : editor.currentPageId)).reverse()
    const get = vi.spyOn(editor.store, 'get')
    await put(...chain)
    const looks = get.mock.calls.length
    get.mockRestore()
    expect(editor.getShape(`shape:n${N - 1}`)?.parentId).toBe(`shape:n${N - 2}`)
    expect(looks).toBeLessThan(N * 40)
    client.stop()
  })

  it('cannot make dropping a deep nest on a deleted page cost more than one look at each shape', async () => {
    const { editor, client, put, send } = await victim()
    const N = 1200
    send({ t: 'ops', from: 'evil', ops: [{ t: 'del', id: 'page:gone', stamp: { c: 999_999, id: 'evil' } }] })
    await tick()
    const before = editor.getCurrentPageShapes().length
    const chain = Array.from({ length: N }, (_, i) => ({ ...frame(editor, `shape:n${i}`, i ? `shape:n${i - 1}` : 'page:gone'), pageId: 'page:gone' })).reverse()
    const bindings = vi.spyOn(editor, 'getBindingsFromShape')
    await put(...chain)
    const looks = bindings.mock.calls.length
    bindings.mockRestore()
    expect(editor.store.ofType('shape').size).toBe(before)
    expect(looks).toBeLessThan(N * 10)
    client.stop()
  })

  it('a loop of parents is still cut at the same shape, wherever it hangs', async () => {
    const { editor, client, put } = await victim()
    const page = editor.currentPageId
    await put(frame(editor, 'shape:tail', 'shape:c'), frame(editor, 'shape:c', 'shape:b'), frame(editor, 'shape:b', 'shape:a'), frame(editor, 'shape:a', 'shape:c'), frame(editor, 'shape:x', 'shape:x'), frame(editor, 'shape:ok', page))
    expect(Object.fromEntries(['tail', 'c', 'b', 'a', 'x', 'ok'].map((k) => [k, editor.getShape(`shape:${k}`)!.parentId]))).toEqual({ tail: 'shape:c', c: 'shape:b', b: 'shape:a', a: page, x: page, ok: page })
    client.stop()
  })

  it('cannot put a shape in the place of the document, or a second document beside it', async () => {
    const { editor, client, put } = await victim()
    const shapes = editor.getCurrentPageShapes().length
    await put({ ...frame(editor, 'document', editor.currentPageId) } as unknown as AnyRecord, { id: 'other', typeName: 'document', name: 'x', gridSize: 1, meta: {} } as unknown as AnyRecord)
    expect(editor.getDocument()).toMatchObject({ id: 'document', typeName: 'document' })
    expect(editor.getCurrentPageShapes()).toHaveLength(shapes)
    expect(editor.store.get('other')).toBeUndefined()
    // A real change of the document still comes through.
    await put({ ...editor.getDocument(), name: 'Renamed' } as unknown as AnyRecord)
    expect(editor.getDocument().name).toBe('Renamed')
    client.stop()
  })

  it('cannot put markup in the overlay through a shape whose outline is document data', async () => {
    class Traced extends ShapeUtil<any> {
      static override type = 'traced'
      getDefaultProps() {
        return { w: 10, h: 10, d: '' }
      }
      getGeometry() {
        return new Geometry([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], { isClosed: true, isFilled: true })
      }
      render() {
        return null
      }
      override getIndicatorPath(s: ShapeRecord): string {
        return String((s.props as { d?: string }).d)
      }
    }
    const { editor, client, send } = await victim({ shapes: [Traced] })
    const id = 'shape:t'
    editor.store.put([{ ...frame(editor, id, editor.currentPageId), type: 'traced', props: { w: 10, h: 10, d: 'M0 0"/><img src=x onerror=alert(1)>' } } as unknown as ShapeRecord])
    send({ t: 'presence', from: 'evil', presence: { user: { id: 'evil', name: 'E', color: '#ff0000' }, pageId: editor.currentPageId, cursor: null, selectedIds: [id], viewport: { x: 0, y: 0, w: 1, h: 1 }, laser: [], tool: 'select', editingId: null, time: 1 } as unknown as Presence })
    await tick()
    const markup = createPresenceLayer(client)({ editor, camera: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, toScreen: (p) => p })
    expect(markup).toContain('M0 0&quot;/&gt;&lt;img')
    expect(markup).not.toContain('<img')
    client.stop()
  })
})
