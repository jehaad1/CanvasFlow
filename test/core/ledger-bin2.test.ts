import { describe, expect, it } from 'vitest'
import { defineShape, Geometry, g, path, rectVertices } from '../../src/core'
import { createSpecFromShapes, validatePluginManifest, type PluginManifest } from '../../src/core/plugins'
import { TestEditor } from './helpers'

const base: PluginManifest = { id: 'acme.kit', name: 'Acme kit', version: '1.0.0' }

describe('plugin manifest ids', () => {
  it('accept 80 characters and reject 81, as the message says and as shape spec ids do', () => {
    expect(validatePluginManifest({ ...base, id: 'a'.repeat(80) }).ok).toBe(true)
    const r = validatePluginManifest({ ...base, id: 'a'.repeat(81) })
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toContain('id must be 2-80')
  })

  it('apply the same length rule to library item ids', () => {
    const content = { kind: 'canvasflow/content', version: 1, shapes: [], bindings: [], assets: [] }
    const ok = validatePluginManifest({ ...base, library: [{ id: 'b'.repeat(80), name: 'x', content }] })
    const bad = validatePluginManifest({ ...base, library: [{ id: 'b'.repeat(81), name: 'x', content }] })
    expect(ok.errors.filter((e) => e.includes('.id invalid'))).toEqual([])
    expect(bad.errors.some((e) => e.includes('.id invalid'))).toBe(true)
  })
})

describe('plugin icon', () => {
  it('a non-string icon is reported as such, not as an internal TypeError', () => {
    const r = validatePluginManifest({ ...base, icon: 42 as never })
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toContain('icon')
    expect(r.errors.join(' ')).not.toContain('is not a function')
  })
})

describe('createSpecFromShapes', () => {
  it('flips the sweep of an arc drawn under a mirroring transform', () => {
    const t = new TestEditor().editor
    const Arc = defineShape({
      type: 'mirrored-arc',
      props: () => ({ w: 100, h: 50 }),
      geometry: (s) => new Geometry(rectVertices(s.props.w, s.props.h), { isClosed: true, isFilled: true }),
      render: () => g([path('M0,0A50,50 0 0,1 50,50', { stroke: 'black', strokeWidth: 2 })], { transform: { a: -1, b: 0, c: 0, d: 1, e: 100, f: 0 } }),
    })
    t.registerShapeUtil(Arc)
    const id = t.createShape({ type: 'mirrored-arc' })
    const spec = createSpecFromShapes(t, [id], { id: 'me.arc', name: 'Arc' })
    // The mirrored arc runs from x=100 to x=50 and must curve the other way round (sweep 0).
    expect(spec.paths[0]!.d).toMatch(/A50,50 0 0,0 /)
  })
})
