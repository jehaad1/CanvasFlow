import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { flattenPath, parsePath } from '../../src/core/geometry/svgPath'
import { getStrokeOutline } from '../../src/core/geometry/freehand'
import { GroupGeometry, Geometry, rectVertices } from '../../src/core/geometry/Geometry'
import { convexHull, nearestPointOnPolyline, pointAlongPolyline } from '../../src/core/geometry/intersect'
import { colorToCss, darkTheme, fontToCss, lightTheme, resolveColor, resolveFont } from '../../src/core/theme'
import { strokeWidthFor } from '../../src/core/styles'
import { createSvgPaintContext, esc, nodeToSvg, patternDef } from '../../src/core/render/svg'
import { exportToSvgString } from '../../src/core/render/export'
import type { RenderNode } from '../../src/core/render/nodes'
import { toEmbedUrl } from '../../src/core/shapes/MediaShapes'
import { validateShapeSpec, type ShapeSpec } from '../../src/core/shapes/SpecShape'

const ctx = () => createSvgPaintContext((c) => resolveColor(lightTheme, c), (f) => resolveFont(f))

describe('svg path parser', () => {
  it('reads compact arc flags (minified icon paths)', () => {
    const [, a] = parsePath('M0 0a5 5 0 1010 0')
    expect(a).toEqual({ c: 'A', rx: 5, ry: 5, rot: 0, large: 1, sweep: 0, x: 10, y: 0 })
    const [, b] = parsePath('M0,0A5,5,0,01.5.5')
    expect(b).toMatchObject({ c: 'A', large: 0, sweep: 1, x: 0.5, y: 0.5 })
  })

  it('rejects stray characters instead of skipping them', () => {
    expect(() => parsePath('M0 0 L10 abc 20 30')).toThrow()
    expect(() => parsePath('junk M0 0 L1 1')).toThrow()
    expect(() => parsePath('M0 0 X 5 5')).toThrow()
    expect(() => parsePath('M0 0 L1 1 #')).toThrow()
  })

  it('accepts exponents, signs and implicit repeats', () => {
    const cmds = parsePath('M1e1,2E+0 3-4 l.5.5-1e-1 1')
    expect(cmds[0]).toEqual({ c: 'M', x: 10, y: 2 })
    expect(cmds[1]).toEqual({ c: 'L', x: 3, y: -4 })
    expect(cmds[2]).toMatchObject({ c: 'L', x: 3.5, y: -3.5 })
    expect(cmds[3]).toMatchObject({ c: 'L', x: 3.4, y: -2.5 })
  })

  it('parses a long path quickly', () => {
    const d = 'M0 0' + ' L1 1'.repeat(30000)
    const t = Date.now()
    expect(parsePath(d).length).toBe(30001)
    const big = 'M0 0 L' + '1 1 '.repeat(45000)
    parsePath(big)
    expect(Date.now() - t).toBeLessThan(1500)
  })

  it('omits an arc whose endpoints coincide (no NaN points)', () => {
    const flat = flattenPath(parsePath('M10 10 L20 10 A5 5 0 1 1 20 10 L30 30'))
    for (const poly of flat) for (const p of poly.points) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
  })

  it('starts a new subpath for a draw after Z', () => {
    const flat = flattenPath(parsePath('M0 0 L10 0 L10 10 Z L20 20 L30 20'))
    expect(flat.length).toBe(2)
    expect(flat[0]!.closed).toBe(true)
    expect(flat[0]!.points.length).toBe(3)
    expect(flat[1]!.points[0]).toEqual({ x: 0, y: 0 })
    expect(flat[1]!.closed).toBe(false)
  })
})

describe('freehand', () => {
  it('survives NaN and out-of-range pressure', () => {
    const pts = [
      { x: 0, y: 0, z: Number.NaN },
      { x: 10, y: 0, z: 7 },
      { x: 20, y: 5, z: -3 },
      { x: 30, y: 5, z: 0 },
    ]
    const out = getStrokeOutline(pts, { size: 4, simulatePressure: false, last: true })
    expect(out.length).toBeGreaterThan(4)
    for (const p of out) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
  })

  it('handles a single point and repeated points', () => {
    expect(getStrokeOutline([{ x: 5, y: 5 }], { size: 4, last: true }).length).toBeGreaterThan(8)
    expect(getStrokeOutline([{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }], { size: 4, last: true }).length).toBeGreaterThan(8)
    expect(getStrokeOutline([], { size: 4 })).toEqual([])
  })
})

describe('geometry helpers', () => {
  it('pointAlongPolyline tolerates a NaN fraction', () => {
    const p = pointAlongPolyline([{ x: 0, y: 0 }, { x: 10, y: 0 }], Number.NaN)
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
  })

  it('nearestPointOnPolyline of nothing returns the query point', () => {
    expect(nearestPointOnPolyline({ x: 3, y: 4 }, [], false)).toEqual({ x: 3, y: 4 })
  })

  it('convexHull of identical points is one point', () => {
    expect(convexHull(Array.from({ length: 5 }, () => ({ x: 1, y: 1 }))).length).toBe(1)
  })

  it('GroupGeometry accepts very large children', () => {
    const big = new Geometry(Array.from({ length: 300_000 }, (_, i) => ({ x: i, y: 0 })), { isClosed: false, isFilled: false })
    expect(() => new GroupGeometry([big])).not.toThrow()
  })
})

describe('theme and style tokens', () => {
  it('unknown variants fall back to solid instead of undefined or a prototype member', () => {
    expect(resolveColor(lightTheme, 'blue/nope')).toBe(lightTheme.colors.blue.solid)
    expect(resolveColor(lightTheme, 'blue/constructor')).toBe(lightTheme.colors.blue.solid)
    expect(colorToCss('blue/nope')).toBe('var(--cf-c-blue)')
    expect(colorToCss('blue/constructor')).toBe('var(--cf-c-blue)')
  })

  it('raw CSS colors survive style variants (semi, note, text)', () => {
    for (const v of ['semi', 'note', 'highlight', 'text']) {
      expect(resolveColor(lightTheme, `#ff0000/${v}`)).not.toContain('/')
      expect(colorToCss(`#ff0000/${v}`)).not.toContain('/')
    }
    expect(resolveColor(lightTheme, '#ff0000/semi')).toMatch(/^rgba\(255,\s*0,\s*0,/)
    expect(resolveColor(lightTheme, '#ff0000/note')).toBe('#ff0000')
    expect(resolveColor(darkTheme, '#101010/text')).toBe('#ffffff')
    expect(resolveColor(lightTheme, '#f0f0f0/text')).toBe('#1d1d1f')
    // Untouched: plain raw colors and ones that use a slash themselves.
    expect(resolveColor(lightTheme, 'rgb(0 0 0 / 50%)')).toBe('rgb(0 0 0 / 50%)')
    expect(resolveColor(lightTheme, '#abc')).toBe('#abc')
  })

  it('fonts and sizes ignore prototype keys', () => {
    expect(resolveFont('constructor')).toBe('constructor')
    expect(fontToCss('toString')).toBe('toString')
    expect(fontToCss('mono')).toBe('var(--cf-font-mono)')
    expect(strokeWidthFor('constructor')).toBe(2.5)
    expect(strokeWidthFor('toString')).toBe(2.5)
  })
})

describe('svg export safety', () => {
  it('drops characters XML cannot carry', () => {
    expect(esc('a\u0000b\u0001c\u000bd\u001fe￾')).toBe('abcde')
    expect(esc('tab\tnl\ncr\r<&>"')).toBe('tab\tnl\ncr\r&lt;&amp;&gt;&quot;')
  })

  it('escapes path data and clip paths', () => {
    const evil = 'M0 0" onload="alert(1)'
    const node: RenderNode = { type: 'g', clip: evil, children: [{ type: 'path', d: evil, fill: 'red' }] }
    const c = ctx()
    const svg = nodeToSvg(node, c) + c.defs.join('')
    expect(svg).not.toContain('onload="alert')
    expect(svg).toContain('&quot; onload=&quot;')
  })

  it('refuses script-bearing image URLs', () => {
    for (const href of ['javascript:alert(1)', ' JavaScript:alert(1)', 'vbscript:x', 'data:text/html,<script>alert(1)</script>', 'data:application/x-foo,1']) {
      const svg = nodeToSvg({ type: 'image', href, x: 0, y: 0, w: 10, h: 10 }, ctx())
      expect(svg.toLowerCase()).not.toContain('script')
      expect(svg).not.toContain('href="')
    }
    expect(nodeToSvg({ type: 'image', href: 'data:image/png;base64,AAAA', x: 0, y: 0, w: 10, h: 10 }, ctx())).toContain('href="data:image/png;base64,AAAA"')
    expect(nodeToSvg({ type: 'image', href: 'blob:https://example.com/1-2', x: 0, y: 0, w: 10, h: 10 }, ctx())).toContain('href="blob:')
    expect(nodeToSvg({ type: 'image', href: 'https://example.com/a.png', x: 0, y: 0, w: 10, h: 10 }, ctx())).toContain('href="https://example.com/a.png"')
    // Image elements never run script, so app schemes (React Native, desktop shells) keep working.
    for (const href of ['file:///data/user/0/app/cache/a.jpg', 'content://media/external/images/1', 'asset://localhost/a.png', 'capacitor://localhost/_capacitor_file_/a.png'])
      expect(nodeToSvg({ type: 'image', href, x: 0, y: 0, w: 10, h: 10 }, ctx())).toContain('href="')
  })

  it('pattern gaps are clamped finite numbers', () => {
    const evil = '8"/><script>alert(1)</script>' as unknown as number
    const d = patternDef('p', { pattern: 'dots', color: 'black', gap: evil }, 'black')
    expect(d).not.toContain('<script')
    expect(patternDef('p', { pattern: 'hachure', color: 'black', gap: 1e9 }, 'black')).toContain('width="1000"')
    expect(patternDef('p', { pattern: 'hachure', color: 'black', gap: -5 }, 'black')).toContain('width="1"')
  })

  it('numeric attributes cannot carry markup even from corrupt records', () => {
    const bad = '1" onload="alert(1)' as unknown as number
    const svg = nodeToSvg(
      { type: 'text', x: 0, y: 0, w: 10, h: 10, lines: ['x'], font: 'sans', fontSize: bad, lineHeight: 1.3, align: 'start', verticalAlign: 'start', fill: 'black', opacity: bad, fontWeight: bad as never },
      ctx(),
    )
    expect(svg).not.toContain('onload="alert')
    const p = nodeToSvg({ type: 'path', d: 'M0 0', fill: 'red', stroke: 'black', strokeWidth: bad, opacity: bad, dash: [bad] }, ctx())
    expect(p).not.toContain('onload="alert')
  })

  it('exports text content and shape opacity safely', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 200, h: 100, text: '</text><script>alert(1)</script>"&' } })
    t.editor.updateShape({ id, opacity: '0.5" onload="alert(1)' as never })
    const svg = exportToSvgString(t.editor, { fontCss: 'a{}]]></style><script>alert(1)</script>' })!.svg
    // The CSS is character data: whatever it contains stays inside its CDATA section.
    expect(svg.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')).not.toContain('<script')
    expect(svg).not.toContain('</text><script')
    expect(svg).not.toContain('onload="alert')
  })

  it('embed urls are limited to http(s)', () => {
    expect(toEmbedUrl('javascript:alert(1)')).toBe('')
    expect(toEmbedUrl('data:text/html,<script>alert(1)</script>')).toBe('')
    expect(toEmbedUrl('/relative/path')).toBe('')
    expect(toEmbedUrl('https://example.com/x')).toBe('https://example.com/x')
    expect(toEmbedUrl('https://youtu.be/abc')).toBe('https://www.youtube.com/embed/abc')
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'embed', x: 0, y: 0, props: { url: 'javascript:alert(1)' } })
    expect(JSON.stringify(t.editor.getRenderNode(t.editor.getShape(id)!, {}), (_k, v) => (typeof v === 'function' ? 'fn' : v))).not.toContain('"type":"html"')
  })

  it('image shapes with unsafe sources render the placeholder', () => {
    const t = new TestEditor()
    const asset = t.editor.createAsset({ type: 'image', props: { src: 'javascript:alert(1)', w: 10, h: 10, mimeType: 'image/png', name: 'x' } })
    const id = t.editor.createShape({ type: 'image', x: 0, y: 0, props: { assetId: asset, w: 100, h: 100 } })
    const node = t.editor.getRenderNode(t.editor.getShape(id)!, {})!
    expect(JSON.stringify(node)).not.toContain('javascript:')
  })
})

describe('shapes with bad data', () => {
  it('a line with fewer than two points renders even with arrowheads', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'line', x: 0, y: 0, props: { points: [{ x: 0, y: 0 }], arrowheadEnd: 'arrow', arrowheadStart: 'triangle' } })
    expect(() => t.editor.getRenderNode(t.editor.getShape(id)!, {})).not.toThrow()
    const e = t.editor.createShape({ type: 'line', x: 0, y: 0, props: { points: [], arrowheadEnd: 'arrow' } })
    expect(() => t.editor.getRenderNode(t.editor.getShape(e)!, {})).not.toThrow()
    expect(() => t.editor.getShapeGeometry(t.editor.getShape(e)!)).not.toThrow()
  })

  it('a closed freehand stroke with no points renders', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'draw', x: 0, y: 0, props: { points: [], isClosed: true, isComplete: true } })
    expect(() => t.editor.getRenderNode(t.editor.getShape(id)!, {})).not.toThrow()
  })

  it('freehand width ignores prototype keys in size', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({ type: 'draw', x: 0, y: 0, props: { points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], size: 'constructor' as never } })
    const geo = t.editor.getShapeGeometry(t.editor.getShape(id)!)
    expect(Number.isFinite(geo.strokeRadius)).toBe(true)
  })

  it('arrowheads follow the first real segment when points repeat', () => {
    const t = new TestEditor()
    const id = t.editor.createShape({
      type: 'arrow',
      x: 0,
      y: 0,
      props: { start: { x: 0, y: 0 }, mid: [{ x: 0, y: 0 }], end: { x: 100, y: 0 }, arrowheadStart: 'arrow', arrowheadEnd: 'none', sketch: 0 },
    })
    const node = t.editor.getRenderNode(t.editor.getShape(id)!, {})!
    const d = JSON.stringify(node)
    // Start head points left (away from the line): its wings sit at x > 0, never at x < 0.
    const heads = [...d.matchAll(/"d":"(M[^"]*)"/g)].map((m) => m[1]!)
    const head = heads.find((h) => h.split('L').length === 3)!
    const xs = [...head.matchAll(/(-?[\d.]+),/g)].map((m) => Number(m[1]))
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...xs)).toBeGreaterThan(5)
  })

  it('unknown shapes with garbage sizes keep finite geometry', () => {
    const t = new TestEditor()
    const base = t.editor.getShape(t.editor.createShape({ type: 'geo', x: 0, y: 0 }))!
    t.editor.store.put([{ ...base, type: 'mystery', props: { w: Number.NaN, h: -5 } } as never])
    const s = t.editor.getCurrentPageShapes().find((x) => x.type === 'mystery')!
    const b = t.editor.getShapeGeometry(s).bounds
    expect([b.x, b.y, b.w, b.h].every(Number.isFinite)).toBe(true)
    expect(b.w).toBeGreaterThanOrEqual(0)
    expect(b.h).toBeGreaterThanOrEqual(0)
  })
})

describe('rounded shapes hit what they draw', () => {
  it('a round image does not hit in its clipped corners', () => {
    const t = new TestEditor()
    const asset = t.editor.createAsset({ type: 'image', props: { src: 'data:image/png;base64,AAAA', w: 100, h: 100, mimeType: 'image/png', name: 'a' } })
    const id = t.editor.createShape({ type: 'image', x: 0, y: 0, props: { assetId: asset, w: 100, h: 100, radius: 50 } })
    const geo = t.editor.getShapeGeometry(t.editor.getShape(id)!)
    expect(geo.hitTestPoint({ x: 50, y: 50 })).toBe(true)
    expect(geo.hitTestPoint({ x: 2, y: 2 })).toBe(false)
    expect(geo.bounds).toMatchObject({ x: 0, y: 0, w: 100, h: 100 })
    expect(rectVertices(1, 1).length).toBe(4)
  })

  it('notes and frames clip their corners like the renderer', () => {
    const t = new TestEditor()
    const n = t.editor.createShape({ type: 'note', x: 0, y: 0 })
    const geo = t.editor.getShapeGeometry(t.editor.getShape(n)!)
    expect(geo.hitTestPoint({ x: 100, y: 100 })).toBe(true)
    expect(geo.hitTestPoint({ x: 0.3, y: 0.3 })).toBe(false)
    expect(geo.bounds).toMatchObject({ x: 0, y: 0, w: 200, h: 200 })
  })
})

describe('shape specs from untrusted documents', () => {
  const base: ShapeSpec = { id: 'a.b', version: 1, name: 'x', viewBox: [0, 0, 10, 10], paths: [{ d: 'M0 0 L10 10', stroke: 'style' }] }

  it('validation reports a non-array paths field instead of throwing', () => {
    for (const paths of ['x', { length: 1 }, 5, null]) {
      let r: ReturnType<typeof validateShapeSpec> | undefined
      expect(() => (r = validateShapeSpec({ ...base, paths }))).not.toThrow()
      expect(r!.ok).toBe(false)
    }
  })

  it('keywords are case-sensitive so the renderer understands what was accepted', () => {
    expect(validateShapeSpec({ ...base, paths: [{ d: 'M0 0 L1 1', fill: 'NONE' }] }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, paths: [{ d: 'M0 0 L1 1', fill: 'Style' }] }).ok).toBe(false)
    expect(validateShapeSpec({ ...base, paths: [{ d: 'M0 0 L1 1', fill: '#FF00AA', stroke: 'RGB(1,2,3)' }] }).ok).toBe(true)
    expect(validateShapeSpec({ ...base, paths: [{ d: 'M0 0 L1 1', fill: 'none', stroke: 'style' }] }).ok).toBe(true)
  })

  it('id length matches the message (2-80 chars)', () => {
    expect(validateShapeSpec({ ...base, id: 'a'.repeat(80) }).ok).toBe(true)
    expect(validateShapeSpec({ ...base, id: 'a'.repeat(81) }).ok).toBe(false)
  })

  it('a corrupt spec asset renders the placeholder and does not crash the canvas', () => {
    const t = new TestEditor()
    const assetId = t.editor.createAsset({
      type: 'shape',
      props: { src: '', w: 10, h: 10, mimeType: 'application/vnd.canvasflow.shape+json', name: 'bad', data: { paths: [{ d: 123 }, { d: 'M0 0 L1' }], viewBox: [0, 0, 0, 0] } as never },
    })
    const id = t.editor.createShape({ type: 'spec', x: 0, y: 0, props: { specId: assetId, w: 50, h: 50 } })
    const s = t.editor.getShape(id)!
    expect(() => t.editor.getShapeGeometry(s)).not.toThrow()
    expect(() => t.editor.getRenderNode(s, {})).not.toThrow()
    expect(JSON.stringify(t.editor.getRenderNode(s, {}))).toContain('Missing shape')
  })

  it('a spec asset with a hostile color never reaches the render node', () => {
    const t = new TestEditor()
    const assetId = t.editor.createAsset({
      type: 'shape',
      props: { src: '', w: 10, h: 10, mimeType: 'application/vnd.canvasflow.shape+json', name: 'bad', data: { ...base, paths: [{ d: 'M0 0 L10 10 L0 10 Z', fill: 'url(https://evil.example/x)' }] } as never },
    })
    const id = t.editor.createShape({ type: 'spec', x: 0, y: 0, props: { specId: assetId, w: 50, h: 50 } })
    expect(JSON.stringify(t.editor.getRenderNode(t.editor.getShape(id)!, {}))).not.toContain('evil.example')
  })
})
