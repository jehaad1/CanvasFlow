import { expect, it } from 'vitest'
import { TestEditor } from './helpers'

it('does not open the text of a shape on a page that leaving the tool switched away from', () => {
  const t = new TestEditor()
  const e = t.editor
  const one = e.currentPageId
  const shape = e.createShape({ type: 'geo', props: { w: 50, h: 50 } } as never)
  const two = e.createPage('two')
  // A line being placed point by point keeps its undo step open across a page switch.
  e.setTool('line')
  t.pointerDown(300, 300)
  t.pointerUp(300, 300)
  e.setCurrentPage(one)
  e.startEditing(shape)
  // Closing the line's step may go back to page two, where this shape is not.
  const { editingId } = e.state
  expect(editingId === null || e.getShape(editingId)?.pageId === e.currentPageId).toBe(true)
  expect([one, two]).toContain(e.currentPageId)
  // Editing works once the page is right.
  e.setCurrentPage(one)
  e.startEditing(shape)
  expect(e.state.editingId).toBe(shape)
})
