import { describe, expect, it } from 'vitest'
import { roundedPolygonPath, sampleArcThrough } from '../../src/core'
import { TestEditor } from './helpers'

describe('ledger bin4: geo names', () => {
  it('collapse whitespace and never split a surrogate pair', () => {
    const t = new TestEditor().editor
    const a = t.createShape({ type: 'geo', props: { text: 'line one\nline two' } })
    expect(t.getShapeName(a)).toBe('line one line two')
    const b = t.createShape({ type: 'geo', props: { text: '😀'.repeat(100) } })
    const name = t.getShapeName(b)
    expect(Array.from(name)).toHaveLength(60)
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(name)).toBe(false)
  })

  it('fall back to the kind when the text is blank', () => {
    const t = new TestEditor().editor
    const id = t.createShape({ type: 'geo', props: { geo: 'arrow-right', text: ' \n ' } })
    expect(t.getShapeName(id)).toBe('arrow right')
  })
})

describe('ledger bin4: clearing a label', () => {
  it('does not grow a small shape', () => {
    const t = new TestEditor().editor
    const id = t.createShape({ type: 'geo', props: { geo: 'ellipse', w: 80, h: 20, text: '' } })
    const s = t.getShape(id)!
    const patch = t.getShapeUtil(s).setText!(s, '')
    expect((patch.props as { h: number }).h).toBe(20)
  })
})

describe('ledger bin4: degenerate path inputs', () => {
  it('rounded polygons ignore a NaN radius', () => {
    const d = roundedPolygonPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], NaN, true)
    expect(d).not.toContain('NaN')
  })

  it('an arc through non-finite points degrades to the chord', () => {
    const pts = sampleArcThrough({ x: 0, y: 0 }, { x: NaN, y: 5 }, { x: 10, y: 0 })
    expect(pts.length).toBeGreaterThanOrEqual(2)
  })
})
