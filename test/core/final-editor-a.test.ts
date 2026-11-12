import { describe, expect, it } from 'vitest'
import { StateNode } from '../../src/core/editor/StateNode'
import { GeoShapeUtil } from '../../src/core/shapes/GeoShape'
import { TestEditor } from './helpers'

describe('tree and spatial caches inside a transaction', () => {
  it('getCurrentPageShapes sees shapes created earlier in the same batch', () => {
    const e = new TestEditor().editor
    e.createShape({ type: 'geo', x: 0, y: 0 })
    e.getCurrentPageShapes()
    let seen = 0
    e.batch(() => {
      e.createShape({ type: 'geo', x: 10, y: 10 })
      seen = e.getCurrentPageShapes().length
    })
    expect(seen).toBe(2)
  })

  it('getSortedChildren sees a move made earlier in the same batch', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', x: 0, y: 0 })
    e.getSortedChildren(e.currentPageId)
    let x = -1
    e.batch(() => {
      e.updateShape({ id, x: 500 })
      x = e.getSortedChildren(e.currentPageId)[0]!.x
    })
    expect(x).toBe(500)
  })

  it('hit-testing on a large page sees a move made earlier in the same batch', () => {
    const t = new TestEditor()
    const e = t.editor
    const ids: string[] = []
    e.batch(() => {
      for (let i = 0; i < 300; i++) ids.push(e.createShape({ type: 'geo', x: (i % 30) * 300, y: Math.floor(i / 30) * 300, props: { w: 50, h: 50, fill: 'solid' } }))
    })
    expect(e.getShapeAtPoint({ x: 10, y: 10 })?.id).toBe(ids[0])
    let after: string | undefined
    e.batch(() => {
      e.updateShape({ id: ids[0]!, x: 5000, y: 5000 })
      after = e.getShapeAtPoint({ x: 10, y: 10 })?.id
    })
    expect(after).toBeUndefined()
  })
})

describe('camera', () => {
  it('a camera animation does not carry over to another page', () => {
    const t = new TestEditor()
    const e = t.editor
    const p1 = e.currentPageId
    e.setCamera({ x: 100, y: 0 }, { animate: true })
    const p2 = e.createPage('two', { switchTo: false })
    e.setCurrentPage(p2)
    t.scheduler.flushFrames(40)
    expect(e.camera.x).toBe(0)
    e.setCurrentPage(p1)
    expect(e.camera.x).toBe(0)
  })

  it('an animation with zero duration lands on the target instead of NaN', () => {
    const t = new TestEditor()
    const e = t.editor
    e.setCamera({ x: 100, y: 50, z: 2 }, { animate: true, duration: 0 })
    t.scheduler.flushFrames(3)
    expect(e.camera).toEqual({ x: 100, y: 50, z: 2 })
  })

  it('ignores a non-finite viewport', () => {
    const e = new TestEditor().editor
    e.setViewport(Number.NaN, 300)
    e.setViewport(500, Number.POSITIVE_INFINITY)
    expect(e.state.viewport).toEqual({ w: 1000, h: 800 })
  })

  it('returns the same camera object while nothing changed', () => {
    const e = new TestEditor().editor
    expect(e.camera).toBe(e.camera)
  })
})

describe('pages', () => {
  it('movePage with a fractional or non-finite position still lands between pages', () => {
    const e = new TestEditor().editor
    const a = e.getPages()[0]!.id
    const b = e.createPage('b', { switchTo: false })
    const c = e.createPage('c', { switchTo: false })
    e.movePage(c, 1.5)
    expect(e.getPages().map((p) => p.id)).toEqual([a, c, b])
    e.movePage(c, Number.NaN)
    expect(e.getPages().map((p) => p.id)).toEqual([a, c, b])
    e.movePage(c, 0)
    expect(e.getPages().map((p) => p.id)).toEqual([c, a, b])
  })
})

describe('plugins added after load', () => {
  it('use() refreshes shapes of a type that was unknown until now', () => {
    class Late extends GeoShapeUtil {
      static override type = 'late'
    }
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', props: { w: 50, h: 50 } })
    e.store.put([{ ...(e.getShape(id) as object), type: 'late' } as never])
    const before = e.getShapeGeometry(e.getShape(id)!)
    e.use({ name: 'late', shapes: [Late as never] })
    const after = e.getShapeGeometry(e.getShape(id)!)
    expect(after).not.toBe(before)
  })

  it('use() swaps a tool that is already registered under the same id', () => {
    const e = new TestEditor().editor
    const old = e.root.children!.select!
    class Sel extends (old.constructor as never as new (e: unknown, p: unknown) => any) {}
    ;(Sel as any).id = 'select'
    e.use({ name: 'sel', tools: [Sel as never] })
    expect(e.root.current).toBe(e.root.children!.select)
    expect(e.root.current).not.toBe(old)
  })

  it('registerTool of the active tool refreshes the tool path', () => {
    class Idle extends StateNode {
      static override id = 'idle'
    }
    class Busy extends StateNode {
      static override id = 'busy'
    }
    class A extends StateNode {
      static override id = 'probe'
      static override initial = 'busy'
      static override children = () => [Idle, Busy]
    }
    class B extends StateNode {
      static override id = 'probe'
      static override initial = 'idle'
      static override children = () => [Idle, Busy]
    }
    const e = new TestEditor().editor
    e.registerTool(A)
    e.setTool('probe')
    expect(e.state.toolPath).toBe('probe.busy')
    e.registerTool(B)
    expect(e.state.toolPath).toBe('probe.idle')
  })
})

describe('dispose', () => {
  it('runs every cleanup even when one throws', () => {
    const e = new TestEditor().editor
    let ran = false
    e.use({
      name: 'bad',
      setup: () => () => {
        throw new Error('boom')
      },
    })
    e.use({ name: 'good', setup: () => () => void (ran = true) })
    const err = console.error
    console.error = () => {}
    try {
      e.dispose()
    } finally {
      console.error = err
    }
    expect(ran).toBe(true)
  })
})

describe('createShapes with a missing parent', () => {
  it('falls back to the page instead of creating an orphan', () => {
    const e = new TestEditor().editor
    const id = e.createShape({ type: 'geo', parentId: 'shape:nope' })
    const s = e.getShape(id)!
    expect(s.parentId).toBe(e.currentPageId)
    expect(e.getCurrentPageShapes().map((x) => x.id)).toContain(id)
  })
})

describe('the current page disappears (collaborator deleted it)', () => {
  it('shows the first page with the selection it had before, not an empty one', () => {
    const e = new TestEditor().editor
    const p1 = e.currentPageId
    const a = e.createShape({ type: 'geo' })
    e.select(a)
    const p2 = e.createPage('two')
    e.createShape({ type: 'geo' }, { select: true })
    e.store.remove([p2])
    expect(e.currentPageId).toBe(p1)
    expect(e.getSelectedIds()).toEqual([a])
    expect(e.state.isEmpty).toBe(false)
  })
})
