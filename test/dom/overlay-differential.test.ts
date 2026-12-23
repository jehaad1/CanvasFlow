// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { LineShapeUtil } from '../../src/core'
import { Overlay } from '../../src/dom/Overlay'
import { TestEditor } from '../core/helpers'
import { Overlay as Reference } from './fixtures/overlay-3.0.1'

/** No built-in shape has a bend handle, but a plugin's may. */
class Line extends LineShapeUtil {
  override getHandles(shape: Parameters<LineShapeUtil['getHandles']>[0]) {
    return [...super.getHandles(shape), { id: 'bend', type: 'bend' as const, x: 30.337, y: 12 }]
  }
}

it('the overlay writes the same markup as 3.0.1 for every selection, handle, readout, guide and gesture', () => {
  const t = new TestEditor()
  const e = t.editor
  e.registerShapeUtil(Line)
  const host = document.createElement('div')
  const a = new Reference(e, host)
  const b = new Overlay(e, host)
  const seen = new Set<string>()
  const check = (what: string) => {
    a.render()
    b.render()
    expect(b.svg.innerHTML, what).toBe(a.svg.innerHTML)
    for (const [c] of a.svg.innerHTML.matchAll(/cf-[a-z-]+/g)) seen.add(c)
  }
  const box = e.createShape({ type: 'geo', x: 60.123, y: 60, props: { w: 200, h: 120 } } as never)
  const tilted = e.createShape({ type: 'geo', x: 400, y: 200, rotation: 0.7, props: { w: 90, h: 60 } } as never)
  const small = e.createShape({ type: 'geo', x: 500, y: 400, props: { w: 11, h: 9 } } as never)
  const locked = e.createShape({ type: 'geo', x: 20, y: 400, locked: true, props: { w: 60, h: 60 } } as never)
  const line = e.createShape({ type: 'line', x: 300, y: 60, props: { points: [{ x: 0, y: 0 }, { x: 80, y: 40 }, { x: 160, y: 0 }] } } as never)
  const arrow = e.createShape({ type: 'arrow', x: 100, y: 300, props: { start: { x: 0, y: 0 }, end: { x: 120, y: 60 } } } as never)
  e.bindArrow(arrow, 'start', box, { x: 0.5, y: 0.5 }, true)
  const frame = e.createShape({ type: 'frame', x: 600, y: 60, props: { w: 200, h: 150 } } as never)

  for (const isCoarsePointer of [false, true]) {
    e.updateState({ isCoarsePointer })
    for (const camera of [{ x: 0, y: 0, z: 1 }, { x: 33.333, y: -12.7, z: 0.37 }, { x: -40, y: 10, z: 2.6 }]) {
      e.setCamera(camera)
      for (const ids of [[], [box], [tilted], [small], [locked], [line], [arrow], [frame], [box, tilted, line], [locked, box]]) {
        e.select(...(ids as [string]))
        for (const toolPath of ['select.idle', 'select.resizing', 'select.rotating', 'select.translating']) {
          e.updateState({ toolPath, hoveredId: tilted })
          check(`${ids.length} selected, ${toolPath}, ${camera.z}, ${isCoarsePointer}`)
        }
      }
      e.updateState({ toolPath: 'select.idle' })
      e.updateState({
        brush: { x: 1.234, y: 5, w: 80, h: 40.777 },
        lasso: [{ x: 0, y: 0 }, { x: 10.567, y: 3 }, { x: 4, y: 90 }],
        snapLines: [{ type: 'points', points: [{ x: 0, y: 1 }, { x: 5, y: 1 }, { x: 50.505, y: 1 }] }, { type: 'gap', points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, { type: 'gap', points: [{ x: 1, y: 2 }] }],
        laser: [0, 1, 2, 3].map((i) => ({ x: i * 9.119, y: i, t: e.scheduler.now() - (3 - i) * 400 })),
        dropTargetId: frame,
        bindingTargetId: box,
      })
      check('brush, lasso, guides, laser, targets')
      e.updateState({ brush: null, lasso: null, snapLines: [], laser: [], dropTargetId: null, bindingTargetId: null })
    }
  }
  // The scene reached every kind of mark, so an equal string means something.
  for (const c of ['cf-sel-box', 'cf-locked', 'cf-rotate', 'cf-readout', 'cf-virtual', 'cf-vertex', 'cf-bend', 'cf-bound', 'cf-brush', 'cf-lasso', 'cf-snap-x', 'cf-gap', 'cf-laser-dot', 'cf-ind-drop', 'cf-ind-bind', 'cf-ind-hover']) expect(seen, c).toContain(c)
})
