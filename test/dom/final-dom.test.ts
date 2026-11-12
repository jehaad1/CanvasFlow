// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { createCanvasMeasurer, pngSize } from '../../src/dom'

describe('pngSize', () => {
  it('keeps the requested density when it fits', () => {
    expect(pngSize(100, 50, 2)).toEqual({ w: 200, h: 100 })
  })

  it('never exceeds the canvas edge or area limits, whatever maxPixels says', () => {
    const { w, h } = pngSize(100_000, 100, 1, 1e12)
    expect(w).toBeLessThanOrEqual(16_384)
    expect(h).toBeGreaterThanOrEqual(1)
    const big = pngSize(50_000, 50_000, 2, Infinity)
    expect(big.w * big.h).toBeLessThanOrEqual(16_000_000)
    const huge = pngSize(50_000, 50_000, 1, 1e15)
    expect(huge.w * huge.h).toBeLessThanOrEqual(268_435_456)
    expect(huge.w).toBeLessThanOrEqual(16_384)
  })

  it('survives zero, NaN and negative inputs', () => {
    for (const [w, h, r] of [[0, 0, 1], [NaN, 10, NaN], [10, -5, 0], [10, 10, -2]] as const) {
      const s = pngSize(w, h, r)
      expect(Number.isInteger(s.w) && s.w >= 1).toBe(true)
      expect(Number.isInteger(s.h) && s.h >= 1).toBe(true)
    }
  })
})

describe('canvas measurer', () => {
  it('does not need a document, and keeps real zero widths for joiners', () => {
    const doc = { createElement: () => ({ getContext: () => ({ font: '', measureText: (t: string) => ({ width: t === '‌' ? 0 : t.length * 10 }) }) }) } as unknown as Document
    const m = createCanvasMeasurer(doc)
    expect(m.width('‌', '16px sans-serif')).toBe(0)
    expect(m.width('abc', '16px sans-serif')).toBe(30)
    expect(typeof createCanvasMeasurer(undefined).width('x', '16px sans-serif')).toBe('number')
  })
})
