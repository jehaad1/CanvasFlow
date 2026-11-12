import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { flattenPath, parsePath, transformPath } from '../../src/core/geometry/svgPath'
import { Geometry, rectVertices } from '../../src/core/geometry/Geometry'
import { geoVertices } from '../../src/core/shapes/GeoShape'
import type { GeoShape } from '../../src/core/shapes/GeoShape'
import type { DrawShape } from '../../src/core/shapes/DrawShape'
import { drawWidthFor, strokeWidthFor } from '../../src/core/styles'
import { layoutText, approximateMeasurer } from '../../src/core/text'
import type { RenderNode } from '../../src/core/render/nodes'

const mk = () => new TestEditor()

function collect(node: RenderNode | null, out: RenderNode[] = []): RenderNode[] {
  if (!node) return out
  out.push(node)
  if (node.type === 'g') for (const c of node.children) collect(c, out)
  return out
}

function bounds(pts: { x: number; y: number }[]) {
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

describe('1. draw stroke follows a corner resize', () => {
  const points = [
    { x: 0, y: 0, z: 0.5 },
    { x: 50, y: 20, z: 0.5 },
    { x: 100, y: 0, z: 0.5 },
  ]

  it('scales `scale` with the geometric mean on corner handles; geometry == render width', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'draw', x: 0, y: 0, props: { points, isComplete: true } })
    t.editor.select(id)
    // Corner drag to double the size.
    const b = t.editor.getShapePageBounds(id)!
    t.drag([b.x + b.w, b.y + b.h], [b.x + b.w * 2, b.y + b.h * 2])
    const s = t.editor.getShape(id) as DrawShape
    expect(s.props.scale).toBeCloseTo(2, 3)
    const geo = t.editor.getShapeGeometry(s)
    expect(geo.strokeRadius).toBeCloseTo((drawWidthFor(s.props.size) * 2) / 2, 3)
  })

  it('keeps the stroke when only a side handle stretches it', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'draw', x: 0, y: 0, props: { points, isComplete: true } })
    t.editor.select(id)
    const b = t.editor.getShapePageBounds(id)!
    t.drag([b.x + b.w, b.y + b.h / 2], [b.x + b.w * 2, b.y + b.h / 2])
    const s = t.editor.getShape(id) as DrawShape
    expect(s.props.scale).toBe(1)
    expect(s.props.points[2]!.x).toBeCloseTo(200, 3)
  })

  it('a flip leaves the stroke width alone (|scale| 1)', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'draw', x: 0, y: 0, props: { points, isComplete: true } })
    t.editor.flipShapes([id], 'horizontal')
    expect((t.editor.getShape(id) as DrawShape).props.scale).toBe(1)
  })

  it('highlighter follows too', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'highlight', x: 0, y: 0, props: { points, isComplete: true } })
    t.editor.select(id)
    const b = t.editor.getShapePageBounds(id)!
    t.drag([b.x + b.w, b.y + b.h], [b.x + b.w * 2, b.y + b.h * 2])
    expect((t.editor.getShape(id) as unknown as { props: { scale: number } }).props.scale).toBeCloseTo(2, 2)
  })
})

describe('2. asymmetric geo kinds flip', () => {
  const geoOf = (t: ReturnType<typeof mk>, id: string) => t.editor.getShape(id) as GeoShape

  it('flipping a right arrow horizontally points it left (geometry == the mirrored outline)', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: 'arrow-right', w: 200, h: 100, edges: 'sharp' } })
    t.editor.flipShapes([id], 'horizontal')
    const s = geoOf(t, id)
    const verts = t.editor.getShapeGeometry(s).vertices
    const left = geoVertices('arrow-left', 200, 100)
    expect(verts).toHaveLength(left.length)
    for (let i = 0; i < left.length; i++) {
      // Same polygon as arrow-left (vertex order may differ).
      expect(verts.some((v) => Math.abs(v.x - left[i]!.x) < 1e-6 && Math.abs(v.y - left[i]!.y) < 1e-6)).toBe(true)
    }
    // The tip is on the left now.
    expect(Math.min(...verts.map((v) => v.x))).toBeCloseTo(0, 6)
    expect(verts.find((v) => Math.abs(v.x) < 1e-6 && Math.abs(v.y - 50) < 1e-6)).toBeTruthy()
  })

  it('flipping twice restores the original, and symmetric kinds record no flip', () => {
    const t = mk()
    const tri = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: 'triangle', w: 100, h: 80, edges: 'sharp' } })
    const before = t.editor.getShapeGeometry(geoOf(t, tri)).vertices
    t.editor.flipShapes([tri], 'vertical')
    const flipped = t.editor.getShapeGeometry(geoOf(t, tri)).vertices
    // Apex moved to the bottom.
    expect(flipped.find((v) => Math.abs(v.x - 50) < 1e-6)!.y).toBeCloseTo(80, 6)
    t.editor.flipShapes([tri], 'vertical')
    expect(t.editor.getShapeGeometry(geoOf(t, tri)).vertices).toEqual(before)
    expect(geoOf(t, tri).props.flipY).toBeFalsy()

    const rect = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: 'rectangle', w: 100, h: 80 } })
    t.editor.flipShapes([rect], 'horizontal')
    t.editor.flipShapes([rect], 'vertical')
    expect(geoOf(t, rect).props.flipX).toBeUndefined()
    expect(geoOf(t, rect).props.flipY).toBeUndefined()
  })

  it('dragging a handle across the opposite edge flips; creating a shape never flips', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'geo', x: 100, y: 100, props: { geo: 'triangle', w: 100, h: 100, edges: 'sharp' } })
    t.editor.select(id)
    // Bottom handle dragged above the top edge.
    t.drag([150, 200], [150, 40])
    const s = geoOf(t, id)
    expect(s.props.flipY).toBe(true)
    const verts = t.editor.getShapeGeometry(s).vertices
    expect(verts.find((v) => Math.abs(v.x - s.props.w / 2) < 1e-6)!.y).toBeCloseTo(s.props.h, 6)

    // Drawing a triangle up and to the left stays upright.
    t.editor.setTool('triangle')
    t.drag([600, 500], [500, 400])
    const created = t.editor.getSelectedShapes()[0] as GeoShape
    expect(created.type).toBe('geo')
    expect(created.props.flipX).toBeUndefined()
    expect(created.props.flipY).toBeUndefined()
  })

  it('label box follows a vertical flip so geometry matches the render', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: 'triangle', w: 200, h: 200, text: 'hi' } })
    const before = t.editor.getShapeGeometry(geoOf(t, id)) as unknown as { children: Geometry[] }
    const labelBefore = before.children.find((c) => c.isLabel)!.bounds
    t.editor.flipShapes([id], 'vertical')
    const after = t.editor.getShapeGeometry(geoOf(t, id)) as unknown as { children: Geometry[] }
    const labelAfter = after.children.find((c) => c.isLabel)!.bounds
    expect(labelAfter.y + labelAfter.h / 2).toBeCloseTo(200 - (labelBefore.y + labelBefore.h / 2), 3)
    // Render node text box agrees with the geometry label.
    const node = collect(t.editor.getRenderNode(geoOf(t, id)!)).find((n) => n.type === 'text')!
    expect(node.type === 'text' && node.y).toBeGreaterThanOrEqual(0)
    if (node.type === 'text') expect(node.y + node.h / 2).toBeCloseTo(labelAfter.y + labelAfter.h / 2, -1)
  })
})

describe('3. transformPath with rotated arcs', () => {
  const flatArc = (d: string) => flattenPath(parsePath(d))[0]!.points

  it('keeps the rendered ellipse for a rotated arc under non-uniform scale', () => {
    const d = 'M20 10 A50 20 30 1 1 90 70'
    const sx = 2
    const sy = 0.5
    const expected = flatArc(d).map((p) => ({ x: p.x * sx, y: p.y * sy }))
    const got = flatArc(
      (() => {
        const cmds = transformPath(parsePath(d), sx, sy)
        return cmds
          .map((c) => (c.c === 'M' ? `M${c.x} ${c.y}` : c.c === 'A' ? `A${c.rx} ${c.ry} ${c.rot} ${c.large} ${c.sweep} ${c.x} ${c.y}` : ''))
          .join(' ')
      })(),
    )
    const be = bounds(expected)
    const bg = bounds(got)
    expect(bg.x0).toBeCloseTo(be.x0, 1)
    expect(bg.x1).toBeCloseTo(be.x1, 1)
    expect(bg.y0).toBeCloseTo(be.y0, 1)
    expect(bg.y1).toBeCloseTo(be.y1, 1)
    // Every sampled point lies on the transformed curve (pointwise, same parameterization).
    for (let i = 0; i < expected.length; i++) {
      expect(got[i]!.x).toBeCloseTo(expected[i]!.x, 1)
      expect(got[i]!.y).toBeCloseTo(expected[i]!.y, 1)
    }
  })

  it('handles a mirror (negative scale) with a rotated arc, and leaves unrotated arcs as before', () => {
    const d = 'M20 10 A50 20 30 0 1 90 70'
    const expected = flatArc(d).map((p) => ({ x: -p.x + 5, y: p.y * 3 + 1 }))
    const cmds = transformPath(parsePath(d), -1, 3, 5, 1)
    const a = cmds[1] as { c: 'A'; rx: number; ry: number; rot: number; large: number; sweep: number; x: number; y: number }
    const got = flatArc(`M${(cmds[0] as { x: number }).x} ${(cmds[0] as { y: number }).y} A${a.rx} ${a.ry} ${a.rot} ${a.large} ${a.sweep} ${a.x} ${a.y}`)
    for (let i = 0; i < expected.length; i++) {
      expect(got[i]!.x).toBeCloseTo(expected[i]!.x, 1)
      expect(got[i]!.y).toBeCloseTo(expected[i]!.y, 1)
    }
    const plain = transformPath(parsePath('M0 0 A10 5 0 0 1 20 0'), 2, 3)[1] as { rx: number; ry: number; rot: number }
    expect(plain).toMatchObject({ rx: 20, ry: 15, rot: 0 })
  })
})

describe('4. box selection reaches the stroke band of hollow shapes', () => {
  it('Geometry.intersectsBox counts the stroke radius', () => {
    const g = new Geometry(rectVertices(100, 100), { isClosed: true, isFilled: false, strokeRadius: 8 })
    // Entirely outside the centerline but inside the 8 unit band.
    expect(g.intersectsBox({ x: -6, y: 40, w: 4, h: 20 })).toBe(true)
    // Beyond the band.
    expect(g.intersectsBox({ x: -20, y: 40, w: 4, h: 20 })).toBe(false)
    // Strictly inside a hollow shape, away from the band.
    expect(g.intersectsBox({ x: 40, y: 40, w: 10, h: 10 })).toBe(false)
    // The box does not square off round caps: a diagonal miss at a corner stays a miss.
    expect(g.intersectsBox({ x: -12, y: -12, w: 5, h: 5 })).toBe(false)
    expect(g.intersectsBox({ x: -7, y: -7, w: 5, h: 5 })).toBe(true)
  })

  it('getShapesInBox selects a hollow shape brushed on its outer stroke', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: 'rectangle', w: 200, h: 200, fill: 'none', size: 'xl' } })
    const r = strokeWidthFor('xl') / 2
    expect(r).toBeGreaterThan(3)
    const box = { x: -r + 0.5, y: 90, w: r - 1.5, h: 20 }
    expect(t.editor.getShapesInBox(box).map((s) => s.id)).toContain(id)
    // Same via the select tool's brush.
    t.editor.setSelectedIds([])
    t.drag([box.x, 80], [box.x + box.w, 120])
    expect(t.editor.getSelectedIds()).toContain(id)
    // Past the band: nothing.
    expect(t.editor.getShapesInBox({ x: -r - 20, y: 90, w: 10, h: 20 })).toHaveLength(0)
  })

  it('a pen stroke is brushed by its thick edge too', () => {
    const t = mk()
    const id = t.editor.createShape({
      type: 'draw',
      x: 0,
      y: 0,
      props: { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }], size: 'xl', isComplete: true },
    })
    const w = drawWidthFor('xl')
    expect(t.editor.getShapesInBox({ x: 50, y: w / 2 - 2, w: 20, h: 1 }).map((s) => s.id)).toContain(id)
  })
})

describe('5. heart and cloud geometry equals what is drawn', () => {
  for (const kind of ['heart', 'cloud'] as const) {
    it(`${kind}: the stroked path has no corner rounding, so the outline is the geometry`, () => {
      const t = mk()
      const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { geo: kind, w: 180, h: 150, sketch: 0, edges: 'round', fill: 'none' } })
      const s = t.editor.getShape(id) as GeoShape
      const verts = t.editor.getShapeGeometry(s).vertices
      expect(verts).toEqual(geoVertices(kind, 180, 150))
      const path = collect(t.editor.getRenderNode(s)).find((n) => n.type === 'path' && n.stroke !== 'none')
      expect(path?.type === 'path' && path.d).toBeTruthy()
      // Rounded corners would emit `Q` commands; a plain polygon is only M / L / Z.
      expect(path?.type === 'path' && /Q/.test(path.d)).toBe(false)
      const pts = flattenPath(parsePath((path as { d: string }).d))[0]!.points
      expect(pts).toHaveLength(verts.length)
      for (let i = 0; i < verts.length; i++) {
        expect(pts[i]!.x).toBeCloseTo(verts[i]!.x, 1)
        expect(pts[i]!.y).toBeCloseTo(verts[i]!.y, 1)
      }
    })
  }
})

describe('6. mixed locked + unlocked resize', () => {
  it('locked members never move or change; the unlocked ones follow the pointer exactly', () => {
    const t = mk()
    const a = t.rect(0, 0, 100, 100)
    const b = t.rect(300, 0, 100, 100)
    t.editor.updateShape({ id: b, locked: true })
    t.editor.setSelectedIds([a, b])
    const lockedBefore = t.editor.getShape(b)
    // Right handle of the transformable (unlocked) members.
    const h = t.editor.getSelectionRotatedBounds()!.box
    t.drag([h.x + h.w, h.y + h.h / 2], [h.x + h.w + 100, h.y + h.h / 2])
    expect(t.editor.getShape(b)).toEqual(lockedBefore)
    expect(t.editor.getShapePageBounds(a)!.w).toBeGreaterThan(100)
  })

  it('selection handles are drawn on the unlocked members only, so the handle tracks the pointer', () => {
    const t = mk()
    const a = t.rect(0, 0, 100, 100)
    const b = t.rect(300, 0, 100, 100)
    t.editor.updateShape({ id: b, locked: true })
    t.editor.setSelectedIds([a, b])
    const h = t.editor.getSelectionRotatedBounds()!.box
    expect(h.x + h.w).toBeCloseTo(100, 5)
    t.drag([h.x + h.w, h.y + h.h / 2], [h.x + h.w + 50, h.y + h.h / 2])
    // The right edge of the unlocked shape ends under the pointer.
    const ab = t.editor.getShapePageBounds(a)!
    expect(ab.x + ab.w).toBeCloseTo(150, 0)
  })
})

describe('7. DraggingHandle completion', () => {
  it('a drag that creates a line always passes the drag threshold before the handle takes over', () => {
    const t = mk()
    t.editor.setTool('line')
    t.drag([100, 100], [300, 200])
    const line = t.editor.getSelectedShapes()[0]!
    expect(line.type).toBe('line')
    // A bare click on the line tool starts a multi-point path instead; it never reaches dragging_handle as a creation.
    const t2 = mk()
    t2.editor.setTool('line')
    t2.pointerDown(100, 100).pointerUp(100, 100)
    expect(t2.editor.root.activePath).not.toContain('dragging_handle')
  })
})

describe('8. line breaks: CRLF and lone CR', () => {
  const style = { font: 'sans', fontSize: 16, lineHeight: 1.2 }

  it('layoutText splits on \\r\\n, \\r and \\n alike, wrapped or not', () => {
    for (const w of [undefined, 400]) {
      const l = layoutText('a\r\nb\rc\nd', style, approximateMeasurer, w)
      expect(l.lines).toEqual(['a', 'b', 'c', 'd'])
    }
  })

  it('a text shape with CRLF text lays out one line per break and exports no raw \\r', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'text', x: 0, y: 0, props: { text: 'one\r\ntwo\rthree', autoSize: true } })
    const node = collect(t.editor.getRenderNode(t.editor.getShape(id)!)).find((n) => n.type === 'text')!
    expect(node.type === 'text' && node.lines).toEqual(['one', 'two', 'three'])
  })

  it('frame names never keep a line break', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 100, name: 'x' } })
    const util = t.editor.getShapeUtil(t.editor.getShape(id)!)
    const patch = util.setText!(t.editor.getShape(id)!, 'a\r\nb\rc\nd') as { props: { name: string } }
    expect(patch.props.name).toBe('a b c d')
  })
})

describe('9. spec shape geometry mirrors what each path paints', () => {
  const asset = (t: ReturnType<typeof mk>, paths: unknown[]) =>
    t.editor.createAsset({
      type: 'shape',
      props: {
        src: '',
        w: 10,
        h: 10,
        mimeType: 'application/vnd.canvasflow.shape+json',
        name: 's',
        data: { id: 'x.y', version: 1, name: 'x', viewBox: [0, 0, 100, 100], paths } as never,
      },
    })

  it('uses each path\'s own stroke width, none for stroke-less paths, and follows a hollow "style" fill', () => {
    const t = mk()
    const specId = asset(t, [
      { d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: 'style', stroke: 'none' },
      { d: 'M0 50 L100 50', stroke: 'style', strokeWidth: 20 },
    ])
    const id = t.editor.createShape({ type: 'spec', x: 0, y: 0, props: { specId, w: 100, h: 100, fill: 'none', size: 'm' } })
    const g = t.editor.getShapeGeometry(t.editor.getShape(id)!) as unknown as { children: Geometry[] }
    const [box, bar] = g.children as [Geometry, Geometry]
    expect(box.strokeRadius).toBe(0)
    expect(box.isFilled).toBe(false)
    expect(bar.strokeRadius).toBe(10)
    t.editor.updateShape({ id, props: { fill: 'solid' } })
    const g2 = t.editor.getShapeGeometry(t.editor.getShape(id)!) as unknown as { children: Geometry[] }
    expect(g2.children[0]!.isFilled).toBe(true)
  })
})

describe('8b. frame label render', () => {
  it('draws one line even when the stored name holds a CR', () => {
    const t = mk()
    const id = t.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 200, h: 100, name: 'a\rb\r\nc' } })
    const node = collect(t.editor.getRenderNode(t.editor.getShape(id)!)).find((n) => n.type === 'text')!
    expect(node.type === 'text' && node.lines).toEqual(['a b c'])
  })
})
