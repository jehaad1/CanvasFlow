import { resolveFont } from './theme'

export interface TextStyle {
  font: string
  fontSize: number
  lineHeight: number
  fontWeight?: number | string
}

/** Hosts provide real glyph widths (canvas measureText on the web, native on RN). */
export interface TextMeasurer {
  width(text: string, cssFont: string): number
}

export interface TextLayout {
  lines: string[]
  w: number
  h: number
}

export function cssFont(style: TextStyle): string {
  return `${style.fontWeight ?? 400} ${style.fontSize}px ${resolveFont(style.font)}`
}

/** Characters that add no width of their own: joiners, variation selectors, combining marks, tag characters. */
function isZeroWidth(c: number): boolean {
  return (
    c === 0x200d ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0xfe00 && c <= 0xfe0f) ||
    (c >= 0x300 && c <= 0x36f) ||
    (c >= 0x483 && c <= 0x489) ||
    (c >= 0x591 && c <= 0x5bd) ||
    (c >= 0x610 && c <= 0x61a) ||
    (c >= 0x64b && c <= 0x65f) ||
    c === 0x670 ||
    (c >= 0x6d6 && c <= 0x6ed) ||
    (c >= 0x1ab0 && c <= 0x1aff) ||
    (c >= 0x1dc0 && c <= 0x1dff) ||
    (c >= 0x20d0 && c <= 0x20ff) ||
    (c >= 0xfe20 && c <= 0xfe2f) ||
    (c >= 0x1f3fb && c <= 0x1f3ff) ||
    (c >= 0xe0020 && c <= 0xe007f)
  )
}

type SegmenterCtor = new (locale?: string, o?: { granularity: 'grapheme' }) => { segment(s: string): Iterable<{ segment: string }> }
const NEEDS_SEGMENTS = /[\u0300-\uffff]|[\ud800-\udfff]/
let segmenter: { ctor: SegmenterCtor; inst: InstanceType<SegmenterCtor> } | undefined

/**
 * User-perceived characters of `text` (a base with its combining marks, an emoji sequence, a flag). Uses
 * `Intl.Segmenter` where the host has it, otherwise joins code points by hand. Never splits one apart.
 */
export function splitGraphemes(text: string): string[] {
  // Nothing below U+0300 combines with anything, so plain Latin text needs no segmentation.
  if (!NEEDS_SEGMENTS.test(text)) return text.split('')
  const Seg = (globalThis as { Intl?: { Segmenter?: SegmenterCtor } }).Intl?.Segmenter
  if (Seg) {
    if (segmenter?.ctor !== Seg) segmenter = { ctor: Seg, inst: new Seg(undefined, { granularity: 'grapheme' }) }
    const out: string[] = []
    for (const part of segmenter.inst.segment(text)) out.push(part.segment)
    return out
  }
  const out: string[] = []
  let joinNext = false
  let regional = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    const isRegional = c >= 0x1f1e6 && c <= 0x1f1ff
    // A mark, a joiner, or what follows a joiner belongs to the previous character; regional indicators pair up into flags.
    if (out.length && (joinNext || isZeroWidth(c) || (isRegional && regional === 1))) out[out.length - 1] += ch
    else out.push(ch)
    joinNext = c === 0x200d
    regional = isRegional ? (regional === 1 ? 0 : 1) : 0
  }
  return out
}

/** Fallback measurer for headless environments: approximate average glyph widths. */
export const approximateMeasurer: TextMeasurer = {
  width(text, font) {
    const m = /(\d+(?:\.\d+)?)px/.exec(font)
    const size = m ? parseFloat(m[1]!) : 16
    const factor = /cursive|Virgil|Caveat/.test(font) ? 0.6 : /mono/i.test(font) ? 0.6 : 0.52
    let w = 0
    for (const g of splitGraphemes(text)) {
      const c = g.codePointAt(0)!
      if (isZeroWidth(c)) continue
      // CJK and emoji are a full em wide (a sequence is one glyph); the other weights are fractions of an average letter.
      w += c > 0x2e80 ? 1 / factor : g === ' ' ? 0.3 / factor : g === 'i' || g === 'l' || g === '.' ? 0.5 : 1
    }
    return w * size * factor
  },
}

/** Longest text a `CachedMeasurer` keeps. */
const MAX_CACHED_CHARS = 2000

/** Bounded cache in front of a measurer (text layout runs on every geometry computation). */
export class CachedMeasurer implements TextMeasurer {
  /** Widths by font, then text: a key made of both would be built, hashed and kept once more for every text. */
  private cache = new Map<string, Map<string, number>>()
  private size = 0
  constructor(
    private inner: TextMeasurer,
    private max = 5000,
  ) {}
  width(text: string, font: string): number {
    // The entry cap counts entries, not bytes: a megabyte paragraph kept as a key (5000 of them) is gigabytes. Layout of long text
    // measures it in short pieces, so only a whole unwrapped paragraph reaches this, once per layout.
    if (text.length > MAX_CACHED_CHARS) return this.inner.width(text, font)
    let widths = this.cache.get(font)
    const hit = widths?.get(text)
    if (hit !== undefined) return hit
    const w = this.inner.width(text, font)
    // Full: start over. (Dropping only the oldest keeps nothing useful either once a document needs more than fits.)
    if (this.size++ >= this.max) this.clear()
    if (!this.size || !widths) this.cache.set(font, (widths = new Map()))
    widths.set(text, w)
    return w
  }
  clear() {
    this.cache.clear()
    this.size = 0
  }
}

/** A paragraph longer than this is wrapped by adding up piece widths, not re-measuring the growing line. */
const EXACT_LAYOUT_CHARS = 4000

/**
 * Greedy word wrap. Keeps explicit newlines, breaks words longer than the width by character, and
 * keeps whitespace so caret positions match the editor overlay.
 */
export function layoutText(text: string, style: TextStyle, measurer: TextMeasurer, maxWidth?: number): TextLayout {
  const font = cssFont(style)
  const lineH = style.fontSize * style.lineHeight
  const paragraphs = text.split(/\r\n?|\n/)
  const lines: string[] = []
  let widest = 0
  const measure = (s: string) => measurer.width(s, font)

  for (const para of paragraphs) {
    // No usable width (none, zero, negative, NaN) or one nothing can exceed: no wrapping.
    if (maxWidth === undefined || !(maxWidth > 0) || maxWidth === Infinity) {
      lines.push(para)
      widest = Math.max(widest, measure(para))
      continue
    }
    if (para === '') {
      lines.push('')
      continue
    }
    const tokens = para.match(/\s+|[^\s]+/g) ?? ['']
    // Measuring the whole candidate line for every word is quadratic in the paragraph, which a hostile megabyte of text turns
    // into minutes. Past EXACT_LAYOUT_CHARS the widths of the pieces are added up instead (the same up to kerning).
    const exact = para.length <= EXACT_LAYOUT_CHARS
    let line = ''
    let acc = 0 // widths added up, `line` with its trailing whitespace (not exact mode)
    let trim = 0 // the same without the trailing whitespace
    const breakLong = (word: string) => {
      let chunk = ''
      let w = 0
      for (const ch of splitGraphemes(word)) {
        const cw = exact ? measure(chunk + ch) : w + measure(ch)
        if (cw > maxWidth && chunk) {
          lines.push(chunk)
          widest = Math.max(widest, w)
          chunk = ch
          w = exact ? measure(ch) : cw - w
        } else {
          chunk += ch
          w = cw
        }
      }
      line = chunk
      acc = trim = w
    }
    for (const tok of tokens) {
      const blank = /^\s+$/.test(tok)
      const wTok = exact ? 0 : measure(tok)
      const candidate = line + tok
      const candW = exact ? measure(candidate.trimEnd()) : blank ? trim : acc + wTok
      if (candW <= maxWidth || line === '') {
        if (line === '' && (exact ? measure(tok) : wTok) > maxWidth && !blank) {
          // Break a long word by characters.
          breakLong(tok)
        } else {
          line = candidate
          acc += wTok
          if (!blank) trim = acc
        }
      } else {
        lines.push(line.trimEnd())
        widest = Math.max(widest, exact ? measure(line.trimEnd()) : trim)
        line = blank ? '' : tok
        acc = trim = blank ? 0 : wTok
        if ((exact ? measure(line) : acc) > maxWidth) breakLong(line)
      }
    }
    lines.push(line)
    widest = Math.max(widest, exact ? measure(line.trimEnd()) : trim)
  }
  return { lines, w: Math.ceil(widest), h: Math.ceil(lines.length * lineH) }
}

// Strong right-to-left letters: Hebrew, Arabic and its relatives, the presentation forms and the right-to-left mark.
// Arabic-Indic digits, number signs and the Arabic comma are weak (they never decide a direction), so they are left out.
const RTL_CHAR = /[\u0590-\u05FF\u0606-\u060B\u060D-\u065F\u066D-\u06EF\u06FA-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFE]/u
const STRONG_CHAR =
  /[\u0590-\u05FF\u0606-\u060B\u060D-\u065F\u066D-\u06EF\u06FA-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFE]|[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0900-\u1FFF\u200E\u2C00-\u2DFF\u2E80-\uD7FF\uF900-\uFB06\uFF21-\uFF3A\uFF41-\uFF5A\uFF66-\uFFDC\u{20000}-\u{3FFFF}]/u

/** Direction of the first strong character, or undefined when the text has none (empty, digits, punctuation). */
export function strongDirection(text: string): 'ltr' | 'rtl' | undefined {
  const m = STRONG_CHAR.exec(text)
  return m ? (RTL_CHAR.test(m[0]) ? 'rtl' : 'ltr') : undefined
}

/** Direction of the first strong character (for RTL-aware alignment of labels). */
export function detectDirection(text: string): 'ltr' | 'rtl' {
  return strongDirection(text) ?? 'ltr'
}

/**
 * The physical side a logical alignment lands on: `start` is the left edge in left-to-right text and the
 * right edge in right-to-left text, `end` the other way round.
 */
export function physicalAlign(align: 'start' | 'middle' | 'end', dir: 'ltr' | 'rtl'): 'left' | 'center' | 'right' {
  if (align === 'middle') return 'center'
  return (align === 'start') === (dir === 'ltr') ? 'left' : 'right'
}
