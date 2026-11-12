import type { Editor } from '../editor/Editor'
import type { Geometry } from '../geometry/Geometry'
import type { BoxLike, SelectionHandle } from '../math/box'
import type { VecLike } from '../math/vec'
import type { RenderNode } from '../render/nodes'
import type { ShapeRecord } from '../store/records'
import type { TextStyle } from '../text'

export interface ShapeHandle {
  id: string
  /** vertex: a real point; virtual: creates a point when dragged; bend: curve control. */
  type: 'vertex' | 'virtual' | 'bend' | 'anchor'
  /** Local coordinates. */
  x: number
  y: number
  /** Arrow terminal handles can bind to other shapes. */
  canBind?: boolean
  canSnap?: boolean
}

export interface ResizeInfo {
  handle: SelectionHandle
  /** Scale in the shape's own axes (can be negative = flipped). */
  scaleX: number
  scaleY: number
  initialBounds: BoxLike
  /** Resize was triggered by creation drag. */
  isCreating: boolean
  /** Shift / aspect locked. */
  isUniform: boolean
  /** The shape is one of many being resized. */
  isMulti: boolean
}

export interface HandleDragInfo {
  handle: ShapeHandle
  /** New handle position in shape-local space. */
  point: VecLike
  initial: ShapeRecord
  isShift: boolean
  isCreating: boolean
}

export interface RenderContext {
  isEditing: boolean
  isExport: boolean
  /** Shape is in the eraser's path. */
  isErasing: boolean
}

export interface TextEditInfo {
  /** Local-space box the editor overlay occupies. */
  box: BoxLike
  style: TextStyle
  align: 'start' | 'middle' | 'end'
  /** The shape's own text direction (`auto` = follow the text, then the document). */
  dir?: 'auto' | 'ltr' | 'rtl'
  verticalAlign: 'start' | 'middle' | 'end'
  color: string
  /** The box grows horizontally with text (auto-size text). */
  autoWidth: boolean
  /** Wrap width when not auto-width. */
  wrapWidth?: number
  /** Placeholder shown when empty. */
  placeholder?: string
  /** Background behind the textarea (notes). */
  background?: string
}

export type ShapeUtilConstructor<S extends ShapeRecord = ShapeRecord> = {
  new (editor: Editor): ShapeUtil<S>
  type: string
}

/**
 * Behavior of one shape type. Subclass it (or use `defineShape`) to add your own shapes: geometry
 * drives hit-testing, snapping and bindings; `render` describes how it looks on every renderer.
 */
export abstract class ShapeUtil<S extends ShapeRecord = ShapeRecord> {
  static type: string
  constructor(public editor: Editor) {}

  get type(): string {
    return (this.constructor as ShapeUtilConstructor).type
  }

  abstract getDefaultProps(): S['props']

  /**
   * Props from outside (a peer, a saved file, a paste) made safe for this shape's other methods, which read them as the
   * types they declare. Called once where such a record enters the editor; return `props` itself when nothing needs fixing
   * (render caches key on its identity). The default trusts them; shapes whose methods walk points or lists override it.
   */
  sanitizeProps(props: S['props']): S['props'] {
    return props
  }
  abstract getGeometry(shape: S): Geometry
  abstract render(shape: S, ctx: RenderContext): RenderNode | null

  /** Display name used in layers, menus and screen-reader announcements. */
  getName(shape: S): string {
    return nameFromText(this.getText?.(shape), this.type)
  }

  /** Outline path drawn for hover / selection indicators (local space). */
  getIndicatorPath(shape: S): string | null {
    const geo = this.getGeometry(shape)
    const pts = geo.outlines.length ? geo.outlines : [geo]
    return pts
      .map((g) =>
        g.vertices.length
          ? `M${g.vertices.map((p) => `${round(p.x)},${round(p.y)}`).join('L')}${g.isClosed ? 'Z' : ''}`
          : '',
      )
      .join('')
  }

  canResize(_shape: S): boolean {
    return true
  }
  canRotate(_shape: S): boolean {
    return true
  }
  canBind(_shape: S): boolean {
    return true
  }
  canSnap(_shape: S): boolean {
    return true
  }
  /**
   * Which axes of the shape's own frame are mirrored (a shape that looks different mirrored records it). When it changes,
   * arrows bound to a point of the shape follow that point: their anchor is mirrored with it.
   */
  getFlip(_shape: S): { x: boolean; y: boolean } {
    return { x: false, y: false }
  }
  canEditText(_shape: S): boolean {
    return false
  }
  /** Can other shapes become children (frames). */
  isContainer(_shape: S): boolean {
    return false
  }
  isAspectRatioLocked(_shape: S, _handle?: SelectionHandle): boolean {
    return false
  }
  /** Selection handles this shape doesn't offer when selected alone. */
  getHiddenHandles(_shape: S): SelectionHandle[] {
    return []
  }
  /** Clicking inside a hollow outline selects it (frames say no: their inside is canvas). */
  hitInsideHollow(_shape: S): boolean {
    return true
  }
  /** Hide the bounding box (lines and arrows use their handles instead). */
  hideSelectionBounds(_shape: S): boolean {
    return false
  }
  hideRotateHandle(_shape: S): boolean {
    return false
  }
  /** Hollow shapes are only hit inside when nothing else is hit. */
  isHollow(_shape: S): boolean {
    return false
  }

  /** Extra cache key for renders that depend on more than props (e.g. a loaded asset). */
  getRenderKey?(shape: S): string

  getHandles?(shape: S): ShapeHandle[]
  onHandleDrag?(shape: S, info: HandleDragInfo): Partial<S> | void
  onHandleDragEnd?(shape: S): Partial<S> | void
  /** Called after the user double-clicks a handle (e.g. remove a line vertex). */
  onHandleDoubleClick?(shape: S, handle: ShapeHandle): Partial<S> | void

  getText?(shape: S): string
  /** Returns the patch to apply for new text. */
  setText?(shape: S, text: string): Partial<S>
  getTextEditInfo?(shape: S): TextEditInfo

  /** Default resize: scale `w`/`h` props when present. */
  onResize(shape: S, info: ResizeInfo): Partial<S> {
    const props = shape.props as Record<string, unknown>
    if (typeof props.w === 'number' && typeof props.h === 'number') {
      // A degenerate drag (zero-size start bounds) can hand over a NaN or infinite scale: keep the size then.
      const scaled = (size: number, scale: number) => (Number.isFinite(scale) ? Math.max(1, Math.abs(size * scale)) : size)
      return {
        props: { ...props, w: scaled(props.w as number, info.scaleX), h: scaled(props.h as number, info.scaleY) },
      } as unknown as Partial<S>
    }
    return {}
  }

  /** Hook before a shape is created (normalize props). */
  onBeforeCreate?(shape: S): S
  /** Hook after the user finishes translating it. */
  onTranslateEnd?(initial: S, current: S): Partial<S> | void
  onDoubleClick?(shape: S): Partial<S> | void
  /** Return a different shape record for export (e.g. resolved positions). */
  onExport?(shape: S): S
}

/**
 * A one-line display name from a shape's text: whitespace (newlines included) collapsed, cut at `max` characters
 * without splitting a surrogate pair, `fallback` when nothing visible is left.
 */
export function nameFromText(text: string | undefined, fallback: string, max = 60): string {
  const flat = (text ?? '').slice(0, 4096).replace(/\s+/g, ' ').trim()
  if (!flat) return fallback
  const chars = Array.from(flat)
  return chars.length > max ? chars.slice(0, max).join('') : flat
}

function round(n: number) {
  return Math.round(n * 100) / 100
}
