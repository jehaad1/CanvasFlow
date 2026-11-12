import { describe, expect, it } from 'vitest'
import { TestEditor } from './helpers'
import { parsePath, serializePath, transformPath, flattenPath } from '../../src/core/geometry/svgPath'
import { createSpecFromShapes, getCatalog, installPlugin, placeSpec, specToolId, validatePluginManifest, type PluginManifest } from '../../src/core/plugins'
import { validateShapeSpec, type ShapeSpec } from '../../src/core/shapes/SpecShape'
import { exportToSvgString } from '../../src/core/render/export'
import type { ShapeRecord } from '../../src/core/store/records'

const cloud: ShapeSpec = {
  id: 'acme.badge',
  version: 1,
  name: 'Badge',
  viewBox: [0, 0, 100, 100],
  paths: [{ d: 'M50 5 L95 50 L50 95 L5 50 Z', fill: 'style', stroke: 'style', sketch: true }],
  label: { x: 25, y: 35, w: 50, h: 30 },
  tags: ['shape'],
}

const manifest: PluginManifest = { id: 'acme.kit', name: 'Acme kit', version: '1.0.0', shapes: [cloud] }

describe('svg path', () => {
  it('parses relative/shorthand commands to absolute', () => {
    const cmds = parsePath('m10 10 h20 v20 l-20 0 z s 5 5 10 10 t 5 5 a5 5 0 0 1 10 0')
    expect(cmds[0]).toEqual({ c: 'M', x: 10, y: 10 })
    expect(cmds[1]).toEqual({ c: 'L', x: 30, y: 10 })
    expect(cmds[2]).toEqual({ c: 'L', x: 30, y: 30 })
    expect(serializePath(cmds)).toContain('A5,5')
  })
  it('rejects garbage', () => {
    expect(() => parsePath('M 1')).toThrow()
  })
  it('scales and flattens', () => {
    const t = transformPath(parsePath('M0 0 L10 0 L10 10 Z'), 2, 3)
    expect(serializePath(t)).toBe('M0,0L20,0L20,30Z')
    const f = flattenPath(parsePath('M0 0 A10 10 0 0 1 20 0'))
    expect(f[0]!.points.length).toBeGreaterThan(8)
  })
})

describe('plugins', () => {
  it('validates specs and manifests strictly', () => {
    expect(validateShapeSpec(cloud).ok).toBe(true)
    expect(validateShapeSpec({ ...cloud, paths: [{ d: 'M0 0 L1', fill: 'url(https://evil)' }] }).ok).toBe(false)
    expect(validatePluginManifest({ ...manifest, version: 'one' }).ok).toBe(false)
    expect(validatePluginManifest(manifest).ok).toBe(true)
  })

  it('installs a tool, places shapes, hit-tests the real outline, survives uninstall', () => {
    const t = new TestEditor()
    const off = installPlugin(t.editor, manifest)
    expect(getCatalog(t.editor).shapes.has('acme.badge')).toBe(true)
    t.editor.setTool(specToolId('acme.badge'))
    t.drag([100, 100], [300, 300])
    const s = t.editor.getCurrentPageShapes()[0]!
    expect(s.type).toBe('spec')
    expect(s.props.w).toBeCloseTo(200, 0)
    // Diamond: corner of the box is outside, center inside.
    t.editor.selectNone()
    t.click(115, 115)
    expect(t.editor.getSelectedIds()).toEqual([])
    t.click(200, 200)
    expect(t.editor.getSelectedIds()).toEqual([s.id])
    // Spec lives in the document → exports & other clients render it without the plugin.
    off()
    expect(t.editor.root.children![specToolId('acme.badge')]).toBeUndefined()
    const svg = exportToSvgString(t.editor)!.svg
    expect(svg).not.toContain('Missing shape')
    const t2 = new TestEditor({ snapshot: JSON.parse(JSON.stringify(t.editor.getSnapshot())) })
    expect(t2.editor.getRenderNode(t2.editor.getCurrentPageShapes()[0]!)).toBeTruthy()
  })

  it('places from catalog at a point and recolors via styles', () => {
    const t = new TestEditor()
    installPlugin(t.editor, manifest)
    const id = placeSpec(t.editor, 'acme.badge', { x: 500, y: 500 })!
    t.editor.setStyle('color', 'red')
    expect(t.editor.getShape(id)!.props.color).toBe('red')
    expect(JSON.stringify(t.editor.getRenderNode(t.editor.getShape(id)!))).toContain('red')
  })

  it('creates a spec from drawn shapes', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 100, 50, { color: 'blue' })
    const b = t.editor.createShape({ type: 'geo', x: 120, y: 0, props: { geo: 'ellipse', w: 50, h: 50, color: 'blue' } })
    const spec = createSpecFromShapes(t.editor, [a, b], { id: 'me.logo', name: 'Logo', bindColors: true })
    expect(spec.viewBox[2]).toBeGreaterThan(160)
    expect(spec.paths.some((p) => p.stroke === 'style')).toBe(true)
  })

  it('keeps unknown shape types instead of dropping them', () => {
    const t = new TestEditor()
    const snap = t.editor.getSnapshot()
    snap.records.push({ id: 'shape:x', typeName: 'shape', type: 'someone-elses-plugin', pageId: t.editor.currentPageId, parentId: t.editor.currentPageId, index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 40, h: 40 }, meta: {} } as ShapeRecord)
    const t2 = new TestEditor({ snapshot: snap })
    expect(t2.editor.getCurrentPageShapes()).toHaveLength(1)
    expect(t2.editor.getShapeName('shape:x')).toContain('not installed')
  })
})
