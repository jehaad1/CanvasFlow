import { describe, expect, it } from 'vitest'
import { Vec } from '../../src/core/math/vec'
import { Box } from '../../src/core/math/box'
import { Mat } from '../../src/core/math/mat'
import { angleDelta, normalizeAngle, snapAngle } from '../../src/core/math/utils'
import { pointInPolygon, segmentIntersection, segmentsIntersect, simplify, convexHull, polylineLength, pointAlongPolyline } from '../../src/core/geometry/intersect'
import { Geometry, GroupGeometry, ellipseVertices, rectVertices, sampleArcThrough, circleThroughPoints } from '../../src/core/geometry/Geometry'
import { getStrokeOutline } from '../../src/core/geometry/freehand'
import { indexBetween, indicesBetween, isValidIndexKey } from '../../src/core/utils/fractional-index'
import { layoutText, approximateMeasurer, detectDirection } from '../../src/core/text'
import { createRandom } from '../../src/core/utils/random'

describe('vec / box / mat', () => {
  it('basic vector ops', () => {
    expect(Vec.add({ x: 1, y: 2 }, { x: 3, y: 4 })).toEqual({ x: 4, y: 6 })
    expect(Vec.dist({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5)
    const r = Vec.rotWith({ x: 2, y: 0 }, { x: 1, y: 0 }, Math.PI / 2)
    expect(r.x).toBeCloseTo(1)
    expect(r.y).toBeCloseTo(1)
    expect(Vec.distToSegment({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 3 })).toBeCloseTo(3)
  })

  it('snaps direction to 45° steps', () => {
    const p = Vec.snapDirection({ x: 0, y: 0 }, { x: 10, y: 1 })
    expect(p.y).toBeCloseTo(0)
    expect(p.x).toBeCloseTo(Math.hypot(10, 1))
  })

  it('box union, containment, handles', () => {
    const u = Box.union([Box.from(0, 0, 10, 10), Box.from(20, 5, 5, 20)])!
    expect(u).toEqual({ x: 0, y: 0, w: 25, h: 25 })
    expect(Box.contains(u, Box.from(1, 1, 2, 2))).toBe(true)
    expect(Box.collides(Box.from(0, 0, 1, 1), Box.from(2, 2, 1, 1))).toBe(false)
    expect(Box.handlePoint(Box.from(0, 0, 10, 20), 'bottom_right')).toEqual({ x: 10, y: 20 })
    expect(Box.oppositeHandle('top_left')).toBe('bottom_right')
  })

  it('matrix inverse round-trips', () => {
    const m = Mat.compose(Mat.translate(10, 20), Mat.rotate(0.7), Mat.scale(2, 3))
    const p = { x: 5, y: -7 }
    const q = Mat.applyToPoint(Mat.invert(m), Mat.applyToPoint(m, p))
    expect(q.x).toBeCloseTo(p.x)
    expect(q.y).toBeCloseTo(p.y)
  })

  it('angles normalize and snap', () => {
    expect(normalizeAngle(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2)
    expect(snapAngle(0.27, Math.PI / 12)).toBeCloseTo(Math.PI / 12)
    expect(angleDelta(0.1, Math.PI * 2 - 0.1)).toBeCloseTo(-0.2)
  })
})

describe('intersections', () => {
  const square = rectVertices(10, 10)
  it('point in polygon', () => {
    expect(pointInPolygon({ x: 5, y: 5 }, square)).toBe(true)
    expect(pointInPolygon({ x: 15, y: 5 }, square)).toBe(false)
  })
  it('segments', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true)
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 5, y: 5 }, { x: 6, y: 9 })).toBe(false)
    const p = segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })!
    expect(p.x).toBeCloseTo(5)
  })
  it('simplify keeps corners', () => {
    const pts = [{ x: 0, y: 0 }, { x: 5, y: 0.01 }, { x: 10, y: 0 }, { x: 10, y: 10 }]
    expect(simplify(pts, 0.5)).toHaveLength(3)
  })
  it('convex hull', () => {
    expect(convexHull([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }, { x: 1, y: 0.2 }, { x: 1, y: -1 }])).toHaveLength(4)
  })
  it('polyline length & interpolation', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]
    expect(polylineLength(pts)).toBe(20)
    expect(pointAlongPolyline(pts, 0.75)).toEqual({ x: 10, y: 5 })
  })
})

describe('geometry hit-testing', () => {
  it('hollow outline: stroke hits, inside does not', () => {
    const g = new Geometry(rectVertices(100, 100), { isClosed: true, isFilled: false })
    expect(g.hitTestPoint({ x: 50, y: 1 }, 2)).toBe(true)
    expect(g.hitTestPoint({ x: 50, y: 50 }, 2)).toBe(false)
    expect(g.containsPoint({ x: 50, y: 50 })).toBe(true)
  })
  it('filled shape hits inside', () => {
    const g = new Geometry(ellipseVertices(100, 50), { isClosed: true, isFilled: true })
    expect(g.hitTestPoint({ x: 50, y: 25 }, 0)).toBe(true)
    expect(g.hitTestPoint({ x: 2, y: 2 }, 1)).toBe(false)
  })
  it('open polylines use stroke radius', () => {
    const g = new Geometry([{ x: 0, y: 0 }, { x: 100, y: 0 }], { isClosed: false, isFilled: false, strokeRadius: 3 })
    expect(g.hitTestPoint({ x: 50, y: 4 }, 2)).toBe(true)
    expect(g.hitTestPoint({ x: 50, y: 6 }, 2)).toBe(false)
  })
  it('group geometry combines and labels hit inside', () => {
    const body = new Geometry(rectVertices(100, 100), { isClosed: true, isFilled: false })
    const label = new Geometry(rectVertices(20, 10, 40, 45), { isClosed: true, isFilled: true, isLabel: true })
    const g = new GroupGeometry([body, label])
    expect(g.hitTestPoint({ x: 50, y: 50 }, 0)).toBe(true)
    expect(g.hitTestPoint({ x: 20, y: 20 }, 0)).toBe(false)
    expect(g.outlines).toHaveLength(1)
  })
  it('box intersection', () => {
    const g = new Geometry([{ x: 0, y: 0 }, { x: 100, y: 100 }], { isClosed: false, isFilled: false })
    expect(g.intersectsBox({ x: 40, y: 40, w: 20, h: 20 })).toBe(true)
    expect(g.intersectsBox({ x: 60, y: 0, w: 20, h: 20 })).toBe(false)
  })
  it('arc through three points', () => {
    const c = circleThroughPoints({ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 })!
    expect(c.r).toBeCloseTo(1)
    const arc = sampleArcThrough({ x: -10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 })
    expect(arc.some((p) => Math.abs(p.y - 10) < 0.5)).toBe(true)
  })
  it('freehand outline is a closed polygon around the stroke', () => {
    const pts = Array.from({ length: 20 }, (_, i) => ({ x: i * 5, y: 0, z: 0.5 }))
    const outline = getStrokeOutline(pts, { size: 8, last: true })
    expect(outline.length).toBeGreaterThan(20)
    const ys = outline.map((p) => p.y)
    expect(Math.max(...ys)).toBeGreaterThan(1)
    expect(Math.min(...ys)).toBeLessThan(-1)
    // Caps bulge outward past the ends.
    expect(Math.max(...outline.map((p) => p.x))).toBeGreaterThan(95)
    expect(Math.min(...outline.map((p) => p.x))).toBeLessThan(0)
  })
})

describe('fractional indexing', () => {
  it('sorts and stays short when appending', () => {
    let last: string | null = null
    const keys: string[] = []
    for (let i = 0; i < 1000; i++) keys.push((last = indexBetween(last, null)))
    expect([...keys].sort()).toEqual(keys)
    expect(keys[keys.length - 1]!.length).toBeLessThan(6)
  })
  it('inserts between any two keys', () => {
    const a = indexBetween(null, null)
    const b = indexBetween(a, null)
    let lo = a
    for (let i = 0; i < 50; i++) {
      const m = indexBetween(lo, b)
      expect(m > lo && m < b).toBe(true)
      lo = m
    }
    const n = indicesBetween(a, b, 10)
    expect([...n].sort()).toEqual(n)
    expect(n.every(isValidIndexKey)).toBe(true)
  })
  it('prepends', () => {
    const a = indexBetween(null, null)
    const b = indexBetween(null, a)
    expect(b < a).toBe(true)
  })
})

describe('text layout', () => {
  it('wraps words and breaks long words', () => {
    const style = { font: 'sans', fontSize: 10, lineHeight: 1.2 }
    const l = layoutText('hello world foo', style, approximateMeasurer, 40)
    expect(l.lines.length).toBeGreaterThan(1)
    const long = layoutText('a'.repeat(40), style, approximateMeasurer, 50)
    expect(long.lines.length).toBeGreaterThan(1)
    expect(layoutText('a\nb', style, approximateMeasurer).lines).toEqual(['a', 'b'])
  })
  it('detects RTL text', () => {
    expect(detectDirection('مرحبا hello')).toBe('rtl')
    expect(detectDirection('hello مرحبا')).toBe('ltr')
  })
})

describe('random', () => {
  it('is deterministic per seed', () => {
    const a = createRandom(42)
    const b = createRandom(42)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
  })
})
