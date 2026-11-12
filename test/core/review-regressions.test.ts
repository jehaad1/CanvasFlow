import { describe, expect, it } from 'vitest'
import { Geometry, defineShape, g, rectVertices } from '../../src/core'
import { StateNode } from '../../src/core/editor/StateNode'
import { TestEditor } from './helpers'

describe('a line or arrow being placed whose shape a peer deletes', () => {
  for (const tool of ['line', 'arrow'] as const) {
    it(`${tool}: the open undo step is rolled back, so later edits make steps of their own`, () => {
      const t = new TestEditor()
      const e = t.editor
      e.setTool(tool)
      t.click(100, 100)
      expect(e.history.isOpen).toBe(true)
      const id = e.getSelectedIds()[0]!
      expect(id).toBeTruthy()
      const steps = e.history.undos.length
      e.mergeRemoteChanges(() => e.store.remove([id]))
      t.pointerMove(200, 200)
      // The path ended and no step was left open.
      expect(e.history.isOpen).toBe(false)
      expect(e.history.undos.length).toBe(steps)
      t.rect(0, 0)
      t.rect(300, 0)
      expect(e.history.undos.length).toBe(steps + 2)
    })
  }
})

describe('plugins removed out of order', () => {
  const kind = (type: string) =>
    defineShape({
      type,
      props: () => ({ w: 40, h: 40 }),
      geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }),
      render: () => g([]),
    })
  class ToolA extends StateNode {
    static override id = 'review-order-tool'
  }
  class ToolB extends StateNode {
    static override id = 'review-order-tool'
  }

  it('a plugin removed under a later one is not brought back when the later one goes', () => {
    const e = new TestEditor().editor
    const offA = e.use({ name: 'a', shapes: [kind('review-order')], tools: [ToolA] })
    const offB = e.use({ name: 'b', shapes: [kind('review-order')], tools: [ToolB] })
    offA()
    // The later plugin still owns both.
    expect(e.root.children!['review-order-tool']).toBeInstanceOf(ToolB)
    expect(e.hasShapeUtil('review-order')).toBe(true)
    offB()
    expect(e.hasShapeUtil('review-order')).toBe(false)
    expect(e.root.children!['review-order-tool']).toBeUndefined()
  })

  it('three deep, the middle one first: the built-in comes back at the end, not a removed plugin', () => {
    const e = new TestEditor().editor
    const builtin = e.getShapeUtil('geo')
    const offs = [kind('geo'), kind('geo'), kind('geo')].map((u, i) => e.use({ name: `p${i}`, shapes: [u] }))
    offs[1]!()
    offs[2]!()
    // Plugin 0 is still installed and is what is left.
    expect(e.getShapeUtil('geo')).not.toBe(builtin)
    offs[0]!()
    expect(e.getShapeUtil('geo')).toBe(builtin)
  })
})
