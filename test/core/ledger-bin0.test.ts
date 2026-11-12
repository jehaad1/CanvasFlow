import { describe, expect, it } from 'vitest'
import { remapContent } from '../../src/core/editor/content'
import type { CanvasFlowContent } from '../../src/core/editor/content'
import { TestEditor } from './helpers'

const shape = (id: string, type: string, props: Record<string, unknown>) =>
  ({ id, typeName: 'shape', type, pageId: 'p', parentId: 'p', index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props, meta: {} }) as never

describe('ledger bin0: pasted bindings are untrusted', () => {
  it('drops a binding without props instead of letting it throw on every arrow read', () => {
    const c = {
      kind: 'canvasflow/content',
      version: 1,
      shapes: [shape('a', 'arrow', {}), shape('b', 'geo', { w: 10, h: 10 })],
      bindings: [{ id: 'x', typeName: 'binding', type: 'arrow', fromId: 'a', toId: 'b', meta: {} }],
      assets: [],
    } as unknown as CanvasFlowContent
    const { shapes, bindings } = remapContent(c, 'p')
    expect(shapes).toHaveLength(2)
    expect(bindings).toHaveLength(0)
  })

  it('pasting such content leaves the arrow readable', () => {
    const t = new TestEditor()
    const e = t.editor
    const c = {
      kind: 'canvasflow/content',
      version: 1,
      shapes: [shape('a', 'arrow', {}), shape('b', 'geo', { w: 10, h: 10 })],
      bindings: [{ id: 'x', typeName: 'binding', type: 'arrow', fromId: 'a', toId: 'b', props: null, meta: {} }],
      assets: [],
    } as unknown as CanvasFlowContent
    const ids = e.putContent(c)
    expect(ids).toHaveLength(2)
    for (const id of ids) expect(() => e.getArrowBindings(id)).not.toThrow()
  })

  it('keeps well-formed bindings and forces their record kind', () => {
    const c = {
      kind: 'canvasflow/content',
      version: 1,
      shapes: [shape('a', 'arrow', {}), shape('b', 'geo', { w: 10, h: 10 })],
      bindings: [{ id: 'x', typeName: 'page', type: 'arrow', fromId: 'a', toId: 'b', props: { terminal: 'end', anchor: { x: 0.5, y: 0.5 }, isPrecise: false }, meta: {} }],
      assets: [],
    } as unknown as CanvasFlowContent
    const { bindings } = remapContent(c, 'p')
    expect(bindings).toHaveLength(1)
    expect(bindings[0]!.typeName).toBe('binding')
  })
})
