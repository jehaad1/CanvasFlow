import type { AssetRecord, ShapeRecord } from '../store/records'
import { Geometry, GroupGeometry, rectVertices } from '../geometry/Geometry'
import type { PathCommand } from '../geometry/svgPath'
import { flattenPath, parsePath, serializePath, transformPath } from '../geometry/svgPath'
import { roughnessForLevel, sketchPolyline } from '../geometry/path'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { AlignStyle, DashStyle, DirStyle, FillStyle, SizeStyle, SketchStyle, VerticalAlignStyle } from '../styles'
import { dashArray, LINE_HEIGHT, strokeWidthFor } from '../styles'
import type { RenderContext, ResizeInfo, TextEditInfo } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'
import { fillPaint, labelNode } from './shared'
import { randomSeed } from '../utils/random'
import { isColorToken } from '../theme'

/**
 * A shape described entirely by data (SVG paths in a viewBox + style bindings). Safe to accept from
 * anyone (no code runs), stored inside the document so every collaborator renders it.
 */
export interface ShapeSpecPath {
  /** SVG path data in viewBox units. */
  d: string
  /** "style" = the shape's fill style, "stroke" = stroke color, "none", or a color token/hex. */
  fill?: string
  /** "style" = the shape's stroke color, "none", or a color token/hex. */
  stroke?: string
  /** "style" = from the shape's stroke width; a number = fixed page units. */
  strokeWidth?: 'style' | number
  /** Follow the shape's dash style. */
  dash?: boolean
  opacity?: number
  /** Apply the shape's sloppiness (hand-drawn look) to this path's stroke. */
  sketch?: boolean
}

export interface ShapeSpec {
  /** Stable id, e.g. "acme.server-rack". */
  id: string
  version: number
  name: string
  viewBox: [number, number, number, number]
  paths: ShapeSpecPath[]
  /** Optional hit-test outline (viewBox units). Defaults to the paths themselves. */
  outline?: string
  /** Text label area (viewBox units). */
  label?: { x: number; y: number; w: number; h: number }
  aspectLocked?: boolean
  defaultSize?: { w: number; h: number }
  tags?: string[]
  author?: string
  description?: string
}

export interface SpecProps {
  /** Asset id holding the spec. */
  specId: string
  w: number
  h: number
  color: string
  fillColor: string
  fill: FillStyle
  size: SizeStyle
  dash: DashStyle
  sketch: SketchStyle
  text: string
  font: string
  fontSize: number
  align: AlignStyle
  dir: DirStyle
  verticalAlign: VerticalAlignStyle
  seed: number
}

export type SpecShape = ShapeRecord<SpecProps, 'spec'>

export const SPEC_ASSET_TYPE = 'shape' as const

export function specAssetId(spec: Pick<ShapeSpec, 'id' | 'version'>): string {
  return `asset:spec:${spec.id}@${spec.version}`
}

// ---------------------------------------------------------------------------------------------
// Validation (untrusted input)

// CSS color syntax is case-insensitive; our keywords are not (the renderer compares them exactly).
const SAFE_CSS_COLOR = /^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i
const MAX_PATH_DATA = 300_000
const SAFE_KEYWORD = /^(none|style|stroke|background|text|accent|accent-soft|grid|frame-fill|frame-stroke|frame-label)$/

export function isSafeColor(c: string): boolean {
  const [name, variant] = c.split('/')
  if (isColorToken(name!) && (!variant || /^(solid|semi|note|highlight|text|ink)$/.test(variant))) return true
  return SAFE_KEYWORD.test(c) || SAFE_CSS_COLOR.test(c)
}

export function validateShapeSpec(spec: unknown): { ok: true; spec: ShapeSpec } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const s = spec as ShapeSpec
  if (!s || typeof s !== 'object') return { ok: false, errors: ['spec must be an object'] }
  if (typeof s.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,79}$/i.test(s.id)) errors.push('id must be 2-80 chars: letters, digits, . _ -')
  if (!Number.isInteger(s.version) || s.version < 1) errors.push('version must be a positive integer')
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 80) errors.push('name must be 1-80 chars')
  if (!Array.isArray(s.viewBox) || s.viewBox.length !== 4 || !s.viewBox.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e7) || !(s.viewBox[2] >= 1e-3) || !(s.viewBox[3] >= 1e-3)) errors.push('viewBox must be [x, y, w, h] with positive size, within +-1e7 (and at least 0.001 wide and high)')
  if (!Array.isArray(s.paths) || !s.paths.length || s.paths.length > 200) errors.push('paths must have 1-200 entries')
  let total = 0
  // Past the limit the spec is rejected anyway: do not parse a million paths to say so.
  for (const [i, p] of (Array.isArray(s.paths) ? s.paths.slice(0, 200) : []).entries()) {
    if (typeof p?.d !== 'string') {
      errors.push(`paths[${i}].d must be a string`)
      continue
    }
    total += p.d.length
    // Once the size limit is blown the spec is rejected anyway: do not parse more path data to say so.
    if (total <= MAX_PATH_DATA) {
      try {
        parsePath(p.d)
      } catch (e) {
        errors.push(`paths[${i}].d: ${(e as Error).message}`)
      }
    }
    for (const k of ['fill', 'stroke'] as const) if (p[k] !== undefined && (typeof p[k] !== 'string' || !isSafeColor(p[k]!))) errors.push(`paths[${i}].${k} must be a color token, hex/rgb/hsl, "style", "stroke" or "none"`)
    if (p.strokeWidth !== undefined && p.strokeWidth !== 'style' && !(typeof p.strokeWidth === 'number' && p.strokeWidth >= 0 && p.strokeWidth <= 100)) errors.push(`paths[${i}].strokeWidth invalid`)
    if (p.opacity !== undefined && !(typeof p.opacity === 'number' && p.opacity >= 0 && p.opacity <= 1)) errors.push(`paths[${i}].opacity must be 0-1`)
  }
  if (s.outline !== undefined) {
    if (typeof s.outline !== 'string') errors.push('outline must be a string')
    else {
      total += s.outline.length
      if (total <= MAX_PATH_DATA) {
        try {
          parsePath(s.outline)
        } catch (e) {
          errors.push(`outline: ${(e as Error).message}`)
        }
      }
    }
  }
  if (total > MAX_PATH_DATA) errors.push('path data too large (300 KB max)')
  // A label area is a box in viewBox units: finite, within the same bounds as the viewBox, and not inside out.
  if (s.label != null && !(typeof s.label === 'object' && [s.label.x, s.label.y, s.label.w, s.label.h].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e7) && s.label.w >= 0 && s.label.h >= 0)) errors.push('label must be {x,y,w,h} with a size of zero or more')
  const sizeOk = (n: unknown) => typeof n === 'number' && n > 0 && n < 10000
  if (s.defaultSize != null && !(typeof s.defaultSize === 'object' && sizeOk(s.defaultSize.w) && sizeOk(s.defaultSize.h))) errors.push('defaultSize invalid')
  if (s.tags != null && !(Array.isArray(s.tags) && s.tags.length <= 50 && s.tags.every((t) => typeof t === 'string' && t.length <= 80))) errors.push('tags must be up to 50 strings of 80 chars')
  if (s.author != null && (typeof s.author !== 'string' || s.author.length > 200)) errors.push('author max 200 chars')
  if (s.description != null && (typeof s.description !== 'string' || s.description.length > 2000)) errors.push('description max 2000 chars')
  return errors.length ? { ok: false, errors } : { ok: true, spec: s }
}

// ---------------------------------------------------------------------------------------------

const parsed = new WeakMap<ShapeSpec, { paths: PathCommand[][]; outline: PathCommand[] | null }>()
/** Asset data → the spec it holds once it passed validation (null when it did not). Keyed on the data object. */
const checked = /* @__PURE__ */ new WeakMap<object, ShapeSpec | null>()

function parsedSpec(spec: ShapeSpec) {
  let p = parsed.get(spec)
  if (!p) {
    p = { paths: spec.paths.map((x) => parsePath(x.d)), outline: spec.outline ? parsePath(spec.outline) : null }
    parsed.set(spec, p)
  }
  return p
}

export class SpecShapeUtil extends ShapeUtil<SpecShape> {
  static override type = 'spec'

  getDefaultProps(): SpecProps {
    return {
      specId: '',
      w: 120,
      h: 120,
      color: 'black',
      fillColor: 'auto',
      fill: 'none',
      size: 'm',
      dash: 'solid',
      sketch: 0,
      text: '',
      font: 'hand',
      fontSize: 20,
      align: 'middle',
      dir: 'auto',
      verticalAlign: 'middle',
      seed: randomSeed(),
    }
  }

  getSpec(shape: SpecShape): ShapeSpec | null {
    const a = this.editor.getAsset(shape.props.specId) as AssetRecord | undefined
    const data = a?.props.data
    if (!data || typeof data !== 'object') return null
    // Assets arrive from collaborators and files without passing through installPlugin: check once, then trust.
    let spec = checked.get(data)
    if (spec === undefined) {
      const r = validateShapeSpec(data)
      spec = r.ok ? r.spec : null
      checked.set(data, spec)
    }
    return spec
  }

  override getRenderKey(shape: SpecShape) {
    const a = this.editor.getAsset(shape.props.specId)
    return a ? a.id : 'missing'
  }

  private scaled(shape: SpecShape, spec: ShapeSpec) {
    const [vx, vy, vw, vh] = spec.viewBox
    const sx = shape.props.w / vw
    const sy = shape.props.h / vh
    return { sx, sy, tx: -vx * sx, ty: -vy * sy }
  }

  /** Does this path paint a fill? Mirrors `render`: "style" follows the shape's fill style, which may be none. */
  private paintsFill(shape: SpecShape, sp: ShapeSpecPath): boolean {
    if (!sp.fill || sp.fill === 'none') return false
    return sp.fill === 'style' ? fillPaint(shape.props) !== undefined : true
  }

  /** Half the painted stroke width of this path (0 when it has no stroke), the same width `render` draws. */
  private strokeRadiusOf(shape: SpecShape, sp: ShapeSpecPath): number {
    if (!sp.stroke || sp.stroke === 'none') return 0
    const width = sp.strokeWidth === undefined || sp.strokeWidth === 'style' ? strokeWidthFor(shape.props.size) : sp.strokeWidth
    return width / 2
  }

  labelBox(shape: SpecShape, spec: ShapeSpec | null) {
    const { w, h } = shape.props
    if (!spec?.label) return { x: 8, y: 8, w: Math.max(1, w - 16), h: Math.max(1, h - 16) }
    const t = this.scaled(shape, spec)
    return { x: spec.label.x * t.sx + t.tx, y: spec.label.y * t.sy + t.ty, w: spec.label.w * t.sx, h: spec.label.h * t.sy }
  }

  getGeometry(shape: SpecShape) {
    const spec = this.getSpec(shape)
    const { w, h } = shape.props
    const sw = strokeWidthFor(shape.props.size)
    if (!spec) return new Geometry(rectVertices(w, h), { isClosed: true, isFilled: true })
    const t = this.scaled(shape, spec)
    const p = parsedSpec(spec)
    // Per path, as drawn: a hollow-styled or stroke-less path is not hit where nothing is painted.
    const sources = p.outline
      ? [{ cmds: p.outline, filled: true, radius: sw / 2 }]
      : p.paths.map((cmds, i) => ({ cmds, filled: this.paintsFill(shape, spec.paths[i]!), radius: this.strokeRadiusOf(shape, spec.paths[i]!) }))
    const geos: Geometry[] = []
    for (const src of sources) {
      for (const poly of flattenPath(transformPath(src.cmds, t.sx, t.sy, t.tx, t.ty))) {
        geos.push(new Geometry(poly.points, { isClosed: poly.closed, isFilled: src.filled && poly.closed, strokeRadius: src.radius, bounds: { x: 0, y: 0, w, h } }))
        // SVG fills an open subpath as if it were closed: its inside is painted, so it is hit too (the closing edge is not stroked).
        if (src.filled && !poly.closed && poly.points.length > 2) geos.push(new Geometry(poly.points, { isClosed: true, isFilled: true, strokeRadius: 0, bounds: { x: 0, y: 0, w, h } }))
      }
    }
    if (shape.props.text) {
      const b = this.labelBox(shape, spec)
      geos.push(new Geometry(rectVertices(b.w, b.h, b.x, b.y), { isClosed: true, isFilled: true, isLabel: true }))
    }
    if (!geos.length) return new Geometry(rectVertices(w, h), { isClosed: true, isFilled: true })
    return new GroupGeometry(geos)
  }

  render(shape: SpecShape, ctx: RenderContext): RenderNode {
    const spec = this.getSpec(shape)
    const p = shape.props
    if (!spec) {
      return g([
        { type: 'rect', x: 0, y: 0, w: p.w, h: p.h, r: 6, fill: 'grey/semi', stroke: 'grey', strokeWidth: 1, dash: [4, 4] },
        { type: 'text', x: 0, y: 0, w: p.w, h: p.h, lines: ['Missing shape'], font: 'sans', fontSize: 12, lineHeight: 1.2, align: 'middle', verticalAlign: 'middle', fill: 'grey' },
      ])
    }
    const t = this.scaled(shape, spec)
    const parsedPaths = parsedSpec(spec).paths
    const sw = strokeWidthFor(p.size)
    const roughness = roughnessForLevel(p.sketch)
    const children: RenderNode[] = []
    spec.paths.forEach((sp, i) => {
      const cmds = transformPath(parsedPaths[i]!, t.sx, t.sy, t.tx, t.ty)
      const d = serializePath(cmds)
      const fill = !sp.fill || sp.fill === 'none' ? undefined : sp.fill === 'style' ? fillPaint(p) : sp.fill === 'stroke' ? p.color : sp.fill
      const stroke = !sp.stroke || sp.stroke === 'none' ? undefined : sp.stroke === 'style' ? p.color : sp.stroke
      const width = sp.strokeWidth === undefined || sp.strokeWidth === 'style' ? sw : sp.strokeWidth
      if (fill) children.push({ type: 'path', d, fill, stroke: 'none', opacity: sp.opacity })
      if (stroke) {
        if (sp.sketch && roughness > 0 && p.dash === 'solid') {
          let sd = ''
          for (const poly of flattenPath(cmds)) sd += sketchPolyline(poly.points, poly.closed, { seed: p.seed + i, roughness, strokeWidth: width })
          children.push({ type: 'path', d: sd, fill: 'none', stroke, strokeWidth: width, lineCap: 'round', lineJoin: 'round', opacity: sp.opacity })
        } else {
          children.push({ type: 'path', d, fill: 'none', stroke, strokeWidth: width, lineCap: 'round', lineJoin: 'round', dash: sp.dash ? dashArray(p.dash, width) : undefined, opacity: sp.opacity })
        }
      }
    })
    if (p.text && !ctx.isEditing) {
      const box = this.labelBox(shape, spec)
      const layout = this.editor.measureText(p.text, { font: p.font, fontSize: p.fontSize, lineHeight: LINE_HEIGHT }, box.w)
      children.push(labelNode(layout, box, { ...p, color: p.color }, { dir: this.editor.resolveDirection(p.dir, p.text) }))
    }
    return g(children)
  }

  override isAspectRatioLocked(shape: SpecShape) {
    return !!this.getSpec(shape)?.aspectLocked
  }

  override isHollow(shape: SpecShape) {
    return !this.getSpec(shape)?.paths.some((x) => this.paintsFill(shape, x))
  }

  override onResize(shape: SpecShape, info: ResizeInfo): Partial<SpecShape> {
    return { props: { ...shape.props, w: Math.max(info.isCreating ? 0.01 : 4, Math.abs(shape.props.w * info.scaleX)), h: Math.max(info.isCreating ? 0.01 : 4, Math.abs(shape.props.h * info.scaleY)) } }
  }

  override canEditText() {
    return true
  }
  override getText(shape: SpecShape) {
    return shape.props.text
  }
  override setText(shape: SpecShape, text: string): Partial<SpecShape> {
    return { props: { ...shape.props, text } }
  }
  override getTextEditInfo(shape: SpecShape): TextEditInfo {
    const box = this.labelBox(shape, this.getSpec(shape))
    return {
      box,
      style: { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT },
      align: shape.props.align,
      dir: shape.props.dir,
      verticalAlign: shape.props.verticalAlign,
      color: shape.props.color,
      autoWidth: false,
      wrapWidth: box.w,
    }
  }

  override getName(shape: SpecShape) {
    return shape.props.text || this.getSpec(shape)?.name || 'Shape'
  }
}

// ---------------------------------------------------------------------------------------------
// Unknown shape types (a collaborator's plugin you don't have): keep the data, show a placeholder.

export class UnknownShapeUtil extends ShapeUtil<ShapeRecord> {
  static override type = '__unknown__'
  getDefaultProps() {
    return {}
  }
  private size(shape: ShapeRecord) {
    const p = shape.props as { w?: unknown; h?: unknown }
    const dim = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 100)
    return { w: dim(p.w), h: dim(p.h) }
  }
  getGeometry(shape: ShapeRecord) {
    const { w, h } = this.size(shape)
    return new Geometry(rectVertices(w, h), { isClosed: true, isFilled: true })
  }
  render(shape: ShapeRecord): RenderNode {
    const { w, h } = this.size(shape)
    return g([
      { type: 'rect', x: 0, y: 0, w, h, r: 6, fill: 'grey/semi', stroke: 'grey', strokeWidth: 1, dash: [4, 4] },
      { type: 'text', x: 4, y: 0, w: Math.max(1, w - 8), h, lines: [shape.type], font: 'sans', fontSize: 12, lineHeight: 1.2, align: 'middle', verticalAlign: 'middle', fill: 'grey' },
    ])
  }
  override canResize() {
    return false
  }
  override canRotate() {
    return false
  }
  override getName(shape: ShapeRecord) {
    return `${shape.type} (not installed)`
  }
}
