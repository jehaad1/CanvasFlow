import type { ShapeRecord } from '../store/records'
import { Geometry, GroupGeometry, ellipseVertices, rectVertices, regularPolygonVertices, sampleQuadratic, sampleCubic, starVertices } from '../geometry/Geometry'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { AlignStyle, DashStyle, DirStyle, EdgeStyle, FillStyle, SizeStyle, SketchStyle, VerticalAlignStyle } from '../styles'
import { LINE_HEIGHT, strokeWidthFor } from '../styles'
import type { RenderContext, ResizeInfo, TextEditInfo } from './ShapeUtil'
import { nameFromText, ShapeUtil } from './ShapeUtil'
import { ellipseNodes, labelNode, LABEL_PADDING, polygonNodes, polygonOutline } from './shared'
import { randomSeed } from '../utils/random'
import { physicalAlign } from '../text'

export type GeoKind =
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'pentagon'
  | 'hexagon'
  | 'octagon'
  | 'star'
  | 'parallelogram'
  | 'trapezoid'
  | 'arrow-right'
  | 'arrow-left'
  | 'arrow-up'
  | 'arrow-down'
  | 'cloud'
  | 'heart'
  | 'check-box'
  | 'x-box'

export const GEO_KINDS: GeoKind[] = [
  'rectangle',
  'ellipse',
  'diamond',
  'triangle',
  'pentagon',
  'hexagon',
  'octagon',
  'star',
  'parallelogram',
  'trapezoid',
  'arrow-right',
  'arrow-left',
  'arrow-up',
  'arrow-down',
  'cloud',
  'heart',
  'check-box',
  'x-box',
]

export interface GeoProps {
  geo: GeoKind
  w: number
  h: number
  color: string
  fillColor: string
  fill: FillStyle
  size: SizeStyle
  dash: DashStyle
  sketch: SketchStyle
  edges: EdgeStyle
  text: string
  font: string
  fontSize: number
  align: AlignStyle
  dir: DirStyle
  verticalAlign: VerticalAlignStyle
  labelColor: string
  seed: number
  /** Mirrored left to right / top to bottom by a flip or by dragging a handle across the opposite edge. Absent = false. */
  flipX?: boolean
  flipY?: boolean
}

export type GeoShape = ShapeRecord<GeoProps, 'geo'>

/** Kinds whose outline changes when mirrored left to right (the rest are symmetric, so a flip is a no-op). */
const ASYMMETRIC_X: ReadonlySet<GeoKind> = /* @__PURE__ */ new Set<GeoKind>(['arrow-left', 'arrow-right', 'parallelogram', 'check-box'])
/** Kinds whose outline changes when mirrored top to bottom. Cloud is treated as symmetric (a lumpy cloud has no up). */
const ASYMMETRIC_Y: ReadonlySet<GeoKind> = /* @__PURE__ */ new Set<GeoKind>([
  'arrow-up',
  'arrow-down',
  'triangle',
  'trapezoid',
  'pentagon',
  'star',
  'heart',
  'parallelogram',
  'check-box',
])

/** The flips that actually change how `kind` looks (flags on symmetric kinds are ignored). */
export function effectiveGeoFlip(kind: GeoKind, p: { flipX?: boolean; flipY?: boolean }): { x: boolean; y: boolean } {
  return { x: !!p.flipX && ASYMMETRIC_X.has(kind), y: !!p.flipY && ASYMMETRIC_Y.has(kind) }
}

/**
 * Outline vertices of a geo kind in a w×h box (ellipse handled separately for rendering). With `flip`, the outline is
 * mirrored inside the box; geometry and render both go through here, so they stay one outline.
 */
export function geoVertices(kind: GeoKind, w: number, h: number, flip?: { flipX?: boolean; flipY?: boolean }): VecLike[] {
  const verts = baseGeoVertices(kind, w, h)
  if (!flip) return verts
  const f = effectiveGeoFlip(kind, flip)
  if (!f.x && !f.y) return verts
  return verts.map((v) => ({ x: f.x ? w - v.x : v.x, y: f.y ? h - v.y : v.y }))
}

function baseGeoVertices(kind: GeoKind, w: number, h: number): VecLike[] {
  switch (kind) {
    case 'rectangle':
    case 'check-box':
    case 'x-box':
      return rectVertices(w, h)
    case 'ellipse':
      return ellipseVertices(w, h)
    case 'diamond':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h / 2 },
        { x: w / 2, y: h },
        { x: 0, y: h / 2 },
      ]
    case 'triangle':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ]
    case 'pentagon':
      return regularPolygonVertices(5, w, h)
    case 'hexagon':
      return regularPolygonVertices(6, w, h, 0)
    case 'octagon':
      return regularPolygonVertices(8, w, h, Math.PI / 8)
    case 'star':
      return starVertices(5, w, h)
    case 'parallelogram': {
      const o = Math.min(w * 0.25, h)
      return [
        { x: o, y: 0 },
        { x: w, y: 0 },
        { x: w - o, y: h },
        { x: 0, y: h },
      ]
    }
    case 'trapezoid': {
      const o = Math.min(w * 0.2, h)
      return [
        { x: o, y: 0 },
        { x: w - o, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ]
    }
    case 'arrow-right':
    case 'arrow-left':
    case 'arrow-up':
    case 'arrow-down': {
      const horizontal = kind === 'arrow-right' || kind === 'arrow-left'
      const L = horizontal ? w : h
      const T = horizontal ? h : w
      const head = Math.min(L * 0.45, T * 0.9)
      const shaft = T * 0.32
      let pts: VecLike[] = [
        { x: 0, y: T / 2 - shaft },
        { x: L - head, y: T / 2 - shaft },
        { x: L - head, y: 0 },
        { x: L, y: T / 2 },
        { x: L - head, y: T },
        { x: L - head, y: T / 2 + shaft },
        { x: 0, y: T / 2 + shaft },
      ]
      if (kind === 'arrow-left') pts = pts.map((p) => ({ x: L - p.x, y: p.y }))
      if (kind === 'arrow-down') pts = pts.map((p) => ({ x: p.y, y: p.x }))
      if (kind === 'arrow-up') pts = pts.map((p) => ({ x: p.y, y: L - p.x }))
      return pts
    }
    case 'cloud':
      return cloudVertices(w, h)
    case 'heart': {
      const top: VecLike = { x: w / 2, y: h * 0.28 }
      const bottom: VecLike = { x: w / 2, y: h }
      const right = sampleCubic(top, { x: w / 2 + w * 0.02, y: -h * 0.12 }, { x: w * 1.14, y: h * 0.18 }, { x: w * 0.9, y: h * 0.58 }, 14)
      const rb = sampleQuadratic({ x: w * 0.9, y: h * 0.58 }, { x: w * 0.72, y: h * 0.8 }, bottom, 8)
      const lb = sampleQuadratic(bottom, { x: w * 0.28, y: h * 0.8 }, { x: w * 0.1, y: h * 0.58 }, 8)
      const left = sampleCubic({ x: w * 0.1, y: h * 0.58 }, { x: -w * 0.14, y: h * 0.18 }, { x: w / 2 - w * 0.02, y: -h * 0.12 }, top, 14)
      return [...right, ...rb.slice(1), ...lb.slice(1), ...left.slice(1, -1)]
    }
    default:
      // A kind from a newer build or a hostile document: a plain box, never an undefined outline.
      return rectVertices(w, h)
  }
}

function cloudVertices(w: number, h: number): VecLike[] {
  const bumps = Math.max(6, Math.min(14, Math.round((w + h) / 60)))
  const base = ellipseVertices(w * 0.82, h * 0.74, w * 0.09, h * 0.13).filter(
    (_, i, arr) => i % Math.max(1, Math.floor(arr.length / bumps)) === 0,
  )
  const c = { x: w / 2, y: h / 2 }
  const out: VecLike[] = []
  for (let i = 0; i < base.length; i++) {
    const a = base[i]!
    const b = base[(i + 1) % base.length]!
    const mid = Vec.med(a, b)
    const outward = Vec.uni(Vec.sub(mid, c))
    const ctrl = Vec.add(mid, Vec.mul(outward, Vec.dist(a, b) * 0.75))
    const seg = sampleQuadratic(a, ctrl, b, 8)
    out.push(...seg.slice(0, -1))
  }
  // Fit exactly in the box.
  const minX = Math.min(...out.map((p) => p.x))
  const minY = Math.min(...out.map((p) => p.y))
  const maxX = Math.max(...out.map((p) => p.x))
  const maxY = Math.max(...out.map((p) => p.y))
  return out.map((p) => ({ x: ((p.x - minX) / (maxX - minX || 1)) * w, y: ((p.y - minY) / (maxY - minY || 1)) * h }))
}

/** Area available to the label inside each geo kind. */
export function geoLabelBox(kind: GeoKind, w: number, h: number, flip?: { flipY?: boolean }) {
  let x = 0
  let y = 0
  let bw = w
  let bh = h
  switch (kind) {
    case 'ellipse':
    case 'cloud':
      x = w * 0.146
      y = h * 0.146
      bw = w * 0.708
      bh = h * 0.708
      break
    case 'diamond':
      x = w / 4
      y = h / 4
      bw = w / 2
      bh = h / 2
      break
    case 'triangle':
      x = w / 4
      y = h / 2
      bw = w / 2
      bh = h / 2
      break
    case 'star':
    case 'pentagon':
      x = w * 0.22
      y = h * 0.3
      bw = w * 0.56
      bh = h * 0.5
      break
  }
  // The label itself never mirrors, but its room does: a triangle turned upside down has its wide part on top.
  if (flip?.flipY && ASYMMETRIC_Y.has(kind)) y = h - y - bh
  return { x: x + LABEL_PADDING / 2, y: y + LABEL_PADDING / 2, w: Math.max(1, bw - LABEL_PADDING), h: Math.max(1, bh - LABEL_PADDING) }
}

/**
 * Color of a geo label. An explicit label color wins. On a solid fill the ink is chosen against that fill: the `text`
 * variant for the shape's own tint (the note shade), `ink` for a picked background (black text on a black background,
 * or light text on a light dark-theme stroke color, would vanish). Otherwise the stroke color.
 */
function labelInk(p: Pick<GeoProps, 'labelColor' | 'fill' | 'fillColor' | 'color'>): string {
  if (p.labelColor && p.labelColor !== 'auto') return p.labelColor
  if (p.fill !== 'solid') return p.color
  return !p.fillColor || p.fillColor === 'auto' ? `${p.color}/text` : `${p.fillColor}/ink`
}

/**
 * Smallest shape height whose label box holds `textH` of text. The box is a fixed fraction of the height (an ellipse's
 * inscribed rectangle is 0.708 of it) minus the padding, so a taller shape is needed than `textH` plus the padding.
 */
function heightForLabel(kind: GeoKind, textH: number): number {
  const frac = (geoLabelBox(kind, 1, 1000).h + LABEL_PADDING) / 1000
  return Math.ceil((textH + LABEL_PADDING) / Math.max(0.05, frac))
}

export class GeoShapeUtil extends ShapeUtil<GeoShape> {
  static override type = 'geo'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): GeoProps {
    return {
      geo: 'rectangle',
      w: 160,
      h: 100,
      color: 'black',
      fillColor: 'auto',
      fill: 'none',
      size: 'm',
      dash: 'solid',
      sketch: 1,
      edges: 'round',
      text: '',
      font: 'hand',
      fontSize: 24,
      align: 'middle',
      dir: 'auto',
      verticalAlign: 'middle',
      labelColor: 'auto',
      seed: randomSeed(),
    }
  }

  override onBeforeCreate(shape: GeoShape): GeoShape {
    return shape.props.seed ? shape : { ...shape, props: { ...shape.props, seed: randomSeed() } }
  }

  getGeometry(shape: GeoShape) {
    const { w, h, geo, fill, text } = shape.props
    // Same outline the renderer draws (rounded corners included).
    const verts = geo === 'ellipse' || geo === 'cloud' || geo === 'heart' ? geoVertices(geo, w, h, shape.props) : polygonOutline(geoVertices(geo, w, h, shape.props), true, shape.props.edges, strokeWidthFor(shape.props.size))
    const body = new Geometry(verts, {
      bounds: { x: 0, y: 0, w, h },
      isClosed: true,
      isFilled: fill !== 'none',
      strokeRadius: strokeWidthFor(shape.props.size) / 2,
    })
    if (!text) return body
    const layout = this.layout(shape)
    const box = geoLabelBox(geo, w, h, shape.props)
    const lw = Math.min(box.w, layout.w + 8)
    const lh = Math.min(box.h, layout.h + 4)
    const side = physicalAlign(shape.props.align, this.editor.resolveDirection(shape.props.dir, shape.props.text))
    const lx = box.x + (side === 'left' ? 0 : side === 'right' ? box.w - lw : (box.w - lw) / 2)
    const ly = box.y + (shape.props.verticalAlign === 'start' ? 0 : shape.props.verticalAlign === 'end' ? box.h - lh : (box.h - lh) / 2)
    const label = new Geometry(rectVertices(lw, lh, lx, ly), { isClosed: true, isFilled: true, isLabel: true })
    return new GroupGeometry([body, label])
  }

  override isHollow(shape: GeoShape) {
    return shape.props.fill === 'none'
  }

  layout(shape: GeoShape) {
    const box = geoLabelBox(shape.props.geo, shape.props.w, shape.props.h, shape.props)
    return this.editor.measureText(shape.props.text, { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT }, box.w)
  }

  render(shape: GeoShape, ctx: RenderContext): RenderNode {
    const p = shape.props
    // Heart and cloud are already sampled curves: no corner rounding on top, so the drawn outline is exactly the
    // geometry (rounding the dense samples would shave them by a sub-pixel the hit-test does not know about).
    const smooth = p.geo === 'heart' || p.geo === 'cloud'
    const body = p.geo === 'ellipse' ? ellipseNodes(p.w, p.h, p) : polygonNodes(geoVertices(p.geo, p.w, p.h, p), true, smooth ? { ...p, edges: 'sharp' } : p)
    const extra: RenderNode[] = []
    const sw = strokeWidthFor(p.size)
    if (p.geo === 'check-box') {
      const s = Math.min(p.w, p.h)
      const f = effectiveGeoFlip(p.geo, p)
      const mx = (x: number) => (f.x ? p.w - x : x)
      const my = (y: number) => (f.y ? p.h - y : y)
      extra.push({
        type: 'path',
        d: `M${mx(p.w / 2 - s * 0.28)},${my(p.h / 2)}L${mx(p.w / 2 - s * 0.06)},${my(p.h / 2 + s * 0.22)}L${mx(p.w / 2 + s * 0.3)},${my(p.h / 2 - s * 0.24)}`,
        stroke: p.color,
        strokeWidth: sw,
        fill: 'none',
        lineCap: 'round',
        lineJoin: 'round',
      })
    } else if (p.geo === 'x-box') {
      const s = Math.min(p.w, p.h) * 0.28
      extra.push({
        type: 'path',
        d: `M${p.w / 2 - s},${p.h / 2 - s}L${p.w / 2 + s},${p.h / 2 + s}M${p.w / 2 + s},${p.h / 2 - s}L${p.w / 2 - s},${p.h / 2 + s}`,
        stroke: p.color,
        strokeWidth: sw,
        fill: 'none',
        lineCap: 'round',
      })
    }
    let label: RenderNode | null = null
    if (p.text && !ctx.isEditing) {
      const layout = this.layout(shape)
      label = labelNode(
        layout,
        geoLabelBox(p.geo, p.w, p.h, p),
        {
          ...p,
          color: labelInk(p),
        },
        { dir: this.editor.resolveDirection(p.dir, p.text) },
      )
    }
    return g([...body, ...extra, label])
  }

  override canEditText() {
    return true
  }

  override getText(shape: GeoShape) {
    return shape.props.text
  }

  override setText(shape: GeoShape, text: string): Partial<GeoShape> {
    const next = { ...shape, props: { ...shape.props, text } }
    // No label: nothing to fit (an empty text still measures one line, which must not grow the shape).
    if (!text) return { props: next.props }
    // Grow to fit the label (never shrink below what the user drew).
    const layout = this.layout(next)
    return { props: { ...next.props, h: Math.max(shape.props.h, heightForLabel(shape.props.geo, layout.h)) } }
  }

  override getTextEditInfo(shape: GeoShape): TextEditInfo {
    const p = shape.props
    return {
      box: geoLabelBox(p.geo, p.w, p.h, p),
      style: { font: p.font, fontSize: p.fontSize, lineHeight: LINE_HEIGHT },
      align: p.align,
      dir: p.dir,
      verticalAlign: p.verticalAlign,
      color: labelInk(p),
      autoWidth: false,
      wrapWidth: geoLabelBox(p.geo, p.w, p.h, p).w,
    }
  }

  override getFlip(shape: GeoShape) {
    return effectiveGeoFlip(shape.props.geo, shape.props)
  }

  override onResize(shape: GeoShape, info: ResizeInfo): Partial<GeoShape> {
    let w = Math.max(info.isCreating ? 0.01 : 1, Math.abs(shape.props.w * info.scaleX))
    let h = Math.max(info.isCreating ? 0.01 : 1, Math.abs(shape.props.h * info.scaleY))
    if (shape.props.text && !info.isCreating) {
      // Keep the label inside: height can't go below the text.
      const next = { ...shape, props: { ...shape.props, w, h } }
      h = Math.max(h, heightForLabel(shape.props.geo, this.layout(next).h))
    }
    const props: GeoProps = { ...shape.props, w, h }
    if (!info.isCreating) {
      // A negative scale mirrors the shape. Creation drags cross their origin freely and must stay upright.
      // Only recorded where the kind looks different mirrored. (The caller merges props over the old ones, so
      // a flip is switched off with `false`, never by deleting the key.)
      if (info.scaleX < 0 && ASYMMETRIC_X.has(props.geo)) props.flipX = !props.flipX
      if (info.scaleY < 0 && ASYMMETRIC_Y.has(props.geo)) props.flipY = !props.flipY
    }
    return { props }
  }

  override getName(shape: GeoShape) {
    return nameFromText(shape.props.text, shape.props.geo.replace('-', ' '))
  }
}
