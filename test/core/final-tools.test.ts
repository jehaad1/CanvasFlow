import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'

const noSnap = { initialState: { objectSnap: false } }

describe('gestures survive remote edits to the shapes they are dragging', () => {
  it('translate does not bring back a shape a peer deleted', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(50, 50).pointerMove(80, 80)
    t.editor.store.remove([a])
    t.pointerMove(120, 120)
    t.pointerUp(120, 120)
    expect(t.editor.getShape(a)).toBeUndefined()
    expect(t.editor.getShape(b)!.x).toBe(370)
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('translate keeps props a peer changed mid-drag', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(50, 50).pointerMove(80, 80)
    const s = t.editor.getShape(a)!
    t.editor.store.put([{ ...s, props: { ...s.props, color: 'red' } } as never])
    t.pointerMove(120, 120)
    t.pointerUp(120, 120)
    expect((t.editor.getShape(a)!.props as { color: string }).color).toBe('red')
    expect(t.editor.getShape(a)!.x).toBe(70)
  })

  it('translate stops moving a shape a peer locked mid-drag', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    t.editor.select(a)
    t.pointerDown(50, 50).pointerMove(80, 80)
    const s = t.editor.getShape(a)!
    t.editor.store.put([{ ...s, locked: true } as never])
    t.pointerMove(120, 120)
    t.pointerUp(120, 120)
    expect(t.editor.getShape(a)!.x).toBe(30)
  })

  it('alt-toggling clone mode does not bring back a deleted original', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(50, 50).pointerMove(80, 80)
    t.editor.store.remove([a])
    t.pointerMove(120, 120, { alt: true })
    t.pointerMove(130, 130)
    t.pointerUp(130, 130)
    expect(t.editor.getShape(a)).toBeUndefined()
  })

  it('resize does not bring back a shape a peer deleted', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(400, 100).pointerMove(430, 130)
    t.editor.store.remove([a])
    t.pointerMove(460, 160)
    t.pointerUp(460, 160)
    expect(t.editor.getShape(a)).toBeUndefined()
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('rotate does not bring back a shape a peer deleted', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    const b = t.rect(300, 0)
    t.editor.select(a, b)
    t.pointerDown(200, -26).pointerMove(260, -26)
    expect(t.editor.state.toolPath).toBe('select.rotating')
    t.editor.store.remove([a])
    t.pointerMove(300, 0)
    t.pointerUp(300, 0)
    expect(t.editor.getShape(a)).toBeUndefined()
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('a handle drag stops when a peer locks the shape', () => {
    const t = new TestEditor(noSnap)
    const id = t.editor.createShape({ type: 'line', x: 100, y: 100, props: { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] } })
    t.editor.select(id)
    t.pointerDown(200, 100).pointerMove(220, 120)
    expect(t.editor.state.toolPath).toBe('select.dragging_handle')
    const s = t.editor.getShape(id)!
    t.editor.store.put([{ ...s, locked: true } as never])
    t.pointerMove(300, 200)
    t.pointerUp(300, 200)
    const pts = (t.editor.getShape(id)!.props as { points: { x: number; y: number }[] }).points
    expect(pts[1]).toEqual({ x: 120, y: 20 })
  })
})

describe('resize handle', () => {
  it('a plain click on a handle with grid snap leaves the shape alone', () => {
    const t = new TestEditor({ initialState: { objectSnap: false, gridSnap: true } })
    const a = t.rect(3, 3, 103, 103)
    t.editor.select(a)
    const steps = t.editor.history.undos.length
    t.pointerDown(106, 106).pointerUp(106, 106)
    expect((t.editor.getShape(a)!.props as { w: number }).w).toBe(103)
    expect(t.editor.history.undos.length).toBe(steps)
  })
})

describe('creation that ends with nothing visible leaves no shape', () => {
  it('a rectangle dragged back to its origin', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('rectangle')
    t.pointerDown(100, 100).pointerMove(200, 200).pointerMove(100, 100).pointerUp(100, 100)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('an arrow dragged back to its origin', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('arrow')
    t.pointerDown(100, 100).pointerMove(200, 200).pointerMove(100, 100).pointerUp(100, 100)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.history.isOpen).toBe(false)
  })

  it('a line dragged back to its origin', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('line')
    t.pointerDown(100, 100).pointerMove(200, 200).pointerMove(101, 100).pointerUp(101, 100)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
  })

  it('tool lock stays on the tool after such a drag', () => {
    const t = new TestEditor(noSnap)
    t.editor.toggleToolLock()
    t.editor.setTool('rectangle')
    t.pointerDown(100, 100).pointerMove(200, 200).pointerMove(100, 100).pointerUp(100, 100)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(0)
    expect(t.editor.state.toolId).toBe('rectangle')
  })

  it('a real drag still creates the shape', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('rectangle')
    t.drag([100, 100], [200, 160])
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })
})

describe('modifier presses during a drag do not replay motion', () => {
  it('pressing shift while panning with the hand tool does not jump the camera', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('hand')
    t.pointerDown(100, 100).pointerMove(130, 140)
    const cam = { ...t.editor.camera }
    t.keyDown('Shift', { shift: true })
    t.keyUp('Shift')
    expect(t.editor.camera).toEqual(cam)
  })

  it('pressing alt while drawing does not retrace the coalesced samples', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('draw')
    t.pointerDown(10, 10)
    t.scheduler.advance(1)
    t.editor.dispatch({
      type: 'pointer', name: 'pointer_move', point: { x: 60, y: 10 }, pointerId: 1, button: 0, pointerType: 'pen',
      shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      coalesced: [{ x: 20, y: 10 }, { x: 40, y: 10 }, { x: 60, y: 10 }],
    })
    const id = t.editor.getCurrentPageShapes()[0]!.id
    const before = (t.editor.getShape(id)!.props as { points: { x: number }[] }).points.length
    t.keyDown('Alt', { alt: true })
    t.keyUp('Alt')
    const xs = (t.editor.getShape(id)!.props as { points: { x: number }[] }).points.map((p) => p.x)
    expect(xs.length).toBe(before)
    expect([...xs].sort((p, q) => p - q)).toEqual(xs)
  })
})

describe('freehand, eraser and hand edge cases', () => {
  it('shift-click does not continue a stroke that is locked', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('draw')
    t.drag([10, 10], [100, 100])
    const first = t.editor.getCurrentPageShapes()[0]!
    t.editor.updateShape({ id: first.id, locked: true })
    const before = JSON.stringify(t.editor.getShape(first.id))
    t.editor.setTool('draw')
    t.pointerDown(300, 300, { shift: true }).pointerUp(300, 300, { shift: true })
    expect(JSON.stringify(t.editor.getShape(first.id))).toBe(before)
  })

  it('escape while erasing is handled so it does not leak to the host', () => {
    const t = new TestEditor(noSnap)
    t.rect(0, 0)
    t.editor.setTool('eraser')
    t.pointerDown(50, 50)
    expect(t.key('Escape')).toBe(true)
    expect(t.editor.getCurrentPageShapes()).toHaveLength(1)
  })

  it('eraser spares a shape a peer locked after it was marked', () => {
    const t = new TestEditor(noSnap)
    const a = t.rect(0, 0)
    t.editor.setTool('eraser')
    t.pointerDown(50, 50)
    expect(t.editor.state.erasingIds).toEqual([a])
    t.editor.updateShape({ id: a, locked: true })
    t.pointerUp(50, 50)
    expect(t.editor.getShape(a)).toBeDefined()
  })

  it('the hand tool ignores side buttons', () => {
    const t = new TestEditor(noSnap)
    t.editor.setTool('hand')
    t.pointerDown(100, 100, { button: 3 })
    expect(t.editor.state.toolPath).toBe('hand.idle')
  })
})
