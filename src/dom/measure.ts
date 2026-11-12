import type { TextMeasurer } from '../core/index'
import { approximateMeasurer } from '../core/index'

const ZERO_WIDTH = /^[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]*$/

/** Glyph widths from a 2D canvas context (same fonts the SVG text uses). */
export function createCanvasMeasurer(doc: Document | undefined = (globalThis as { document?: Document }).document): TextMeasurer {
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = doc ? doc.createElement('canvas').getContext('2d') : null
  } catch {
    ctx = null
  }
  if (!ctx || typeof ctx.measureText !== 'function') return approximateMeasurer
  let lastFont = ''
  return {
    width(text, font) {
      if (font !== lastFont) {
        ctx!.font = font
        lastFont = font
      }
      const w = ctx!.measureText(text).width
      // A real zero is right for text made only of zero-width characters (joiners and bidi marks are common in
      // Arabic and Persian); any other zero means the canvas could not measure, so estimate.
      return Number.isFinite(w) && (w > 0 || ZERO_WIDTH.test(text)) ? w : approximateMeasurer.width(text, font)
    },
  }
}
