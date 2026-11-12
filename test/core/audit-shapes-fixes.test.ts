import { describe, expect, it } from 'vitest'
import { CachedMeasurer } from '../../src/core/text'
import { TestEditor } from './helpers'

describe('hand glide', () => {
  it('a frame that arrives late (hidden tab) moves the canvas by one short step, not by the whole pause', () => {
    const t = new TestEditor()
    t.editor.setTool('hand')
    t.pointerDown(100, 100)
    for (let i = 1; i <= 6; i++) t.pointerMove(100 + i * 3, 100)
    t.pointerUp(118, 100)
    const before = t.editor.camera.x
    // The frame callback only runs after the page was in the background for ten seconds.
    t.scheduler.time += 10_000
    t.scheduler.flushFrames(1)
    expect(Math.abs(t.editor.camera.x - before)).toBeLessThan(200)
  })
})

describe('measurer cache', () => {
  it('does not keep very long texts as cache keys', () => {
    let calls = 0
    const m = new CachedMeasurer({ width: (s) => (calls++, s.length) })
    const long = 'x'.repeat(100_000)
    m.width(long, '16px sans')
    m.width(long, '16px sans')
    expect(calls).toBe(2)
    // Short text is still cached.
    m.width('short', '16px sans')
    m.width('short', '16px sans')
    expect(calls).toBe(3)
  })
})
