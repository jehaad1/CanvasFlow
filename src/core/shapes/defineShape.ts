import type { Editor } from '../editor/Editor'
import type { Geometry } from '../geometry/Geometry'
import type { RenderNode } from '../render/nodes'
import type { ShapeRecord } from '../store/records'
import type { RenderContext, ResizeInfo, ShapeUtilConstructor, TextEditInfo } from './ShapeUtil'
import { LINE_HEIGHT } from '../styles'
import { ShapeUtil } from './ShapeUtil'

export interface ShapeDefinition<P extends object> {
  type: string
  props: () => P
  geometry: (shape: ShapeRecord<P>, editor: Editor) => Geometry
  render: (shape: ShapeRecord<P>, ctx: RenderContext & { editor: Editor }) => RenderNode | null
  name?: (shape: ShapeRecord<P>) => string
  onResize?: (shape: ShapeRecord<P>, info: ResizeInfo) => Partial<ShapeRecord<P>>
  canResize?: boolean
  canRotate?: boolean
  canBind?: boolean
  aspectLocked?: boolean
  /** Editable text stored in a prop. */
  textProp?: keyof P & string
}

/**
 * Object-style shape definition for quick custom shapes:
 *
 * ```ts
 * const Star = defineShape({ type: 'badge', props: () => ({ w: 80, h: 80, color: 'blue' }), geometry, render })
 * ```
 */
export function defineShape<P extends object>(def: ShapeDefinition<P>): ShapeUtilConstructor<ShapeRecord<P>> {
  class Defined extends ShapeUtil<ShapeRecord<P>> {
    static override type = def.type
    getDefaultProps() {
      return def.props()
    }
    getGeometry(shape: ShapeRecord<P>) {
      return def.geometry(shape, this.editor)
    }
    render(shape: ShapeRecord<P>, ctx: RenderContext) {
      return def.render(shape, { ...ctx, editor: this.editor })
    }
    override getName(shape: ShapeRecord<P>) {
      return def.name?.(shape) ?? def.type
    }
    override onResize(shape: ShapeRecord<P>, info: ResizeInfo) {
      return def.onResize ? def.onResize(shape, info) : super.onResize(shape, info)
    }
    override canResize() {
      return def.canResize ?? true
    }
    override canRotate() {
      return def.canRotate ?? true
    }
    override canBind() {
      return def.canBind ?? true
    }
    override isAspectRatioLocked() {
      return def.aspectLocked ?? false
    }
    override canEditText() {
      return !!def.textProp
    }
    override getText(shape: ShapeRecord<P>) {
      return def.textProp ? String((shape.props as Record<string, unknown>)[def.textProp] ?? '') : ''
    }
    /**
     * Without this the host closes the text editor the moment it opens, leaving the editor stuck "editing". The
     * overlay covers the shape's bounds and takes `font`, `fontSize`, `color`, `align`, `verticalAlign` and `dir`
     * from the props when the shape has them.
     */
    override getTextEditInfo(shape: ShapeRecord<P>): TextEditInfo {
      const p = shape.props as Record<string, unknown>
      const str = <T extends string>(v: unknown, ok: readonly T[], fallback: T): T => (ok.includes(v as T) ? (v as T) : fallback)
      const LOGICAL = ['start', 'middle', 'end'] as const
      const DIRS = ['auto', 'ltr', 'rtl'] as const
      const box = this.getGeometry(shape).bounds
      return {
        box: { x: box.x, y: box.y, w: box.w, h: box.h },
        style: { font: typeof p.font === 'string' ? p.font : 'sans', fontSize: typeof p.fontSize === 'number' && p.fontSize > 0 ? p.fontSize : 16, lineHeight: LINE_HEIGHT },
        align: str<'start' | 'middle' | 'end'>(p.align, LOGICAL, 'middle'),
        dir: str<'auto' | 'ltr' | 'rtl'>(p.dir, DIRS, 'auto'),
        verticalAlign: str<'start' | 'middle' | 'end'>(p.verticalAlign, LOGICAL, 'middle'),
        color: typeof p.color === 'string' ? p.color : 'black',
        autoWidth: false,
        wrapWidth: box.w,
      }
    }
    override setText(shape: ShapeRecord<P>, text: string) {
      return def.textProp ? ({ props: { ...shape.props, [def.textProp]: text } } as Partial<ShapeRecord<P>>) : {}
    }
  }
  return Defined as unknown as ShapeUtilConstructor<ShapeRecord<P>>
}
