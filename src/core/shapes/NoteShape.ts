import type { ShapeRecord } from '../store/records'
import { Geometry, roundedRectVertices } from '../geometry/Geometry'
import { g } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { AlignStyle, DirStyle, VerticalAlignStyle } from '../styles'
import { LINE_HEIGHT } from '../styles'
import type { RenderContext, ResizeInfo, TextEditInfo } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'
import { labelNode } from './shared'

export interface NoteProps {
  color: string
  text: string
  font: string
  fontSize: number
  align: AlignStyle
  dir: DirStyle
  verticalAlign: VerticalAlignStyle
  w: number
  h: number
}

export type NoteShape = ShapeRecord<NoteProps, 'note'>

export const NOTE_SIZE = 200
const PAD = 16
const NOTE_RADIUS = 6

export class NoteShapeUtil extends ShapeUtil<NoteShape> {
  static override type = 'note'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): NoteProps {
    return { color: 'yellow', text: '', font: 'hand', fontSize: 24, align: 'middle', dir: 'auto', verticalAlign: 'middle', w: NOTE_SIZE, h: NOTE_SIZE }
  }

  layout(shape: NoteShape) {
    return this.editor.measureText(
      shape.props.text,
      { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT },
      shape.props.w - PAD * 2,
    )
  }

  getGeometry(shape: NoteShape) {
    const { w, h } = shape.props
    // One plain body, not a group of one: callers that ask a geometry whether it is closed and filled (a brush that lies
    // wholly inside the note) read those flags from the geometry itself, and a group reports neither.
    return new Geometry(roundedRectVertices(w, h, NOTE_RADIUS), { isClosed: true, isFilled: true })
  }

  render(shape: NoteShape, ctx: RenderContext): RenderNode {
    const { w, h, color } = shape.props
    const label =
      shape.props.text && !ctx.isEditing
        ? labelNode(this.layout(shape), { x: PAD, y: PAD, w: w - PAD * 2, h: h - PAD * 2 }, { ...shape.props, color: `${color}/text` }, { dir: this.editor.resolveDirection(shape.props.dir, shape.props.text) })
        : null
    return g([
      { type: 'rect', x: 1, y: 3, w, h, r: NOTE_RADIUS, fill: 'rgba(0,0,0,0.10)', stroke: 'none', className: 'cf-note-shadow' },
      { type: 'rect', x: 0, y: 0, w, h, r: NOTE_RADIUS, fill: `${color}/note`, stroke: 'none' },
      label,
    ])
  }

  override canEditText() {
    return true
  }

  override getText(shape: NoteShape) {
    return shape.props.text
  }

  override setText(shape: NoteShape, text: string): Partial<NoteShape> {
    const next = { ...shape, props: { ...shape.props, text } }
    const layout = this.layout(next)
    // Grow to fit, never shrink or snap back to the default: a note the user made smaller stays that size.
    return { props: { ...next.props, h: Math.max(shape.props.h, layout.h + PAD * 2) } }
  }

  override getTextEditInfo(shape: NoteShape): TextEditInfo {
    const p = shape.props
    return {
      box: { x: PAD, y: PAD, w: p.w - PAD * 2, h: p.h - PAD * 2 },
      style: { font: p.font, fontSize: p.fontSize, lineHeight: LINE_HEIGHT },
      align: p.align,
      dir: p.dir,
      verticalAlign: p.verticalAlign,
      color: `${p.color}/text`,
      autoWidth: false,
      wrapWidth: p.w - PAD * 2,
    }
  }

  override onResize(shape: NoteShape, info: ResizeInfo): Partial<NoteShape> {
    const w = Math.max(60, Math.abs(shape.props.w * info.scaleX))
    let h = Math.max(60, Math.abs(shape.props.h * info.scaleY))
    if (shape.props.text) h = Math.max(h, this.layout({ ...shape, props: { ...shape.props, w } }).h + PAD * 2)
    return { props: { ...shape.props, w, h } }
  }

  override getName(shape: NoteShape) {
    return shape.props.text.slice(0, 60) || 'Sticky note'
  }
}
