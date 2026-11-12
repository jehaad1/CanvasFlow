import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

const noSnap = { initialState: { objectSnap: false } }

function withFrame() {
  const t = new TestEditor(noSnap)
  const frame = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 600, h: 500 } })
  return { t, frame }
}

describe('ledger bin1: creation lands in one undo step', () => {
  it('a clicked box inside a frame is created and parented in one step', () => {
    const { t, frame } = withFrame()
    t.editor.setTool('rectangle')
    t.click(300, 250)
    const created = t.editor.getCurrentPageShapes().filter((s) => s.type === 'geo')
    expect(created).toHaveLength(1)
    expect(created[0]!.parentId).toBe(frame)
    t.editor.undo()
    expect(t.editor.getCurrentPageShapes().filter((s) => s.type === 'geo')).toHaveLength(0)
  })

  it('a dragged line inside a frame is parented by the frame', () => {
    const { t, frame } = withFrame()
    t.editor.setTool('line')
    t.drag([100, 100], [300, 300])
    const line = t.editor.getCurrentPageShapes().find((s) => s.type === 'line')!
    expect(line.parentId).toBe(frame)
  })

  it('a multi-point line inside a frame is parented by the frame', () => {
    const { t, frame } = withFrame()
    t.editor.setTool('line')
    t.click(100, 100)
    t.click(300, 120)
    t.key('Enter')
    const line = t.editor.getCurrentPageShapes().find((s) => s.type === 'line')!
    expect(line).toBeTruthy()
    expect(line.parentId).toBe(frame)
  })
})
