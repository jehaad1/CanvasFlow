import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

describe('keyboard state around a text edit', () => {
  it('releasing Space while a text edit is open ends the pan mode it started outside', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = e.createShape({ type: 'text', x: 100, y: 100, props: { text: 'hi' } }, { select: true })
    t.keyDown(' ')
    expect(e.inputs.isSpaceDown).toBe(true)
    e.startEditing(id)
    t.keyUp(' ')
    expect(e.inputs.isSpaceDown).toBe(false)
    e.stopEditing()
    expect(e.state.cursor.type).toBe('default')
    // A click on the canvas afterwards is a click, not a pan.
    t.pointerDown(600, 600)
    expect(e.inputs.isPanning).toBe(false)
    t.pointerUp(600, 600)
  })

  it('typing a space inside the edit does not turn on pan mode', () => {
    const t = new TestEditor()
    const e = t.editor
    const id = e.createShape({ type: 'text', x: 100, y: 100, props: { text: 'hi' } }, { select: true })
    e.startEditing(id)
    t.keyDown(' ')
    t.keyUp(' ')
    expect(e.inputs.isSpaceDown).toBe(false)
  })
})
