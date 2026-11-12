import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import type { ShapeRecord } from '../../src/core/store/records'

const pts = (s: ShapeRecord) => (s.props as { points: unknown[] }).points

describe('gestures close their history step when the tool changes mid-gesture', () => {
  it('translating', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(50, 50).pointerMove(80, 80)
    expect(t.editor.history.isOpen).toBe(true)
    t.editor.setTool('hand')
    expect(t.editor.history.isOpen).toBe(false)
  })
  it('resizing', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(100, 100).pointerMove(130, 130)
    expect(t.editor.state.toolPath).toContain('resizing')
    t.editor.setTool('hand')
    expect(t.editor.history.isOpen).toBe(false)
  })
  it('drawing completes the stroke', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.pointerDown(10, 10).pointerMove(50, 50).pointerMove(90, 60)
    const id = t.editor.getCurrentPageShapes()[0]!.id
    t.editor.setTool('hand')
    expect(t.editor.history.isOpen).toBe(false)
    expect((t.editor.getShape(id)!.props as { isComplete: boolean }).isComplete).toBe(true)
  })
})

describe('interrupt (window blur) leaves no stuck gesture', () => {
  it('hand does not keep panning', () => {
    const t = new TestEditor()
    t.editor.setTool('hand')
    t.pointerDown(100, 100).pointerMove(120, 120)
    t.editor.interrupt()
    const cam = { ...t.editor.camera }
    t.pointerMove(300, 300)
    expect(t.editor.camera).toEqual(cam)
  })
  it('eraser does not erase on hover afterwards', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.setTool('eraser')
    t.pointerDown(50, 50).pointerMove(60, 60)
    t.editor.interrupt()
    expect(t.editor.state.erasingIds).toEqual([])
    t.pointerMove(350, 50)
    t.click(700, 700)
    expect(t.editor.getShape(a)).toBeDefined()
    expect(t.editor.getShape(b)).toBeDefined()
  })
  it('pointing a shape then blurring does not swallow the next click', () => {
    const t = new TestEditor()
    t.rect(0, 0)
    const b = t.rect(300, 0)
    t.pointerDown(50, 50)
    t.editor.interrupt()
    t.pointerUp(50, 50)
    t.click(350, 50)
    expect(t.editor.getSelectedIds()).toEqual([b])
  })
  it('lasso stops following the pointer', () => {
    const t = new TestEditor()
    t.pointerDown(-50, -50).pointerMove(-20, 100, { alt: true })
    expect(t.editor.state.toolPath).toContain('lasso')
    t.editor.interrupt()
    expect(t.editor.state.toolPath).toBe('select.idle')
  })
})

describe('Escape cancels in-progress gestures', () => {
  it('drawing', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.pointerDown(10, 10).pointerMove(50, 50).pointerMove(90, 60)
    t.key('Escape')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.history.isOpen).toBe(false)
    t.pointerUp(90, 60)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })
  it('brushing restores the previous selection', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a)
    t.pointerDown(280, -20, { shift: true }).pointerMove(450, 150, { shift: true })
    expect(t.editor.getSelectedIds()).toContain(b)
    t.key('Escape')
    expect(t.editor.getSelectedIds()).toEqual([a])
    expect(t.editor.state.brush).toBeNull()
  })
})

describe('translating', () => {
  it('Escape keeps locked members selected', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(b)
    t.editor.toggleLock()
    t.editor.select(a, b)
    t.pointerDown(50, 50).pointerMove(80, 80).pointerMove(120, 120)
    t.key('Escape')
    expect(t.editor.getSelectedIds().sort()).toEqual([a, b].sort())
    expect(t.editor.getShape(a)!.x).toBe(0)
  })
  it('alt-drag of an arrow keeps the original bound', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const target = t.rect(400, 0)
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 50, props: { start: { x: 0, y: 0 }, end: { x: 400, y: 0 } } })
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    expect(t.editor.getArrowBindings(arrow).end).toBeDefined()
    t.editor.select(arrow)
    t.pointerDown(100, 50, { alt: true }).pointerMove(120, 150, { alt: true }).pointerMove(140, 250, { alt: true })
    t.pointerUp(140, 250, { alt: true })
    expect(t.editor.getCurrentPageShapes().filter((s) => s.type === 'arrow')).toHaveLength(2)
    expect(t.editor.getArrowBindings(arrow).end).toBeDefined()
  })
})

describe('line and arrow tools', () => {
  it('a fast flick (one move) still creates the line', () => {
    const t = new TestEditor()
    t.editor.setTool('line')
    t.pointerDown(100, 100).pointerMove(220, 160).pointerUp(220, 160)
    const lines = t.editor.getCurrentPageShapes().filter((s) => s.type === 'line')
    expect(lines).toHaveLength(1)
    expect(pts(lines[0]!)).toHaveLength(2)
  })
  it('shift-click does not extend a locked line', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'line', x: 0, y: 0, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] } })
    t.editor.select(id)
    t.editor.toggleLock()
    t.editor.select(id)
    t.editor.setTool('line')
    t.pointerDown(300, 100, { shift: true })
    t.pointerMove(320, 120, { shift: true })
    t.pointerUp(320, 120, { shift: true })
    expect(pts(t.editor.getShape(id)!)).toHaveLength(2)
  })
  it('Backspace on the first point cancels the line and keeps the shape', () => {
    const t = new TestEditor()
    t.editor.setTool('line')
    t.click(100, 100)
    expect(t.editor.state.toolPath).toBe('line.placing')
    t.key('Backspace')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.history.isOpen).toBe(false)
    expect(t.editor.state.toolPath).not.toBe('line.placing')
  })
  it('Escape on a lone first point leaves nothing behind', () => {
    const t = new TestEditor()
    t.editor.setTool('line')
    t.click(100, 100)
    t.key('Escape')
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.getSelectedIds()).toEqual([])
    expect(t.editor.history.undos.length).toBe(0)
  })
})

describe('eraser', () => {
  it('does not erase locked members of a group', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.groupShapes([a, b])
    t.editor.select(b)
    t.editor.toggleLock()
    t.editor.setTool('eraser')
    t.drag([50, 50], [60, 60])
    expect(t.editor.getShape(b)).toBeDefined()
  })
})

describe('more gesture exits', () => {
  it('Escape while pointing a shape drops the press and keeps the selection', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    t.pointerDown(50, 50)
    expect(t.editor.state.toolPath).toBe('select.pointing_shape')
    t.key('Escape')
    expect(t.editor.state.toolPath).toBe('select.idle')
    t.pointerMove(90, 90).pointerMove(130, 130).pointerUp(130, 130)
    expect(t.editor.getShape(a)!.x).toBe(0)
    expect(t.editor.history.isOpen).toBe(false)
  })
  it('Escape while pressing with a creation tool stays in the tool and creates nothing', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    t.editor.setTool('rectangle')
    t.pointerDown(100, 100)
    t.key('Escape')
    t.pointerMove(200, 200).pointerUp(200, 200)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.state.toolPath).toBe('rectangle.idle')
  })
  it('dragging inside a fully locked selection brushes instead of moving', () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.editor.toggleLock()
    t.editor.select(a, b)
    // Between the two shapes, inside the selection box.
    t.pointerDown(200, 50).pointerMove(210, 60).pointerMove(220, 70)
    expect(t.editor.state.toolPath).not.toBe('select.translating')
    t.pointerUp(220, 70)
    expect(t.editor.getShape(a)!.x).toBe(0)
  })
  it('a pen stroke batches coalesced samples into one write', () => {
    const t = new TestEditor()
    t.editor.setTool('draw')
    t.pointerDown(10, 10)
    const before = t.editor.store.version
    t.editor.dispatch({
      type: 'pointer',
      name: 'pointer_move',
      point: { x: 60, y: 10, z: 0.5 },
      coalesced: [20, 30, 40, 50, 60].map((x) => ({ x, y: 10, z: 0.5 })),
      pointerId: 1,
      button: 0,
      pointerType: 'mouse',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    } as never)
    expect(t.editor.store.version - before).toBe(1)
    t.pointerUp(60, 10)
    expect(pts(t.editor.getCurrentPageShapes()[0]!)).toHaveLength(6)
  })
})

describe('alt-drag duplicate', () => {
  const setup = () => {
    const t = new TestEditor({ initialState: { objectSnap: false } })
    const target = t.rect(400, 0)
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 50, props: { start: { x: 0, y: 0 }, end: { x: 400, y: 0 } } })
    t.editor.bindArrow(arrow, 'end', target, { x: 0.5, y: 0.5 }, false)
    t.editor.select(arrow)
    return { t, arrow }
  }
  it('pressing Alt mid-drag leaves the original attached', () => {
    const { t, arrow } = setup()
    t.pointerDown(100, 50).pointerMove(120, 150).pointerMove(140, 250)
    expect(t.editor.getArrowBindings(arrow).end).toBeUndefined()
    t.keyDown('Alt', { alt: true })
    t.pointerUp(140, 250, { alt: true })
    expect(t.editor.getCurrentPageShapes().filter((s) => s.type === 'arrow')).toHaveLength(2)
    expect(t.editor.getArrowBindings(arrow).end).toBeDefined()
  })
  it('Escape restores the original selection', () => {
    const { t, arrow } = setup()
    t.pointerDown(100, 50, { alt: true }).pointerMove(120, 150, { alt: true }).pointerMove(140, 250, { alt: true })
    t.key('Escape', { alt: true })
    expect(t.editor.getSelectedIds()).toEqual([arrow])
    expect(t.editor.getCurrentPageShapes().filter((s) => s.type === 'arrow')).toHaveLength(1)
    expect(t.editor.getArrowBindings(arrow).end).toBeDefined()
  })
})

describe('hand glide', () => {
  it('stops when the tool changes', () => {
    const t = new TestEditor()
    t.editor.setTool('hand')
    t.pointerDown(100, 100)
    t.scheduler.time += 10
    t.pointerMove(200, 100)
    t.pointerUp(260, 100)
    t.editor.setTool('select')
    const x = t.editor.camera.x
    t.scheduler.flushFrames(5)
    expect(t.editor.camera.x).toBe(x)
  })
})
