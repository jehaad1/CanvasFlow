import { describe, expect, it } from 'vitest'
import { createEditor, History } from '../../src/core/index'

describe('history options', () => {
  it('a limit that is not a number keeps the default bound instead of growing forever', () => {
    const h = new History(() => {}, () => ({ selectedIds: [], pageId: null }) as never, { limit: Number.NaN })
    for (let i = 0; i < 500; i++) h.record({ added: { [`shape:${i}`]: { id: `shape:${i}`, typeName: 'shape' } }, updated: {}, removed: {} } as never)
    expect(h.undos.length).toBe(200)
    const e = createEditor({ historyLimit: Number.NaN })
    for (let i = 0; i < 400; i++) e.createShape({ type: 'geo', x: i, y: 0 })
    expect(e.history.undos.length).toBe(300)
  })

  it("merging nudges follows the editor's scheduler clock, not the wall clock", () => {
    let t = 0
    const e = createEditor({
      scheduler: { now: () => t, raf: () => 0, caf: () => {}, setTimeout: () => 0, clearTimeout: () => {} },
    })
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    const steps = e.history.undos.length
    e.nudgeShapes([id], 1, 0)
    t += 10_000
    e.nudgeShapes([id], 1, 0)
    // Ten seconds apart on the editor's clock: two steps, even though the wall clock moved by microseconds.
    expect(e.history.undos.length).toBe(steps + 2)
  })
})
