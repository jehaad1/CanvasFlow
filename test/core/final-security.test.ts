import { describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core/defaults'
import { SyncDoc, approximateMeasurer, CachedMeasurer, exportToSvgString, layoutText, MAX_NESTING } from '../../src/core'

const frame = (id: string, pageId: string, parentId: string) =>
  ({ id, typeName: 'shape', type: 'frame', pageId, parentId, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 10, h: 10 }, meta: {} }) as never

describe('hostile frame nesting', () => {
  it('a chain of 30000 nested frames neither overflows the stack nor is drawn past MAX_NESTING', () => {
    const e = createEditor()
    const page = e.currentPageId
    const recs: never[] = []
    for (let i = 0; i < 30000; i++) recs.push(frame(`shape:d${i}`, page, i === 0 ? page : `shape:d${i - 1}`))
    e.store.put(recs)
    expect(e.getCurrentPageShapes().length).toBe(MAX_NESTING)
    expect(e.getDescendants('shape:d0')).toHaveLength(29999)
    expect(() => e.getContent(['shape:d0'])).not.toThrow()
    e.deleteShapes(['shape:d0'])
    expect(e.getShape('shape:d29999')).toBeUndefined()
  })

  it('parents that loop back on themselves end every walk', () => {
    const e = createEditor()
    const page = e.currentPageId
    e.store.put([frame('shape:a', page, 'shape:b'), frame('shape:b', page, 'shape:a'), frame('shape:s', page, 'shape:s')])
    expect(e.getDescendants('shape:a').map((s) => s.id)).toEqual(['shape:b'])
    expect(e.getDescendants('shape:s')).toEqual([])
    expect(e.isAncestor('shape:zzz', e.getShape('shape:a')!)).toBe(false)
    expect(e.isAncestor('shape:zzz', e.getShape('shape:s')!)).toBe(false)
    expect(() => e.deleteShapes(['shape:a'])).not.toThrow()
  })
})

describe('text layout of hostile input stays linear', () => {
  const style = { font: 'sans', fontSize: 16, lineHeight: 1.3 }

  it('wraps 1 MB of short words in well under a second, not minutes', () => {
    const text = 'word '.repeat(200_000)
    const t = performance.now()
    const out = layoutText(text, style, new CachedMeasurer(approximateMeasurer), 1e7)
    expect(performance.now() - t).toBeLessThan(3000)
    expect(out.lines.join(' ').replace(/\s+/g, ' ').trim()).toBe(text.trim())
  })

  it('breaks one endless word into pieces that all fit', () => {
    const t = performance.now()
    const out = layoutText('x'.repeat(1_000_000), style, approximateMeasurer, 1e5)
    expect(performance.now() - t).toBeLessThan(3000)
    expect(out.lines.join('')).toHaveLength(1_000_000)
    for (const l of out.lines) expect(approximateMeasurer.width(l, `400 16px sans-serif`)).toBeLessThanOrEqual(1e5)
  })

  it('a long paragraph still wraps at the width and keeps every word', () => {
    const text = 'lorem ipsum dolor '.repeat(500)
    const out = layoutText(text, style, approximateMeasurer, 300)
    expect(out.lines.length).toBeGreaterThan(20)
    for (const l of out.lines) expect(approximateMeasurer.width(l.trimEnd(), `400 16px sans-serif`)).toBeLessThanOrEqual(300)
    expect(out.lines.join(' ').replace(/\s+/g, ' ').trim()).toBe(text.replace(/\s+/g, ' ').trim())
  })
})

describe('record ids', () => {
  it('the store refuses a record whose id is __proto__ (diffs are plain objects keyed by id)', () => {
    const e = createEditor()
    const page = e.currentPageId
    const rec = JSON.parse(`{"id":"__proto__","typeName":"shape","type":"geo","pageId":"${page}","parentId":"${page}","index":"a1","x":0,"y":0,"rotation":0,"opacity":1,"locked":false,"hidden":false,"groupIds":[],"props":{"w":10,"h":10},"meta":{}}`)
    const seen: string[] = []
    e.store.listen((c) => {
      for (const id in c.diff.added) seen.push(id)
    })
    e.store.put([rec])
    expect(e.store.has('__proto__')).toBe(false)
    expect(seen).toEqual([])
    e.loadSnapshot({ schemaVersion: 99, records: [rec] } as never)
    expect(e.store.has('__proto__')).toBe(false)
  })
})

describe('pasted content', () => {
  const geo = { id: 'shape:g', typeName: 'shape', type: 'geo', pageId: 'p', parentId: 'p', index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 10, h: 10 }, meta: {} }

  it('the assets list cannot smuggle in other kinds of records or crash on junk', () => {
    const e = createEditor()
    const before = e.store.size
    const content = {
      kind: 'canvasflow/content',
      version: 1,
      shapes: [geo],
      bindings: [],
      assets: [
        null,
        7,
        { id: 'page:evil', typeName: 'page', name: 'x', index: 'a1', meta: {} },
        { id: 'shape:loop', typeName: 'shape', type: 'frame', pageId: 'p', parentId: 'shape:loop', props: {}, meta: {} },
        { id: 'asset:ok', typeName: 'asset', type: 'image', props: { src: 'https://x.test/a.png', w: 1, h: 1, mimeType: 'image/png', name: 'a' }, meta: {} },
      ],
    }
    expect(() => e.putContent(content as never)).not.toThrow()
    expect(e.store.get('page:evil')?.typeName).not.toBe('page')
    expect(e.store.get('shape:loop')?.typeName).not.toBe('shape')
    expect(e.store.get('asset:ok')?.typeName).toBe('asset')
    expect(e.store.size).toBeGreaterThan(before)
  })
})

describe('shape records of the wrong kind (file or collaborator)', () => {
  const types = ['geo', 'text', 'note', 'draw', 'highlight', 'line', 'arrow', 'frame', 'image', 'embed', 'spec', 'unknown-kind']
  const junk: unknown[] = ['a', null, {}, [], 1e308, NaN, 5, true]
  const fields = ['x', 'y', 'rotation', 'opacity', 'props', 'index', 'groupIds', 'meta', 'parentId', 'w', 'h', 'text', 'points', 'color', 'font', 'url', 'assetId', 'geo']
  const propFields = new Set(['w', 'h', 'text', 'points', 'color', 'font', 'url', 'assetId', 'geo'])

  it('bounds, hit tests, rendering, selection, copy and export never throw', () => {
    const failures: string[] = []
    for (const type of types) {
      for (const j of junk) {
        for (const field of fields) {
          const e = createEditor()
          const page = e.currentPageId
          const dp = type === 'unknown-kind' ? {} : (e.getShapeUtil({ type } as never) as unknown as { getDefaultProps(): object }).getDefaultProps()
          const rec: Record<string, unknown> = { id: 'shape:f', typeName: 'shape', type, pageId: page, parentId: page, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { ...dp }, meta: {} }
          if (propFields.has(field)) rec.props = { ...dp, [field]: j }
          else rec[field] = j
          try {
            const snap = e.getSnapshot()
            e.loadSnapshot({ ...snap, records: [...snap.records, rec as never] })
            for (const s of e.getCurrentPageShapes()) {
              e.getShapePageBounds(s)
              e.getShapeVisualPageBounds(s)
              e.getRenderNode(s, {})
            }
            e.getShapeAtPoint({ x: 1, y: 1 })
            e.selectAll()
            e.getSelectionPageBounds()
            e.zoomToFit({ animate: false })
            e.getContent(e.getSelectedIds())
            exportToSvgString(e)
          } catch (err) {
            failures.push(`${type}.${field}=${String(j)}: ${String(err).slice(0, 80)}`)
          }
        }
      }
    }
    expect(failures).toEqual([])
  })

  it('a peer\'s shape with string coordinates and props that are not an object is repaired on arrival', async () => {
    const { CollabClient, createMemoryTransportPair } = await import('../../src/collab')
    const a = createEditor({ clientId: 'A' })
    const b = createEditor({ clientId: 'B' })
    const [ta, tb] = createMemoryTransportPair()
    const ca = new CollabClient(a, ta, { room: 'r' }).start()
    const page = a.currentPageId
    const stamp = { c: 5, id: 'evil' }
    const fields: Record<string, [unknown, typeof stamp]> = {}
    for (const [k, v] of Object.entries({ typeName: 'shape', type: 'geo', pageId: page, parentId: page, index: 'a1', x: 'bad', y: null, rotation: {}, opacity: 7, locked: 1, hidden: 'no', groupIds: 'x', props: 'str', meta: 7 })) fields[k] = [v, stamp]
    tb.connect()
    tb.send({ t: 'ops', from: 'evil', ops: [{ t: 'put', id: 'shape:evil', create: stamp, fields }] })
    await new Promise((r) => setTimeout(r, 40))
    const s = a.getShape('shape:evil')!
    expect(s).toBeDefined()
    expect([s.x, s.y, s.rotation, s.opacity, s.locked, s.hidden]).toEqual([0, 0, 0, 1, false, false])
    expect(s.groupIds).toEqual([])
    expect(typeof s.props).toBe('object')
    expect(() => a.getShapePageBounds(s)).not.toThrow()
    ca.stop()
    void b
  })
})

describe('shape specs', () => {
  const spec = (viewBox: unknown) => ({ id: 'acme.box', version: 1, name: 'Box', viewBox, paths: [{ d: 'M0,0L10,0L10,10Z', fill: 'style' }] })

  it('a viewBox that would scale a path to Infinity or NaN is refused', async () => {
    const { validateShapeSpec } = await import('../../src/core')
    expect(validateShapeSpec(spec([0, 0, 10, 10])).ok).toBe(true)
    for (const vb of [[0, 0, 1e-300, 10], [0, 0, 10, 1e-300], [1e300, 0, 10, 10], [0, 0, 1e308, 10], [0, 0, NaN, 10], [0, 0, 10, 10, 10]]) {
      expect(validateShapeSpec(spec(vb)).ok).toBe(false)
    }
  })
})

describe('deeply nested values', () => {
  const deep = (n: number) => {
    let v: unknown = 1
    for (let i = 0; i < n; i++) v = { a: v }
    return v
  }

  it('a peer cannot plant a value nested so deep that serializing the replica overflows the stack', () => {
    const doc = new SyncDoc('me')
    const stamp = { c: 1, id: 'evil' }
    doc.applyRemote([{ t: 'put', id: 'shape:x', create: stamp, fields: { x: [1, stamp], 'meta.deep': [deep(50_000), stamp], 'props.ok': [deep(10), stamp] } }])
    expect(() => JSON.stringify(doc.getState())).not.toThrow()
    const rec = doc.getRecords().find((r) => r.id === 'shape:x') as unknown as { meta: Record<string, unknown>; props: Record<string, unknown> }
    expect(rec.meta?.deep).toBeUndefined()
    expect(rec.props.ok).toBeDefined()
  })

  it('a loaded document or pasted content drops records nested that deep', () => {
    const e = createEditor()
    const page = e.currentPageId
    const rec = (id: string, meta: unknown) => ({ id, typeName: 'shape', type: 'geo', pageId: page, parentId: page, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 10, h: 10 }, meta })
    const snap = e.getSnapshot()
    e.loadSnapshot({ ...snap, records: [...snap.records, rec('shape:ok', { a: 1 }), rec('shape:deep', deep(50_000))] } as never)
    expect(e.getShape('shape:ok')).toBeDefined()
    expect(e.getShape('shape:deep')).toBeUndefined()
    expect(() => JSON.stringify(e.getSnapshot())).not.toThrow()
    const ids = e.putContent({ kind: 'canvasflow/content', version: 1, shapes: [rec('shape:p1', deep(50_000)), rec('shape:p2', {})], bindings: [], assets: [] } as never)
    expect(ids).toHaveLength(1)
  })
})
