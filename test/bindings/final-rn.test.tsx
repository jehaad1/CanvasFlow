// @vitest-environment happy-dom
import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { lightTheme, type RenderNode } from '../../src/core'
import { renderNode, type NativePaintContext } from '../../src/react-native/SvgNode'

vi.mock('react-native-svg', () => {
  const host = (name: string) => Object.assign(() => null, { displayName: name })
  return {
    ClipPath: host('ClipPath'),
    Defs: host('Defs'),
    Ellipse: host('Ellipse'),
    G: host('G'),
    Image: host('Image'),
    Path: host('Path'),
    Pattern: host('Pattern'),
    Rect: host('Rect'),
    Text: host('Text'),
    TSpan: host('TSpan'),
  }
})

const ctx = (): NativePaintContext => {
  let n = 0
  return { theme: lightTheme, font: (f) => f, patterns: new Map(), uid: () => `c${++n}` }
}

type El = ReactElement<Record<string, unknown>>
const name = (e: El) => (e.type as { displayName?: string }).displayName
/** Every element in the tree, depth first. */
function all(e: unknown, out: El[] = []): El[] {
  if (Array.isArray(e)) e.forEach((c) => all(c, out))
  else if (e && typeof e === 'object' && 'props' in e) {
    out.push(e as El)
    all((e as El).props.children, out)
  }
  return out
}
const find = (e: unknown, n: string) => all(e).filter((x) => name(x) === n)

describe('react-native svg nodes', () => {
  it('declares a pattern fill beside the shape that uses it, not in a list a parent reads too early', () => {
    const el = renderNode({ type: 'rect', x: 0, y: 0, w: 10, h: 10, fill: { pattern: 'hachure', color: 'red' } }, ctx())!
    expect(find(el, 'Pattern')).toHaveLength(1)
    const [pattern] = find(el, 'Pattern')
    const [rect] = find(el, 'Rect')
    expect(rect!.props.fill).toBe(`url(#${pattern!.props.id})`)
  })

  it('gives different pattern colors different ids', () => {
    const c = ctx()
    const a = renderNode({ type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: { pattern: 'dots', color: 'rgb(1,2,3)' } }, c)!
    const b = renderNode({ type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: { pattern: 'dots', color: 'rgb(12,3)' } }, c)!
    expect(find(a, 'Pattern')[0]!.props.id).not.toBe(find(b, 'Pattern')[0]!.props.id)
  })

  it('falls back to a sane gap for a corrupt pattern gap', () => {
    const el = renderNode({ type: 'path', d: 'M0,0L1,1', fill: { pattern: 'hachure', color: 'red', gap: Number.NaN } }, ctx())!
    expect(find(el, 'Pattern')[0]!.props.width).toBe(8)
  })

  it('never hands NaN or Infinity to the native view', () => {
    const bad = Number.NaN
    const el = renderNode(
      {
        type: 'g',
        transform: { a: bad, b: 0, c: 0, d: Infinity, e: 1, f: bad },
        opacity: bad,
        children: [
          { type: 'rect', x: bad, y: 0, w: Infinity, h: 4, r: bad, strokeWidth: bad, stroke: 'red', dash: [bad, 2], opacity: bad },
          { type: 'ellipse', cx: bad, cy: 0, rx: -3, ry: bad },
          { type: 'text', x: bad, y: bad, w: 10, h: 10, lines: ['a'], font: 'sans', fontSize: bad, lineHeight: 1.2, align: 'start', verticalAlign: 'start', fill: 'black' },
        ],
      },
      ctx(),
    )!
    const g = find(el, 'G')[0]!
    expect(g.props.transform).toBe('matrix(1 0 0 1 1 0)')
    expect(g.props.opacity).toBe(1)
    const [rect] = find(el, 'Rect')
    expect(rect!.props).toMatchObject({ x: 0, y: 0, width: 0, height: 4, rx: undefined, strokeWidth: 1, strokeDasharray: [0, 2], opacity: 1 })
    expect(find(el, 'Ellipse')[0]!.props).toMatchObject({ cx: 0, rx: 0, ry: 0 })
    const span = find(el, 'TSpan')[0]!
    expect(Number.isFinite(span.props.x)).toBe(true)
    expect(Number.isFinite(span.props.y)).toBe(true)
    expect(Number.isFinite(find(el, 'Text')[0]!.props.fontSize)).toBe(true)
  })

  it('omits an empty dash array', () => {
    const el = renderNode({ type: 'path', d: 'M0,0', stroke: 'red', dash: [] }, ctx())!
    expect(find(el, 'Path')[0]!.props.strokeDasharray).toBeUndefined()
  })

  it('refuses script-bearing image sources, like the SVG export', () => {
    const image = (href: string): RenderNode => ({ type: 'image', href, x: 0, y: 0, w: 10, h: 10 })
    expect(renderNode(image('javascript:alert(1)'), ctx())).toBeNull()
    expect(renderNode(image('data:text/html;base64,AAAA'), ctx())).toBeNull()
    expect(find(renderNode(image('https://example.com/a.png'), ctx()), 'Image')).toHaveLength(1)
  })

  it('draws a multiply highlighter see-through, since native has no blend modes', () => {
    const hl = renderNode({ type: 'path', d: 'M0,0L9,9', fill: '#ff0', blend: 'multiply', opacity: 0.85 }, ctx())!
    expect(find(hl, 'Path')[0]!.props.opacity).toBeLessThanOrEqual(0.45)
    const plain = renderNode({ type: 'path', d: 'M0,0L9,9', fill: '#ff0', opacity: 0.85 }, ctx())!
    expect(find(plain, 'Path')[0]!.props.opacity).toBe(0.85)
  })

  it('clips an image with rounded corners', () => {
    const el = renderNode({ type: 'image', href: 'https://example.com/a.png', x: 0, y: 0, w: 10, h: 10, r: 4 }, ctx())!
    const [clip] = find(el, 'ClipPath')
    expect(clip).toBeDefined()
    expect(find(el, 'Image')[0]!.props.clipPath).toBe(`url(#${clip!.props.id})`)
  })

  it('skips a node type it does not know instead of returning undefined', () => {
    expect(renderNode({ type: 'hologram' } as unknown as RenderNode, ctx())).toBeNull()
    const g = renderNode({ type: 'g', children: [{ type: 'hologram' } as unknown as RenderNode] }, ctx())!
    expect(g).toBeTruthy()
  })
})
