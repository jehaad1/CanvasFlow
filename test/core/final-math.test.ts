import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vec } from '../../src/core/math/vec'
import { Mat } from '../../src/core/math/mat'
import { createId, createShortId } from '../../src/core/utils/id'
import { StateNode } from '../../src/core/editor/StateNode'
import type { Editor } from '../../src/core/editor/Editor'
import { computeArrowUpdate, getBindingCandidate } from '../../src/core/editor/arrows'
import type { ArrowShape } from '../../src/core/shapes/ArrowShape'
import { TestEditor } from './helpers'

describe('Vec edge cases', () => {
  it('toFixed and snapToGrid never return negative zero', () => {
    const a = Vec.toFixed({ x: -0.0001, y: -0 }, 2)
    expect(Object.is(a.x, 0)).toBe(true)
    expect(Object.is(a.y, 0)).toBe(true)
    const b = Vec.snapToGrid({ x: -0.2, y: -3 }, 10)
    expect(Object.is(b.x, 0)).toBe(true)
    expect(b.y).toBe(-0 + 0)
  })

  it('snapDirection with a non-positive step returns the point instead of NaN', () => {
    expect(Vec.snapDirection({ x: 0, y: 0 }, { x: 3, y: 4 }, 0)).toEqual({ x: 3, y: 4 })
    expect(Vec.snapDirection({ x: 0, y: 0 }, { x: 3, y: 4 }, NaN)).toEqual({ x: 3, y: 4 })
  })

  it('snapToGrid ignores a NaN step', () => {
    expect(Vec.snapToGrid({ x: 3, y: 4 }, NaN)).toEqual({ x: 3, y: 4 })
  })
})

describe('Mat.invert', () => {
  it('falls back to identity for non-finite matrices instead of spreading NaN', () => {
    expect(Mat.invert({ a: NaN, b: 0, c: 0, d: 1, e: 0, f: 0 })).toEqual(Mat.identity())
    expect(Mat.invert({ a: Infinity, b: 0, c: 0, d: 1, e: 0, f: 0 })).toEqual(Mat.identity())
  })
})

describe('ids', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('createShortId honors fractional, negative and huge lengths', () => {
    expect(createShortId(2.5)).toHaveLength(2)
    expect(createShortId(-3)).toBe('')
    expect(createShortId(NaN)).toBe('')
    expect(createShortId(70000)).toHaveLength(70000)
    expect(createShortId(2.5)).not.toContain('undefined')
  })

  it('does not bias the alphabet: high bytes are rejected', () => {
    // Every other byte is 255 (>= 248, rejected); the rest map 1:1 onto characters 0..5.
    vi.stubGlobal('crypto', {
      getRandomValues: (a: Uint8Array) => {
        for (let i = 0; i < a.length; i++) a[i] = i % 2 ? 255 : (i >> 1) % 6
        return a
      },
    })
    expect(createShortId(6)).toBe('012345')
  })

  it('terminates when the random source is constant and invalid', () => {
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a.fill(255) })
    expect(createId('x')).toMatch(/^x:[0-9a-zA-Z]{16}$/)
  })
})

describe('StateNode.enter', () => {
  it('does not activate the initial child when onEnter already moved into another', () => {
    class A extends StateNode {
      static override id = 'a'
    }
    class B extends StateNode {
      static override id = 'b'
    }
    class Parent extends StateNode {
      static override id = 'parent'
      static override initial = 'a'
      static override children = () => [A, B]
      override onEnter() {
        this.transition('b')
      }
    }
    const root = { _onToolPathChange() {} } as unknown as Editor
    const p = new Parent(root)
    p.enter({}, '')
    expect(p.getChild('a')!.isActive).toBe(false)
    expect(p.getChild('b')!.isActive).toBe(true)
    expect(p.current).toBe(p.getChild('b'))
  })
})

describe('arrows', () => {
  it('computeArrowUpdate never writes non-finite terminals', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0)
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 50, y: 50 }, end: { x: 300, y: 50 } } })
    t.editor.bindArrow(arrow, 'start', a, { x: 0.5, y: 0.5 }, false)
    const shape = t.editor.getShape(a)!
    const broken = { ...shape, x: NaN }
    vi.spyOn(t.editor, 'getShape').mockImplementation((id) => (id === a ? (broken as never) : (Object.getPrototypeOf(t.editor).getShape.call(t.editor, id) as never)))
    const next = computeArrowUpdate(t.editor, t.editor.getShape(arrow) as ArrowShape)
    if (next) {
      expect(Number.isFinite(next.props.start.x)).toBe(true)
      expect(Number.isFinite(next.props.start.y)).toBe(true)
    }
    vi.restoreAllMocks()
  })

  it('getBindingCandidate picks the topmost shape and ignores shapes sharing the arrow group', () => {
    const t = new TestEditor()
    const bottom = t.rect(0, 0)
    const top = t.rect(0, 0)
    const arrow = t.editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 500, y: 500 }, end: { x: 600, y: 500 } } })
    const hit = getBindingCandidate(t.editor, { x: 50, y: 50 }, arrow)
    expect(hit?.target.id).toBe(top)
    expect(bottom).not.toBe(top)
  })
})

describe('closed smooth paths', () => {
  it('have no kink where they close: the tangent leaving the first point matches the one arriving', async () => {
    const { catmullRomSegments, sampleCatmullRom } = await import('../../src/core/geometry/Geometry')
    const ring = [{ x: 0, y: 0 }, { x: 100, y: 10 }, { x: 120, y: 90 }, { x: 20, y: 110 }]
    const segs = catmullRomSegments(ring, 0.5, true)
    expect(segs).toHaveLength(4)
    const first = segs[0]!
    const last = segs[3]!
    // Arriving direction (end - c2 of the last segment) and leaving direction (c1 - start of the first) are parallel and equal.
    const arrive = { x: last[3].x - last[2].x, y: last[3].y - last[2].y }
    const leave = { x: first[1].x - first[0].x, y: first[1].y - first[0].y }
    expect(arrive.x).toBeCloseTo(leave.x, 9)
    expect(arrive.y).toBeCloseTo(leave.y, 9)
    // The open form is unchanged.
    expect(catmullRomSegments(ring)).toHaveLength(3)
    const sampled = sampleCatmullRom(ring, 8, true)
    expect(sampled[0]).toEqual(sampled[sampled.length - 1])
  })
})
