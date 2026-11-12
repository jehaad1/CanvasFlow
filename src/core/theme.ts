/**
 * Color and font tokens. Shapes store tokens ("blue"), renderers resolve them per theme, so switching
 * light/dark never rewrites the document. Raw CSS colors ("#ff00aa") are also accepted everywhere.
 */
export type ColorToken =
  | 'black'
  | 'grey'
  | 'white'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'blue'
  | 'violet'
  | 'pink'
  | 'brown'

/** `ink` is not stored in a theme: it is whichever of dark and white reads best on the color's `solid`. */
export type ColorVariant = 'solid' | 'semi' | 'note' | 'highlight' | 'text' | 'ink'

export interface ThemeColor {
  solid: string
  semi: string
  note: string
  highlight: string
  /** Readable text on the note background. */
  text: string
}

export interface Theme {
  id: 'light' | 'dark' | (string & {})
  background: string
  text: string
  /** Selection / accent color. */
  accent: string
  accentSoft: string
  grid: string
  frame: { fill: string; stroke: string; label: string }
  colors: Record<ColorToken, ThemeColor>
}

export const COLOR_TOKENS: ColorToken[] = [
  'black',
  'grey',
  'white',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
  'brown',
]

export const lightTheme: Theme = {
  id: 'light',
  background: '#f9fafb',
  text: '#1d1d1f',
  accent: '#40897e',
  accentSoft: 'rgba(64,137,126,0.12)',
  grid: 'rgba(29,29,31,0.16)',
  frame: { fill: '#ffffff', stroke: 'rgba(29,29,31,0.18)', label: 'rgba(29,29,31,0.6)' },
  colors: {
    black: { solid: '#1d1d1f', semi: '#e8e8ea', note: '#fcfcfc', highlight: '#c8c8cc', text: '#1d1d1f' },
    grey: { solid: '#8a8f98', semi: '#eceef1', note: '#e3e5e8', highlight: '#d7dbe0', text: '#1d1d1f' },
    white: { solid: '#ffffff', semi: '#f5f5f5', note: '#ffffff', highlight: '#ffffff', text: '#1d1d1f' },
    red: { solid: '#e03131', semi: '#fde8e8', note: '#ffc9c9', highlight: '#ff9b9b', text: '#3b0d0d' },
    orange: { solid: '#f76707', semi: '#fff0e1', note: '#ffd8a8', highlight: '#ffbe7a', text: '#3b1a04' },
    yellow: { solid: '#f2b705', semi: '#fff8d6', note: '#ffec99', highlight: '#fff35c', text: '#3a2f00' },
    green: { solid: '#2f9e44', semi: '#e3f6e7', note: '#b2f2bb', highlight: '#9ff2a4', text: '#0b2e12' },
    teal: { solid: '#0c8599', semi: '#ddf4f6', note: '#99e9f2', highlight: '#8eeaf5', text: '#04262c' },
    blue: { solid: '#1c7ed6', semi: '#e2effc', note: '#a5d8ff', highlight: '#9ccbff', text: '#071f3a' },
    violet: { solid: '#7048e8', semi: '#ece6fd', note: '#d0bfff', highlight: '#cdb6ff', text: '#1c0f45' },
    pink: { solid: '#d6336c', semi: '#fce4ec', note: '#fcc2d7', highlight: '#ffa8cd', text: '#3b0b1d' },
    brown: { solid: '#8b5a2b', semi: '#f3e9df', note: '#e6ccb2', highlight: '#e3c39b', text: '#2b1a0a' },
  },
}

export const darkTheme: Theme = {
  id: 'dark',
  background: '#131416',
  text: '#ececee',
  accent: '#78baac',
  accentSoft: 'rgba(120,186,172,0.16)',
  grid: 'rgba(236,236,238,0.14)',
  frame: { fill: '#1c1d20', stroke: 'rgba(236,236,238,0.2)', label: 'rgba(236,236,238,0.6)' },
  colors: {
    black: { solid: '#ececee', semi: '#2a2b2f', note: '#3a3b40', highlight: '#5d5f66', text: '#f4f4f5' },
    grey: { solid: '#9aa0a8', semi: '#2a2c30', note: '#4a4d53', highlight: '#6d7179', text: '#f4f4f5' },
    white: { solid: '#ffffff', semi: '#2f3034', note: '#e9e9ea', highlight: '#ffffff', text: '#1d1d1f' },
    red: { solid: '#ff6b6b', semi: '#3a1f21', note: '#7a2e30', highlight: '#a33c3c', text: '#ffe3e3' },
    orange: { solid: '#ff922b', semi: '#3a2716', note: '#7c4314', highlight: '#a85b1c', text: '#fff0e1' },
    yellow: { solid: '#fcc419', semi: '#3a3214', note: '#76621a', highlight: '#a68c1c', text: '#fff9db' },
    green: { solid: '#51cf66', semi: '#1d3323', note: '#2b6236', highlight: '#3b8a4a', text: '#ebfbee' },
    teal: { solid: '#3bc9db', semi: '#163238', note: '#1d5f69', highlight: '#25808d', text: '#e3fafc' },
    blue: { solid: '#4dabf7', semi: '#172c40', note: '#1f4f7a', highlight: '#2b6aa3', text: '#e7f5ff' },
    violet: { solid: '#9775fa', semi: '#272042', note: '#4a3a8a', highlight: '#5f4bb3', text: '#f3f0ff' },
    pink: { solid: '#f06595', semi: '#3a1d29', note: '#7a2e4b', highlight: '#a33d64', text: '#fff0f6' },
    brown: { solid: '#c08a5b', semi: '#33261c', note: '#5e4430', highlight: '#7d5a3e', text: '#f8f0e8' },
  },
}

export type FontToken = 'hand' | 'sans' | 'serif' | 'mono'

export const FONT_STACKS: Record<FontToken, string> = {
  hand: '"Virgil", "Excalifont", "Caveat", "Comic Neue", "Bradley Hand", "Segoe Print", "Chalkboard SE", cursive',
  sans: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Arabic", sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", Georgia, "Noto Serif", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
}

export function isColorToken(c: string): c is ColorToken {
  return (COLOR_TOKENS as string[]).includes(c)
}

const VARIANTS: readonly string[] = ['solid', 'semi', 'note', 'highlight', 'text', 'ink']
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` and plain `rgb(r, g, b)` / `rgba(...)` → [r, g, b], or null for any other color syntax. */
function parseHex(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c)
  if (!m) {
    const f = /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)\s*(?:[,/][^)]*)?\)$/i.exec(c)
    if (!f) return null
    const ch = (v: string) => Math.min(255, Math.round(Number(v)))
    return [ch(f[1]!), ch(f[2]!), ch(f[3]!)]
  }
  let h = m[1]!
  if (h.length <= 4) h = h.replace(/./g, '$&$&')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

const INK_DARK = '#1d1d1f'
const INK_LIGHT = '#ffffff'

/** WCAG relative luminance of an sRGB triple. */
function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** Dark or white, whichever has more contrast against `rgb` (text on a solid fill). */
function inkOn(rgb: [number, number, number]): string {
  const l = luminance(rgb) + 0.05
  const againstDark = l / (luminance([0x1d, 0x1d, 0x1f]) + 0.05)
  const againstWhite = 1.05 / l
  return againstDark >= againstWhite ? INK_DARK : INK_LIGHT
}

/**
 * A raw CSS color asked for as a style variant ("#ff00aa/semi"). Variants only exist for tokens, so a raw color
 * keeps its own value; the two that matter get a sensible stand-in: a light tint for `semi` and readable ink for `text`.
 */
function rawVariant(base: string, variant: string, fallbackText: string): string {
  const rgb = parseHex(base)
  if (!rgb) return variant === 'text' || variant === 'ink' ? fallbackText : base
  if (variant === 'semi') return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.14)`
  if (variant === 'text') return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 > 140 ? '#1d1d1f' : '#ffffff'
  if (variant === 'ink') return inkOn(rgb)
  return base
}

function tokenInk(solid: string, fallback: string): string {
  const rgb = parseHex(solid)
  return rgb ? inkOn(rgb) : fallback
}

/** `"blue"` or `"blue/semi"` → concrete color for a theme. Raw CSS passes through. */
export function resolveColor(theme: Theme, value: string | undefined | null): string {
  if (!value || value === 'none' || value === 'transparent') return 'none'
  // A color out of a document is whatever its author wrote: a number or an object is not a color.
  if (typeof value !== 'string') return theme.text
  const [name, variant] = value.split('/') as [string, string | undefined]
  switch (name) {
    case 'background':
      return theme.background
    case 'text':
      return theme.text
    case 'accent':
      return theme.accent
    case 'accent-soft':
      return theme.accentSoft
    case 'grid':
      return theme.grid
    case 'frame-fill':
      return theme.frame.fill
    case 'frame-stroke':
      return theme.frame.stroke
    case 'frame-label':
      return theme.frame.label
  }
  if (isColorToken(name)) {
    const c = theme.colors[name]
    if (variant === 'ink') return tokenInk(c.solid, theme.text)
    return variant && has(c, variant) ? c[variant as keyof ThemeColor] : c.solid
  }
  const i = value.lastIndexOf('/')
  if (i > 0 && VARIANTS.includes(value.slice(i + 1))) return isRawColor(value.slice(0, i)) ? rawVariant(value.slice(0, i), value.slice(i + 1), theme.text) : theme.text
  // Documents are untrusted: a raw value must be a plain CSS color, never url(), var() or markup.
  return isRawColor(value) ? value : theme.text
}

const RAW_COLOR = /^(#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([\w\s.,%/+-]*\))$/i

function isRawColor(value: string): boolean {
  return value.length <= 64 && RAW_COLOR.test(value)
}

export function resolveFont(value: string): string {
  return has(FONT_STACKS, value) ? FONT_STACKS[value as FontToken] : value
}

/** CSS custom properties for a theme (the SVG renderer references these, so theme switches are free). */
export function themeToCssVars(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {
    '--cf-background': theme.background,
    '--cf-text': theme.text,
    '--cf-accent': theme.accent,
    '--cf-accent-soft': theme.accentSoft,
    '--cf-grid': theme.grid,
    '--cf-frame-fill': theme.frame.fill,
    '--cf-frame-stroke': theme.frame.stroke,
    '--cf-frame-label': theme.frame.label,
  }
  for (const t of COLOR_TOKENS) {
    const c = theme.colors[t]
    vars[`--cf-c-${t}`] = c.solid
    vars[`--cf-c-${t}-semi`] = c.semi
    vars[`--cf-c-${t}-note`] = c.note
    vars[`--cf-c-${t}-highlight`] = c.highlight
    vars[`--cf-c-${t}-text`] = c.text
    vars[`--cf-c-${t}-ink`] = tokenInk(c.solid, theme.text)
  }
  for (const [k, v] of Object.entries(FONT_STACKS)) vars[`--cf-font-${k}`] = v
  return vars
}

const SPECIAL_TOKENS = new Set(['background', 'text', 'accent', 'accent-soft', 'grid', 'frame-fill', 'frame-stroke', 'frame-label'])

/** Color value → CSS (token → custom property). */
export function colorToCss(value: string | undefined | null): string {
  if (!value || value === 'none' || value === 'transparent') return 'none'
  if (typeof value !== 'string') return 'var(--cf-text)'
  const [name, variant] = value.split('/')
  if (SPECIAL_TOKENS.has(name!)) return `var(--cf-${name})`
  if (isColorToken(name!)) return `var(--cf-c-${name}${variant && variant !== 'solid' && VARIANTS.includes(variant) ? `-${variant}` : ''})`
  const i = value.lastIndexOf('/')
  if (i > 0 && VARIANTS.includes(value.slice(i + 1))) return isRawColor(value.slice(0, i)) ? rawVariant(value.slice(0, i), value.slice(i + 1), 'var(--cf-text)') : 'var(--cf-text)'
  return isRawColor(value) ? value : 'var(--cf-text)'
}

export function fontToCss(value: string): string {
  return has(FONT_STACKS, value) ? `var(--cf-font-${value})` : value
}
