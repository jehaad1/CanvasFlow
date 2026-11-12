import type { MatLike } from '../math/mat'

/**
 * Renderer-agnostic display list. Colors are tokens ("blue", "blue/semi") or CSS colors; fonts are
 * tokens ("hand") or CSS stacks. The SVG, Canvas2D and React Native renderers all consume this.
 */
export type PatternFill = { pattern: 'hachure' | 'cross-hatch' | 'dots'; color: string; gap?: number }
export type Paint = string | PatternFill

export interface StrokeAttrs {
  fill?: Paint
  stroke?: string
  strokeWidth?: number
  dash?: number[]
  lineCap?: 'butt' | 'round' | 'square'
  lineJoin?: 'miter' | 'round' | 'bevel'
  opacity?: number
  fillRule?: 'nonzero' | 'evenodd'
  /** Optional class for CSS customization in DOM renderers. */
  className?: string
  /** Multiply blending (highlighter). */
  blend?: 'multiply' | 'normal'
}

export interface GroupNode {
  type: 'g'
  children: RenderNode[]
  transform?: MatLike
  opacity?: number
  /** Clip children to this path (local coordinates). */
  clip?: string
  className?: string
}

export interface PathNode extends StrokeAttrs {
  type: 'path'
  d: string
}

export interface RectNode extends StrokeAttrs {
  type: 'rect'
  x: number
  y: number
  w: number
  h: number
  r?: number
}

export interface EllipseNode extends StrokeAttrs {
  type: 'ellipse'
  cx: number
  cy: number
  rx: number
  ry: number
}

export interface TextNode {
  type: 'text'
  /** Layout box (local). */
  x: number
  y: number
  w: number
  h: number
  /** Pre-wrapped lines. */
  lines: string[]
  font: string
  fontSize: number
  lineHeight: number
  fontWeight?: number | string
  align: 'start' | 'middle' | 'end'
  verticalAlign: 'start' | 'middle' | 'end'
  fill: string
  /** Halo behind glyphs (keeps arrow labels readable). */
  halo?: string
  opacity?: number
  dir?: 'auto' | 'ltr' | 'rtl'
  className?: string
}

export interface ImageNode {
  type: 'image'
  href: string
  x: number
  y: number
  w: number
  h: number
  opacity?: number
  /** Rounded corner radius for the image clip. */
  r?: number
}

/** Arbitrary DOM content (DOM hosts only; exported as a placeholder rect). */
export interface HtmlNode {
  type: 'html'
  x: number
  y: number
  w: number
  h: number
  key: string
  mount: (container: unknown) => void | (() => void)
  /** Allow pointer interaction inside (default false: the shape still selects normally). */
  interactive?: boolean
}

export type RenderNode = GroupNode | PathNode | RectNode | EllipseNode | TextNode | ImageNode | HtmlNode

export const g = (children: (RenderNode | null | undefined | false)[], extra: Partial<GroupNode> = {}): GroupNode => ({
  type: 'g',
  children: children.filter(Boolean) as RenderNode[],
  ...extra,
})

export const path = (d: string, attrs: StrokeAttrs = {}): PathNode => ({ type: 'path', d, ...attrs })

/**
 * Can this URL be handed to an `<image>` / `<img>`? Image elements never run script, so app schemes stay usable
 * (`file:` and `content:` on React Native, `asset:`/`tauri:`/`capacitor:` in desktop shells); only script-bearing
 * schemes and non-image data URLs are refused. Browsers ignore tabs, newlines and leading control characters inside
 * a scheme, so those are stripped before looking.
 */
export function isSafeHref(href: unknown): boolean {
  if (typeof href !== 'string') return false
  const h = href.replace(/[\u0000-\u0020]/g, '').toLowerCase()
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(h)?.[1]
  if (!scheme) return true
  if (scheme === 'javascript' || scheme === 'vbscript') return false
  if (scheme === 'data') return h.startsWith('data:image/')
  return true
}
