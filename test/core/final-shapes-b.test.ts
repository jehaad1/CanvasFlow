import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { elbowRoute } from '../../src/core/shapes/ArrowShape'
import { geoLabelBox } from '../../src/core/shapes/GeoShape'
import type { GeoKind } from '../../src/core/shapes/GeoShape'
import { validateShapeSpec } from '../../src/core/shapes/SpecShape'
import { layoutText, approximateMeasurer, strongDirection } from '../../src/core/text'
import type { TextMeasurer } from '../../src/core/text'
import { parsePath } from '../../src/core/geometry/svgPath'
import { polylinesIntersect } from '../../src/core/geometry/intersect'
import { createSvgPaintContext, nodeToSvg } from '../../src/core/render/svg'
import { exportToSvgString } from '../../src/core/render/export'
import { COLOR_TOKENS, colorToCss, darkTheme, lightTheme, resolveColor, themeToCssVars } from '../../src/core/theme'
import type { Theme } from '../../src/core/theme'
import type { RenderNode } from '../../src/core/render/nodes'

const ctx = () => createSvgPaintContext((c) => resolveColor(lightTheme, c), (f) => f)

function collect(n: RenderNode | null, out: RenderNode[] = []): RenderNode[] {
  if (!n) return out
  out.push(n)
  if (n.type === 'g') for (const c of n.children) collect(c, out)
  return out
}

describe('note text edits keep the size the user chose', () => {
  it('typing into a note resized below the default does not jump back to 200', () => {
    const t = new TestEditor().editor
    const id = t.createShape({ type: 'note', props: { w: 120, h: 100 } })
    const s = t.getShape(id)!
    const patch = t.getShapeUtil(s).setText!(s, 'hi') as { props: { h: number } }
    expect(patch.props.h).toBe(100)
  })
})

describe('geo shapes grow until the label fits its own box', () => {
  const kinds: GeoKind[] = ['rectangle', 'ellipse', 'diamond', 'triangle', 'star', 'pentagon', 'cloud']
  const text = 'lorem ipsum dolor sit amet '.repeat(8)
  for (const geo of kinds) {
    it(`${geo}: setText and onResize leave the whole label inside the label box`, () => {
      const t = new TestEditor().editor
      const id = t.createShape({ type: 'geo', props: { geo, w: 160, h: 100 } })
      const s = t.getShape(id)!
      const util = t.getShapeUtil(s) as unknown as { setText(s: unknown, text: string): { props: Record<string, number> }; layout(s: unknown): { h: number }; onResize(s: unknown, i: unknown): { props: Record<string, number> } }
      const next = { ...s, props: { ...s.props, ...util.setText(s, text).props } } as typeof s & { props: { w: number; h: number } }
      expect(util.layout(next).h).toBeLessThanOrEqual(geoLabelBox(geo, next.props.w, next.props.h).h)
      // Squashing a shape that has text cannot push the text out either.
      const squashed = { ...next, props: { ...next.props, ...util.onResize(next, { handle: 'bottom', scaleX: 1, scaleY: 0.1, initialBounds: { x: 0, y: 0, w: 160, h: 100 }, isCreating: false, isUniform: false, isMulti: false }).props } } as typeof next
      expect(util.layout(squashed).h).toBeLessThanOrEqual(geoLabelBox(geo, squashed.props.w, squashed.props.h).h)
    })
  }
})

describe('elbow routes into the side an end is bound to', () => {
  it('two ends leaving the same side loop around, so the last leg arrives from outside', () => {
    const s = { x: 0, y: 0 }
    const e = { x: 100, y: 50 }
    const pts = elbowRoute(s, e, { x: 1, y: 0 }, { x: 1, y: 0 })
    // The end leaves to the right, so the path must come back to it from the right, not through the shape on its left.
    expect(pts[pts.length - 2]!.x).toBeGreaterThan(e.x)
    const up = elbowRoute({ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 0, y: 1 }, { x: 0, y: 1 })
    expect(up[up.length - 2]!.y).toBeGreaterThan(100)
  })

  it('facing ends keep the plain Z', () => {
    const pts = elbowRoute({ x: 0, y: 0 }, { x: 100, y: 50 }, { x: 1, y: 0 }, { x: -1, y: 0 })
    expect(pts).toHaveLength(4)
  })
})

describe('text wrapping', () => {
  const style = { font: 'sans', fontSize: 10, lineHeight: 1.3 }
  const perCodePoint: TextMeasurer = { width: (s) => Array.from(s).length * 10 }

  it('a NaN width does not wrap at every word', () => {
    expect(layoutText('one two three', style, approximateMeasurer, NaN).lines).toEqual(['one two three'])
  })

  it('never splits a combining mark, an emoji sequence or a flag from its base when breaking a long word', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}'
    const text = `áb́${family}${family}\u{1F1F8}\u{1F1E6}\u{1F44D}\u{1F3FD}❤️`
    const lines = layoutText(text, style, perCodePoint, 15).lines
    expect(lines.join('')).toBe(text)
    for (const l of lines) {
      expect(/^[̀-ͯ‍️\u{1F3FB}-\u{1F3FF}]/u.test(l)).toBe(false)
      expect(/‍$/.test(l)).toBe(false)
    }
    // Both halves of the flag stay together.
    expect(lines.some((l) => l.includes('\u{1F1F8}\u{1F1E6}'))).toBe(true)
  })

  it('does the same when the host has no Intl.Segmenter', () => {
    const I = Intl as unknown as { Segmenter?: unknown }
    const saved = I.Segmenter
    I.Segmenter = undefined
    try {
      const text = 'áb́\u{1F468}‍\u{1F469}\u{1F1F8}\u{1F1E6}❤️'
      const lines = layoutText(text, style, perCodePoint, 15).lines
      expect(lines.join('')).toBe(text)
      for (const l of lines) expect(/^[̀-ͯ‍️]/.test(l)).toBe(false)
      expect(lines.some((l) => l.includes('\u{1F1F8}\u{1F1E6}'))).toBe(true)
    } finally {
      I.Segmenter = saved
    }
  })

  it('the headless estimate counts an emoji sequence as one wide glyph and CJK as a full em', () => {
    const w = (s: string) => approximateMeasurer.width(s, '400 20px sans-serif')
    expect(w('\u{1F468}‍\u{1F469}‍\u{1F467}')).toBeCloseTo(w('\u{1F468}'), 5)
    expect(w('漢')).toBeGreaterThanOrEqual(20)
    expect(w('é')).toBeCloseTo(w('e'), 5)
  })
})

describe('text direction of the first strong character', () => {
  it('digits are weak, so they never decide the direction', () => {
    expect(strongDirection('٣ items')).toBe('ltr')
    expect(strongDirection('۱۲ hello')).toBe('ltr')
    expect(strongDirection('١٢ مرحبا')).toBe('rtl')
  })

  it('Hangul and full-width Latin are left to right', () => {
    expect(strongDirection('한글 עברית')).toBe('ltr')
    expect(strongDirection('ＡＢ עברית')).toBe('ltr')
  })
})

describe('svg output stays valid for corrupt numbers', () => {
  it('NaN and Infinity never reach a coordinate attribute', () => {
    const nodes: RenderNode[] = [
      { type: 'rect', x: NaN, y: Infinity, w: NaN, h: 10 },
      { type: 'ellipse', cx: NaN, cy: 0, rx: Infinity, ry: 1 },
      { type: 'image', href: 'https://example.com/a.png', x: NaN, y: 0, w: Infinity, h: 5 },
      { type: 'text', x: NaN, y: 0, w: 10, h: 10, lines: ['x'], font: 'sans', fontSize: 12, lineHeight: 1.3, align: 'start', verticalAlign: 'start', fill: 'black' },
    ]
    for (const n of nodes) {
      const svg = nodeToSvg(n, ctx())
      expect(svg).not.toMatch(/NaN|Infinity/)
    }
  })

  it('a negative corner radius is not written (SVG rejects negative rx)', () => {
    const c = ctx()
    const rect = nodeToSvg({ type: 'rect', x: 0, y: 0, w: 10, h: 10, r: -5, fill: 'red' }, c)
    expect(rect).not.toMatch(/rx="-/)
    const img = nodeToSvg({ type: 'image', href: 'https://example.com/a.png', x: 0, y: 0, w: 10, h: 10, r: -5 }, c)
    expect(img + c.defs.join('')).not.toMatch(/rx="-/)
  })

  it('export padding and scale that would give a non-positive or NaN size fall back', () => {
    const t = new TestEditor()
    t.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 50 } })
    for (const padding of [-1000, NaN, Infinity]) {
      const r = exportToSvgString(t.editor, { padding })!
      expect(r.width).toBeGreaterThan(0)
      expect(r.height).toBeGreaterThan(0)
      expect(r.svg).not.toMatch(/NaN|Infinity/)
    }
  })
})

describe('svg path data from untrusted specs', () => {
  it('rejects coordinates so large that scaling or measuring them overflows', () => {
    expect(() => parsePath('M0 0L1e308 1e308')).toThrow()
    expect(() => parsePath('M0 0L-1e12 5')).toThrow()
    expect(() => parsePath('M0 0L100000 -100000')).not.toThrow()
  })

  it('validation looks at no more than the allowed number of paths', () => {
    const touched = new Set<number>()
    const paths = Array.from({ length: 5000 }, (_, i) => ({
      get d() {
        touched.add(i)
        return 'M0 0L1 1'
      },
    }))
    const r = validateShapeSpec({ id: 'acme.big', version: 1, name: 'Big', viewBox: [0, 0, 10, 10], paths })
    expect(r.ok).toBe(false)
    expect(touched.size).toBeLessThanOrEqual(200)
  })
})

describe('polyline overlap with a single point', () => {
  it('a one-point path touches a stroke it sits on, whichever argument it is', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]
    expect(polylinesIntersect(line, false, [{ x: 5, y: 1 }], false, 2)).toBe(true)
    expect(polylinesIntersect([{ x: 5, y: 1 }], false, line, false, 2)).toBe(true)
    expect(polylinesIntersect(line, false, [{ x: 5, y: 9 }], false, 2)).toBe(false)
  })
})

describe('label contrast on a solid background', () => {
  const lum = (hex: string) => {
    const m = /^#(..)(..)(..)$/.exec(hex)!
    const [r, g, b] = [1, 2, 3].map((i) => {
      const v = parseInt(m[i]!, 16) / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const ratio = (a: string, b: string) => {
    const x = lum(a)
    const y = lum(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }

  for (const [name, theme] of [['light', lightTheme], ['dark', darkTheme]] as [string, Theme][]) {
    it(`${name}: whatever stroke and background tokens are chosen, the label is readable on the fill`, () => {
      const te = new TestEditor()
      const bad: string[] = []
      for (const fillColor of COLOR_TOKENS) {
        for (const color of COLOR_TOKENS) {
          const id = te.editor.createShape({ type: 'geo', props: { w: 120, h: 80, text: 'Label', fill: 'solid', fillColor, color } })
          const node = collect(te.editor.getRenderNode(te.editor.getShape(id)!, { isExport: true }))
          const label = node.find((n) => n.type === 'text')
          const fill = node.find((n) => n.type === 'path' && n.fill && n.stroke === 'none')
          if (!label || label.type !== 'text' || !fill || fill.type !== 'path') {
            bad.push(`${fillColor}/${color}: missing node`)
            continue
          }
          const r = ratio(resolveColor(theme, label.fill), resolveColor(theme, fill.fill as string))
          if (r < 3.9) bad.push(`${fillColor} background, ${color} stroke: ${r.toFixed(1)}`)
        }
      }
      expect(bad).toEqual([])
    })
  }

  it('the ink variant is a CSS variable too, and a raw color gets readable ink', () => {
    expect(colorToCss('red/ink')).toBe('var(--cf-c-red-ink)')
    expect(themeToCssVars(lightTheme)['--cf-c-red-ink']).toBeTruthy()
    expect(resolveColor(lightTheme, '#101010/ink')).toBe('#ffffff')
    expect(resolveColor(lightTheme, '#f0f0f0/ink')).toBe('#1d1d1f')
    expect(resolveColor(lightTheme, 'rgb(250, 250, 250)/ink')).toBe('#1d1d1f')
  })

  it('semi tints of rgb() colors are translucent like hex ones', () => {
    expect(resolveColor(lightTheme, 'rgb(255, 0, 0)/semi')).toMatch(/^rgba\(255,\s*0,\s*0,/)
  })
})

describe('freehand strokes with a bad width', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 10, y: 5 },
    { x: 20, y: 0 },
  ]
  it('a zero, negative or NaN size still gives a finite outline', async () => {
    const { getStrokeOutline } = await import('../../src/core/geometry/freehand')
    for (const size of [0, -3, NaN, Infinity]) {
      const o = getStrokeOutline(pts, { size, last: true })
      expect(o.length).toBeGreaterThan(0)
      expect(o.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true)
    }
  })

  it('a stored stroke scale that is negative, zero or NaN is treated as unscaled', () => {
    const t = new TestEditor().editor
    for (const scale of [-2, 0, NaN, Infinity]) {
      const id = t.createShape({ type: 'draw', props: { points: pts, scale, isComplete: true } as never })
      const geo = t.getShapeGeometry(t.getShape(id)!)
      expect(geo.strokeRadius).toBeGreaterThan(0)
      expect(JSON.stringify(t.getRenderNode(t.getShape(id)!))).not.toContain('NaN')
    }
  })
})
