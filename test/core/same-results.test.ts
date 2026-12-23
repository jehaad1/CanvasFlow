import { describe, expect, it, vi } from 'vitest'
import { Box, Mat, createEditor } from '../../src/core/index'
import type { Editor, VecLike } from '../../src/core/index'
import * as path from '../../src/core/geometry/path'
import { getStrokeOutline, getStrokePoints } from '../../src/core/geometry/freehand'
import { createShortId } from '../../src/core/utils/id'
import { distanceToPolyline, pointInPolygon } from '../../src/core/geometry/intersect'
import { roundedCorner } from '../../src/core/geometry/corners'
import { arrowheadHull, arrowheadNode } from '../../src/core/shapes/shared'
import { ARROWHEADS } from '../../src/core/styles'
import { createSvgPaintContext, nodeToSvg } from '../../src/core/render/svg'
import type { RenderNode } from '../../src/core/render/nodes'
import { Vec } from '../../src/core/math/vec'
import * as oldPath from './reference/path'
import * as oldFreehand from './reference/freehand'
import * as oldIntersect from './reference/intersect'
import { SnapManager as OldSnapManager } from './reference/snapping'

// The fast versions of the hot paths against the code they replaced, on seeded random input. `toEqual` treats 0 and -0 as equal, so
// numbers are compared by their exact text.
const exact = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (typeof x === 'number' && (Object.is(x, -0) || !Number.isFinite(x)) ? `num ${Object.is(x, -0) ? '-0' : x}` : x === undefined ? 'undefined' : x))
const same = (a: unknown, b: unknown, what: string) => {
  if (exact(a) !== exact(b)) expect(`${what}: ${exact(a)}`).toBe(`${what}: ${exact(b)}`)
}

function random(seed: number) {
  let s = seed >>> 0
  const f = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    f,
    int: (n: number) => Math.floor(f() * n),
    pick: <T>(l: readonly T[]): T => l[Math.floor(f() * l.length)]!,
  }
}
type R = ReturnType<typeof random>

/** Coordinates of every size, on and off the pixel grid, with repeats and exact halves of a hundredth. */
function points(r: R, n: number): VecLike[] {
  const base = r.pick([0, 0, 0, -5000.123, 1e6 + 0.37, 1e9, 1e14])
  const spread = r.pick([0, 0.01, 5, 300, 300, 5000])
  const kind = r.int(4)
  const v = () => {
    const x = base + (r.f() - 0.5) * spread
    return kind === 0 ? Math.round(x) : kind === 1 ? Math.round(x * 200) / 200 : x
  }
  const out: VecLike[] = []
  for (let i = 0; i < n; i++) out.push(i && r.f() < 0.1 ? { ...out[i - 1]! } : { x: v(), y: v() })
  return out
}

describe('path data', () => {
  it('is the same text for every number', () => {
    const r = random(1)
    const odd = [0, -0, 0.004, 0.005, -0.004, -0.005, 0.995, 1.005, -1.005, 0.1, 0.01, 0.99, 9999999.995, 1e7, 1e7 + 0.01, -1e7 - 0.01, 12345678.9, 1e15, 1e21, 1e-9, 4.35, NaN, Infinity, -Infinity]
    for (const x of odd) for (const y of odd) same(path.polylineToPath([{ x, y }], false), oldPath.polylineToPath([{ x, y }], false), `${x}, ${y}`)
    for (let i = 0; i < 20_000; i++) {
      const p = { x: (r.f() - 0.5) * 10 ** r.int(12), y: r.int(100_000) / r.pick([100, 200, 1000]) }
      same(path.polylineToPath([p], true), oldPath.polylineToPath([p], true), 'number')
    }
  })

  it('is the same for every builder', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = random(seed)
      const pts = points(r, r.pick([0, 1, 2, 3, 4, 5, 12, 40]))
      const radius = r.pick([0, -1, 3, 20, 1e6])
      const o = { seed: 1 + r.int(1e6), roughness: r.pick([0, 1, 1.8]), strokeWidth: r.pick([1.5, 2, 3.5, 5]), doubleStroke: r.pick([true, false, undefined]) }
      const w = r.f() * 400
      const h = r.f() * 90
      for (const closed of [true, false]) {
        same(path.polylineToPath(pts, closed), oldPath.polylineToPath(pts, closed), `polyline ${seed}`)
        same(path.roundedPolygonPath(pts, radius, closed), oldPath.roundedPolygonPath(pts, radius, closed), `rounded ${seed}`)
        same(path.smoothPath(pts, closed), oldPath.smoothPath(pts, closed), `smooth ${seed}`)
        same(path.smoothOutlinePath(pts, closed), oldPath.smoothOutlinePath(pts, closed), `outline ${seed}`)
        same(path.sketchPolyline(pts, closed, o), oldPath.sketchPolyline(pts, closed, o), `sketch ${seed}`)
      }
      same(path.sketchEllipse(w, h, o), oldPath.sketchEllipse(w, h, o), `sketch ellipse ${seed}`)
      same(path.ellipsePath(w, h, radius, -radius), oldPath.ellipsePath(w, h, radius, -radius), `ellipse ${seed}`)
    }
  })

  it('cuts corners at the same points', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const r = random(seed)
      const [a, b, c] = points(r, 3) as [VecLike, VecLike, VecLike]
      const radius = r.pick([1, 12, 500])
      const cut = Math.min(radius, Vec.dist(a, b) / 2, Vec.dist(b, c) / 2)
      same(roundedCorner(a, b, c, radius), [Vec.nudge(b, a, cut), Vec.nudge(b, c, cut)], `corner ${seed}`)
    }
  })
})

describe('freehand strokes', () => {
  it('have the same points and outline', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const r = random(seed)
      const pts = points(r, r.pick([0, 1, 2, 3, 30, 200])).map((p) => ({ ...p, z: r.f() < 0.8 ? r.f() : 0.5 })) as VecLike[]
      // There and back again: the direction of travel cancels out.
      if (r.f() < 0.4) pts.push(...pts.slice().reverse())
      const o = { size: r.pick([2, 8, 24]), thinning: r.pick([0, 0.5, 0.9]), smoothing: 0.5, streamline: r.pick([0, 0.5]), simulatePressure: r.f() < 0.5, last: r.f() < 0.5 } as never
      same(getStrokePoints(pts, o), oldFreehand.getStrokePoints(pts, o), `points ${seed}`)
      same(getStrokeOutline(pts, o), oldFreehand.getStrokeOutline(pts, o), `outline ${seed}`)
    }
  })
})

describe('distance and containment', () => {
  it('are the same number and the same answer', () => {
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed)
      const pts = points(r, r.pick([0, 1, 2, 3, 4, 8, 60]))
      // Near the line, on a vertex, and with sides that are all but equally far.
      const probes = points(r, 6).concat(pts.slice(0, 3), pts.slice(0, 4).map((p) => ({ x: p.x + r.f(), y: p.y - r.f() })), [{ x: NaN, y: 0 }, { x: Infinity, y: 0 }])
      for (const p of probes) {
        for (const closed of [true, false]) same(distanceToPolyline(p, pts, closed), oldIntersect.distanceToPolyline(p, pts, closed), `distance ${seed}`)
        same(pointInPolygon(p, pts), oldIntersect.pointInPolygon(p, pts), `inside ${seed}`)
      }
    }
    // A regular polygon asked from its center: every side is equally far, up to the last bit.
    for (let n = 3; n < 200; n++) {
      const pts = Array.from({ length: n }, (_, i) => ({ x: 1e3 + Math.cos((i / n) * Math.PI * 2) * 77.7, y: Math.sin((i / n) * Math.PI * 2) * 77.7 }))
      same(distanceToPolyline({ x: 1e3, y: 0 }, pts, true), oldIntersect.distanceToPolyline({ x: 1e3, y: 0 }, pts, true), `ring ${n}`)
    }
    // Squares of these are zero or infinite.
    for (const s of [1e-170, 1e-160, 1e160, 1e200]) {
      const pts = [{ x: 0, y: 0 }, { x: s, y: 0 }, { x: s, y: s }, { x: 3 * s, y: 2 * s }]
      for (const p of [{ x: s * 2, y: s * 5 }, { x: -s, y: s }, { x: s / 3, y: s / 7 }]) same(distanceToPolyline(p, pts, true), oldIntersect.distanceToPolyline(p, pts, true), `scale ${s}`)
    }
  })
})

describe('arrowheads', () => {
  it('cover the ground their path data covers', () => {
    // As it was: the points read back out of the drawn head.
    const drawn = (n: RenderNode | null): VecLike[] => {
      if (!n) return []
      if (n.type === 'g') return n.children.flatMap((c) => drawn(c as RenderNode))
      if (n.type === 'ellipse') return Array.from({ length: 8 }, (_, i) => ({ x: n.cx + Math.cos((i / 8) * Math.PI * 2) * n.rx, y: n.cy + Math.sin((i / 8) * Math.PI * 2) * n.ry }))
      if (n.type !== 'path') return []
      const nums = (n.d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
      return nums.flatMap((x, i) => (i % 2 ? [] : [{ x, y: nums[i + 1]! }]))
    }
    const r = random(3)
    for (const type of ARROWHEADS) {
      for (let i = 0; i < 60; i++) {
        const tip = points(r, 1)[0]!
        const angle = r.pick([0, Math.PI / 2, -Math.PI, r.f() * 7])
        const sw = r.pick([1.5, 2, 3.5, 5])
        const hull = arrowheadHull(type, tip, angle, sw)
        const all = drawn(arrowheadNode(type, tip, angle, sw, 'black', 'white'))
        for (const h of hull) expect(all.some((p) => p.x === h.x && p.y === h.y)).toBe(true)
        expect(Box.fromPoints(hull)).toEqual(Box.fromPoints(all))
      }
    }
  })
})

describe('escaping', () => {
  it('is the same as five passes over the text', () => {
    // eslint-disable-next-line no-control-regex
    const old = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const r = random(5)
    const parts = ['a', ' ', '&', '<', '>', '"', "'", '&amp;', '\n', '\t', '\r', '\u0000', '\u0008', '\u000b', '\u001f', '\ufffe', '\uffff', '\u007f', 'é', '\u{1f600}', '\ud800', ']]>', 'شكل']
    const ctx = createSvgPaintContext((c) => c, (f) => f, 'p')
    for (let i = 0; i < 2000; i++) {
      const s = Array.from({ length: r.int(6) }, () => r.pick(parts)).join('')
      expect(nodeToSvg({ type: 'path', d: s, fill: 'none' } as RenderNode, ctx)).toContain(` d="${old(s)}"`)
    }
  })
})

function scene(seed: number, editor: Editor, r = random(seed)) {
  const base = r.pick([0, 0, -5000.123, 1e6 + 0.37])
  const whole = r.f() < 0.4
  const num = (v: number) => (whole ? Math.round(v) : v)
  const ids = editor.createShapes(
    Array.from({ length: r.pick([3, 40, 150]) }, (_, i) => ({
      type: r.pick(['geo', 'geo', 'text', 'arrow', 'line', 'frame', 'note']),
      x: base + num(r.f() * 900),
      y: base + num(r.f() * 900),
      rotation: r.f() < 0.6 ? 0 : r.pick([Math.PI / 2, r.f() * 7]),
      props: i % 3 ? {} : { w: num(20 + r.f() * 200), h: num(20 + r.f() * 100) },
    })),
  )
  return { r, base, ids, num }
}

describe('places on the page', () => {
  it('bounds and local points are what the matrices give', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const editor = createEditor()
      const { r, base } = scene(seed, editor)
      for (const s of editor.getCurrentPageShapes()) {
        const M = editor.getShapePageTransform(s)
        const geo = editor.getShapeGeometry(s)
        const box = (b: { x: number; y: number; w: number; h: number }) => Box.fromPoints(Mat.applyToPoints(M, Box.corners(b)))
        same(editor.getShapePageBounds(s), box(geo.bodyBounds), `body ${seed}`)
        same(editor.getShapeVisualPageBounds(s), box(Box.expand(geo.bounds, geo.strokeRadius)), `visual ${seed}`)
        for (const p of [{ x: s.x, y: s.y }, { x: 0, y: 0 }, { x: -0, y: -0 }, { x: base + r.f() * 900, y: base + r.f() * 900 }]) same(editor.pageToLocal(s, p), Mat.applyToPoint(Mat.invert(M), p), `local ${seed}`)
      }
    }
  })
})

describe('snapping', () => {
  it('gives the same offset and the same guides in the same order', () => {
    let lines = 0
    for (let seed = 1; seed <= 80; seed++) {
      const editor = createEditor()
      editor.setViewport(1280, 800)
      const { r, base, ids, num } = scene(seed, editor)
      editor.setCamera({ x: -base, y: -base, z: r.pick([0.3, 1, 1, 2.5]) })
      const old = new OldSnapManager(editor)
      for (let i = 0; i < 40; i++) {
        const moving = { x: base + num(r.f() * 900), y: base + num(r.f() * 900), w: num(r.f() * 120), h: num(r.f() * 90) }
        const opts = { objects: r.f() < 0.9, grid: r.f() < 0.3 }
        const a = editor.snaps.snapBox(moving, [ids[i % ids.length]!], opts)
        same(a, old.snapBox(moving, [ids[i % ids.length]!], opts), `box ${seed}/${i}`)
        lines += a.lines.length
        same(editor.snaps.snapPoint(moving, [ids[0]!], opts), old.snapPoint(moving, [ids[0]!], opts), `point ${seed}/${i}`)
      }
    }
    // The scenes do snap: the comparison is not between empty results.
    expect(lines).toBeGreaterThan(500)
  })
})

describe('ids', () => {
  const counting = (step: number) => {
    let calls = 0
    return { calls: () => calls, crypto: { getRandomValues: (a: Uint8Array) => (calls++, a.map((_, i) => (a[i] = (i * step) % 200))) } }
  }

  it('use each random byte once and follow a source that is replaced', () => {
    expect(new Set(Array.from({ length: 5000 }, () => createShortId(10))).size).toBe(5000)
    try {
      const one = counting(1)
      vi.stubGlobal('crypto', one.crypto)
      // From the new source at once, not from bytes the old one left behind.
      expect([createShortId(4), createShortId(4), one.calls()]).toEqual(['0123', '4567', 1])
      const two = counting(2)
      vi.stubGlobal('crypto', two.crypto)
      expect([createShortId(4), two.calls()]).toEqual(['0246', 1])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('come from Math.random when there is no crypto, whatever was drawn before', () => {
    createShortId(4)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      for (const none of [undefined, {}]) {
        vi.stubGlobal('crypto', none)
        expect(createShortId(6)).toBe('000000')
      }
      expect(random).toHaveBeenCalledTimes(12)
      vi.unstubAllGlobals()
      expect(createShortId(12)).not.toBe('000000000000')
      expect(random).toHaveBeenCalledTimes(12)
    } finally {
      vi.unstubAllGlobals()
      random.mockRestore()
    }
  })

  it('favor no character', () => {
    const counts = new Map<string, number>()
    for (const c of createShortId(62_000)) counts.set(c, (counts.get(c) ?? 0) + 1)
    expect(counts.size).toBe(62)
    // 1,000 of each expected, with a standard deviation of 32.
    for (const n of counts.values()) expect(Math.abs(n - 1000)).toBeLessThan(250)
  })
})
