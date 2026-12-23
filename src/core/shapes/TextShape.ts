import type { ShapeRecord } from '../store/records'
import { Geometry, rectVertices } from '../geometry/Geometry'
import type { RenderNode } from '../render/nodes'
import type { AlignStyle, DirStyle } from '../styles'
import { LINE_HEIGHT } from '../styles'
import type { RenderContext, ResizeInfo, TextEditInfo } from './ShapeUtil'
import { nameFromText, ShapeUtil } from './ShapeUtil'
import { labelNode } from './shared'
import { physicalAlign } from '../text'
import type { SelectionHandle } from '../math/box'

export interface TextProps {
  text: string
  color: string
  font: string
  fontSize: number
  align: AlignStyle
  dir: DirStyle
  /** Width follows the text. Otherwise text wraps at `w`. */
  autoSize: boolean
  w: number
}

export type TextShape = ShapeRecord<TextProps, 'text'>

export class TextShapeUtil extends ShapeUtil<TextShape> {
  static override type = 'text'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): TextProps {
    return { text: '', color: 'black', font: 'hand', fontSize: 24, align: 'start', dir: 'auto', autoSize: true, w: 8 }
  }

  layout(shape: TextShape) {
    const style = { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT }
    const minW = Math.max(2, shape.props.fontSize * 0.15)
    // Wrap at the width the box really has: a zero or negative `w` would turn wrapping off and spill past the geometry.
    const wrapW = shape.props.autoSize ? undefined : Math.max(minW, shape.props.w)
    const layout = this.editor.measureText(shape.props.text || ' ', style, wrapW)
    return {
      ...layout,
      w: wrapW === undefined ? Math.max(minW, layout.w) : wrapW,
      h: Math.max(layout.h, shape.props.fontSize * LINE_HEIGHT),
    }
  }

  getGeometry(shape: TextShape) {
    const { w, h } = this.layout(shape)
    return new Geometry(rectVertices(w, h), { isClosed: true, isFilled: true })
  }

  render(shape: TextShape, ctx: RenderContext): RenderNode | null {
    if (ctx.isEditing) return null
    const layout = this.layout(shape)
    return labelNode(layout, { x: 0, y: 0, w: layout.w, h: layout.h }, { ...shape.props, verticalAlign: 'start' }, { dir: this.editor.resolveDirection(shape.props.dir, shape.props.text) })
  }

  override canEditText() {
    return true
  }

  override getText(shape: TextShape) {
    return shape.props.text
  }

  /**
   * Where the box sits relative to its anchor: auto-size text keeps the point its alignment names (the left edge
   * for left-aligned text, the middle for centered text, the right edge for right-aligned text, where start and
   * end follow the text's direction) fixed while it grows, so centered text grows both ways instead of drifting.
   */
  private anchorFraction(shape: TextShape): number {
    const side = physicalAlign(shape.props.align, this.editor.resolveDirection(shape.props.dir, shape.props.text))
    return side === 'left' ? 0 : side === 'right' ? 1 : 0.5
  }

  override setText(shape: TextShape, text: string): Partial<TextShape> {
    const next: TextShape = { ...shape, props: { ...shape.props, text } }
    if (!shape.props.autoSize) return { props: next.props }
    // Keep the anchor still: move the box by the difference between where the anchor was and where it would land.
    const shift = this.layout(shape).w * this.anchorFraction(shape) - this.layout(next).w * this.anchorFraction(next)
    if (shift === 0) return { props: next.props }
    const cos = Math.cos(shape.rotation)
    const sin = Math.sin(shape.rotation)
    return { props: next.props, x: shape.x + shift * cos, y: shape.y + shift * sin }
  }

  override getTextEditInfo(shape: TextShape): TextEditInfo {
    const layout = this.layout(shape)
    return {
      box: { x: 0, y: 0, w: layout.w, h: layout.h },
      style: { font: shape.props.font, fontSize: shape.props.fontSize, lineHeight: LINE_HEIGHT },
      align: shape.props.align,
      dir: shape.props.dir,
      verticalAlign: 'start',
      color: shape.props.color,
      autoWidth: shape.props.autoSize,
      wrapWidth: shape.props.autoSize ? undefined : layout.w,
    }
  }

  override isAspectRatioLocked(_shape: TextShape, handle?: SelectionHandle) {
    return !handle || handle.includes('_')
  }

  override getHiddenHandles(): SelectionHandle[] {
    return ['top', 'bottom']
  }

  override onResize(shape: TextShape, info: ResizeInfo): Partial<TextShape> {
    const corner = info.handle.includes('_')
    if (!corner) {
      // Side handles change the wrap width. A flip, or a drag along the other axis (bottom handle of a group), leaves the
      // width alone: it must not freeze auto-size text at its current width.
      if (Math.abs(Math.abs(info.scaleX) - 1) < 1e-9) return {}
      const current = this.layout(shape).w
      return { props: { ...shape.props, autoSize: false, w: Math.max(shape.props.fontSize * 0.6, Math.abs(current * info.scaleX)) } }
    }
    const s = Math.abs(info.scaleX)
    return {
      props: {
        ...shape.props,
        fontSize: Math.max(4, Math.round(shape.props.fontSize * s * 10) / 10),
        w: shape.props.autoSize ? shape.props.w : Math.max(4, shape.props.w * s),
      },
    }
  }

  override onDoubleClick(): undefined {
    return undefined
  }

  override getName(shape: TextShape) {
    return nameFromText(shape.props.text, 'Text')
  }
}
