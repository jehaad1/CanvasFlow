import { describe, expect, it } from 'vitest'
import { defineShape, Geometry, nameFromText, rectVertices, polygonNodes, labelNode } from '../../src/core'
import { TestEditor } from './helpers'

describe('shape names', () => {
  it('collapse whitespace, never split a surrogate pair, fall back when blank', () => {
    expect(nameFromText('  \n\t ', 'text')).toBe('text')
    expect(nameFromText('hello\nworld', 'x')).toBe('hello world')
    const long = '😀'.repeat(100)
    const name = nameFromText(long, 'x')
    expect(Array.from(name)).toHaveLength(60)
    expect(name.endsWith('\ud83d')).toBe(false)
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(name)).toBe(false)
  })

  it('text shapes use the same rule', () => {
    const t = new TestEditor().editor
    const id = t.createShape({ type: 'text', props: { text: '   \n ' } })
    expect(t.getShapeUtil(t.getShape(id)!).getName(t.getShape(id)!)).toBe('Text')
  })
})

describe('default resize', () => {
  it('keeps the size when the scale is not finite', () => {
    const t = new TestEditor().editor
    const Box = defineShape({
      type: 'plain-box',
      props: () => ({ w: 100, h: 50 }),
      geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }),
      render: () => null,
    })
    t.registerShapeUtil(Box)
    const id = t.createShape({ type: 'plain-box' })
    const s = t.getShape(id)!
    const patch = t.getShapeUtil(s).onResize(s, { handle: 'bottom_right', scaleX: NaN, scaleY: Infinity, initialBounds: { x: 0, y: 0, w: 0, h: 0 }, isCreating: false, isUniform: false, isMulti: false })
    const props = (patch.props ?? s.props) as { w: number; h: number }
    expect(Number.isFinite(props.w)).toBe(true)
    expect(Number.isFinite(props.h)).toBe(true)
  })
})

describe('fixed-width text', () => {
  it('still wraps when the stored width is zero, so render matches geometry', () => {
    const t = new TestEditor().editor
    const id = t.createShape({ type: 'text', props: { text: 'a long line of text that must wrap', autoSize: false, w: 0 } })
    const s = t.getShape(id)!
    const util = t.getShapeUtil(s)
    const b = util.getGeometry(s).bounds
    const node = util.render(s, { isEditing: false, isExport: false, isErasing: false }) as { lines: string[]; w: number }
    expect(node.lines.length).toBeGreaterThan(1)
    expect(node.w).toBe(b.w)
  })
})

describe('defineShape text editing', () => {
  it('offers edit info so the text editor can open', () => {
    const t = new TestEditor().editor
    const Badge = defineShape({
      type: 'badge-final',
      props: () => ({ w: 80, h: 40, label: '' }),
      geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }),
      render: () => null,
      textProp: 'label',
    })
    t.registerShapeUtil(Badge)
    const id = t.createShape({ type: 'badge-final' })
    const s = t.getShape(id)!
    const info = t.getShapeUtil(s).getTextEditInfo?.(s)
    expect(info?.box).toMatchObject({ w: 80, h: 40 })
    expect(info?.wrapWidth).toBe(80)
  })
})

describe('labelNode', () => {
  it('always states a direction', () => {
    const node = labelNode({ lines: ['a'], w: 5, h: 5 }, { x: 0, y: 0, w: 5, h: 5 }, { font: 'sans', fontSize: 16, align: 'start', color: 'black' }, { dir: undefined })
    expect(node.dir).toBe('auto')
  })
})

describe('rounded polygons with fewer than three points', () => {
  it('sketch the same plain polyline that is filled', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 0 }]
    const draw = (edges: 'round' | 'sharp') => polygonNodes(pts, true, { color: 'black', size: 'm', dash: 'solid', sketch: 2, edges })
    const round = draw('round')[draw('round').length - 1] as { d: string }
    const sharp = draw('sharp')[draw('sharp').length - 1] as { d: string }
    expect(round.d).not.toContain('NaN')
    // No corners to round: both must draw the very same stroke.
    expect(round.d).toBe(sharp.d)
  })
})

describe('svg export scale', () => {
  it('a NaN, zero or negative scale falls back to 1', async () => {
    const { TestEditor } = await import('./helpers')
    const { exportToSvgString } = await import('../../src/core/render/export')
    const e = new TestEditor().editor
    e.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 50 } })
    for (const scale of [Number.NaN, 0, -2, Infinity]) {
      const out = exportToSvgString(e, { scale })!
      expect(out.svg).not.toMatch(/NaN|Infinity/)
      expect(out.width).toBeGreaterThan(0)
      expect(Number.isFinite(out.height)).toBe(true)
    }
  })
})
