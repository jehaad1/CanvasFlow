import { own } from './utils/own'
import type { ColorToken, FontToken } from './theme'
import { COLOR_TOKENS } from './theme'

export type SizeStyle = 's' | 'm' | 'l' | 'xl'
export type FillStyle = 'none' | 'semi' | 'solid' | 'hachure' | 'cross-hatch' | 'dots'
export type DashStyle = 'solid' | 'dashed' | 'dotted'
export type SketchStyle = 0 | 1 | 2
export type AlignStyle = 'start' | 'middle' | 'end'
/** Text direction of a shape's text: follow its first strong character, or force one. */
export type DirStyle = 'auto' | 'ltr' | 'rtl'
export type VerticalAlignStyle = 'start' | 'middle' | 'end'
export type EdgeStyle = 'sharp' | 'round'
/** Line ends. The last five are ER-diagram cardinality marks (crow's foot notation). */
export type ArrowheadStyle =
  | 'none'
  | 'arrow'
  | 'triangle'
  | 'triangle-outline'
  | 'dot'
  | 'circle-outline'
  | 'diamond'
  | 'diamond-outline'
  | 'square'
  | 'square-outline'
  | 'bar'
  | 'one'
  | 'many'
  | 'one-or-many'
  | 'zero-or-one'
  | 'zero-or-many'
/** straight = sharp corners through every point, curved = smooth curve through every point, elbow = right angles (arrows only). */
export type ArrowKindStyle = 'straight' | 'curved' | 'elbow'

export const ARROWHEADS: readonly ArrowheadStyle[] = [
  'none',
  'arrow',
  'triangle',
  'triangle-outline',
  'dot',
  'circle-outline',
  'diamond',
  'diamond-outline',
  'square',
  'square-outline',
  'bar',
  'one',
  'many',
  'one-or-many',
  'zero-or-one',
  'zero-or-many',
]

/** Style keys shared by shapes. A shape supports a style when its default props contain the key. */
export interface SharedStyles {
  color: ColorToken | (string & {})
  fillColor: ColorToken | (string & {})
  fill: FillStyle
  size: SizeStyle
  dash: DashStyle
  sketch: SketchStyle
  font: FontToken | (string & {})
  fontSize: number
  align: AlignStyle
  dir: DirStyle
  verticalAlign: VerticalAlignStyle
  edges: EdgeStyle
  arrowheadStart: ArrowheadStyle
  arrowheadEnd: ArrowheadStyle
  arrowKind: ArrowKindStyle
}

export type StyleKey = keyof SharedStyles

export interface StyleDefinition<K extends StyleKey = StyleKey> {
  key: K
  label: string
  values: readonly SharedStyles[K][]
  default: SharedStyles[K]
}

export const STYLE_DEFINITIONS: { [K in StyleKey]: StyleDefinition<K> } = {
  color: { key: 'color', label: 'Stroke', values: COLOR_TOKENS, default: 'black' },
  fillColor: { key: 'fillColor', label: 'Background', values: /* @__PURE__ */ (['auto'] as string[]).concat(COLOR_TOKENS), default: 'auto' },
  fill: { key: 'fill', label: 'Fill', values: ['none', 'semi', 'solid', 'hachure', 'cross-hatch', 'dots'], default: 'none' },
  size: { key: 'size', label: 'Stroke width', values: ['s', 'm', 'l', 'xl'], default: 'm' },
  dash: { key: 'dash', label: 'Stroke style', values: ['solid', 'dashed', 'dotted'], default: 'solid' },
  sketch: { key: 'sketch', label: 'Sloppiness', values: [0, 1, 2], default: 1 },
  font: { key: 'font', label: 'Font', values: ['hand', 'sans', 'serif', 'mono'], default: 'hand' },
  fontSize: { key: 'fontSize', label: 'Font size', values: [16, 24, 36, 56], default: 24 },
  align: { key: 'align', label: 'Text align', values: ['start', 'middle', 'end'], default: 'middle' },
  dir: { key: 'dir', label: 'Text direction', values: ['auto', 'ltr', 'rtl'], default: 'auto' },
  verticalAlign: { key: 'verticalAlign', label: 'Vertical align', values: ['start', 'middle', 'end'], default: 'middle' },
  edges: { key: 'edges', label: 'Edges', values: ['sharp', 'round'], default: 'round' },
  arrowheadStart: {
    key: 'arrowheadStart',
    label: 'Start',
    values: ARROWHEADS,
    default: 'none',
  },
  arrowheadEnd: {
    key: 'arrowheadEnd',
    label: 'End',
    values: ARROWHEADS,
    default: 'arrow',
  },
  arrowKind: { key: 'arrowKind', label: 'Line type', values: ['straight', 'curved', 'elbow'], default: 'straight' },
}

export const STYLE_KEYS = /* @__PURE__ */ Object.keys(STYLE_DEFINITIONS) as StyleKey[]

export function defaultStyles(): SharedStyles {
  const out: Record<string, unknown> = {}
  for (const k of STYLE_KEYS) out[k] = STYLE_DEFINITIONS[k].default
  return out as unknown as SharedStyles
}

export const STROKE_WIDTHS: Record<SizeStyle, number> = { s: 1.5, m: 2.5, l: 4, xl: 7 }
export const DRAW_WIDTHS: Record<SizeStyle, number> = { s: 2.5, m: 4, l: 7, xl: 12 }
export const HIGHLIGHT_WIDTHS: Record<SizeStyle, number> = { s: 10, m: 16, l: 24, xl: 36 }
export const LINE_HEIGHT = 1.3

/** Own-property lookup: a stored `size` of "constructor" must not resolve to something on the prototype. */
function widthFor(table: Record<SizeStyle, number>, size: string, fallback: number): number {
  return own(table, size) ? table[size as SizeStyle] : fallback
}

export function strokeWidthFor(size: SizeStyle | string): number {
  return widthFor(STROKE_WIDTHS, size, 2.5)
}

export function drawWidthFor(size: SizeStyle | string): number {
  return widthFor(DRAW_WIDTHS, size, 4)
}

export function highlightWidthFor(size: SizeStyle | string): number {
  return widthFor(HIGHLIGHT_WIDTHS, size, 16)
}

/** Dash array for a style and width. */
export function dashArray(dash: DashStyle | string, strokeWidth: number): number[] | undefined {
  if (dash === 'dashed') return [strokeWidth * 4, strokeWidth * 3]
  if (dash === 'dotted') return [0.01, strokeWidth * 2.2]
  return undefined
}
