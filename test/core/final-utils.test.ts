import { describe, expect, it, vi } from 'vitest'
import { Emitter } from '../../src/core/utils/emitter'
import { compareIndex, indexBetween, indicesBetween, isValidIndexKey, safeIndexBetween } from '../../src/core/utils/fractional-index'
import { precise } from '../../src/core/math/utils'
import { Box } from '../../src/core/math/box'
import { parseShortcuts, matchShortcut } from '../../src/core/actions/shortcuts'
import { createDefaultActions } from '../../src/core/actions/defaultActions'
import { ActionRegistry } from '../../src/core/actions/ActionRegistry'
import { remapContent } from '../../src/core/editor/content'
import { migrateSnapshot } from '../../src/core/editor/migrations'

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('fractional index at scale', () => {
  it('20000 inserts at random positions stay ordered, valid, unique and short', () => {
    const rand = rng(42)
    const keys: string[] = []
    for (let i = 0; i < 20000; i++) {
      const at = Math.floor(rand() * (keys.length + 1))
      const key = indexBetween(keys[at - 1] ?? null, keys[at] ?? null)
      expect(isValidIndexKey(key)).toBe(true)
      keys.splice(at, 0, key)
    }
    for (let i = 1; i < keys.length; i++) expect(compareIndex(keys[i - 1]!, keys[i]!)).toBe(-1)
    expect(new Set(keys).size).toBe(keys.length)
    const longest = Math.max(...keys.map((k) => k.length))
    expect(longest).toBeLessThan(40)
  })

  it('5000 inserts at the same spot grow the key by well under one character per insert', () => {
    let lo = indexBetween(null, null)
    const hi = indexBetween(lo, null)
    for (let i = 0; i < 5000; i++) {
      const mid = indexBetween(lo, hi)
      expect(compareIndex(lo, mid)).toBe(-1)
      expect(compareIndex(mid, hi)).toBe(-1)
      lo = mid
    }
    expect(lo.length).toBeLessThan(1500)
  })

  it('inserting before the head and after the tail many times keeps keys valid and short', () => {
    let head = indexBetween(null, null)
    let tail = head
    for (let i = 0; i < 5000; i++) {
      const h = indexBetween(null, head)
      const t = indexBetween(tail, null)
      expect(compareIndex(h, head)).toBe(-1)
      expect(compareIndex(tail, t)).toBe(-1)
      head = h
      tail = t
    }
    expect(head.length).toBeLessThan(10)
    expect(tail.length).toBeLessThan(10)
  })

  it('indicesBetween spreads thousands of keys in order', () => {
    const out = indicesBetween('a0', 'a1', 3000)
    expect(out.length).toBe(3000)
    for (let i = 1; i < out.length; i++) expect(compareIndex(out[i - 1]!, out[i]!)).toBe(-1)
  })

  it('safeIndexBetween never throws on garbage bounds', () => {
    for (const [a, b] of [['!!', '??'], ['a0', 'a0'], ['zz', 'a0'], ['', ''], ['a', 'b'], ['\u0000', 'a1'], ['a10', 'a1']] as const) {
      const k = safeIndexBetween(a, b)
      expect(isValidIndexKey(k)).toBe(true)
    }
  })
})

describe('emitter', () => {
  it('registering the same handler twice: dropping one registration keeps the other', () => {
    const e = new Emitter<{ x: number }>()
    const fn = vi.fn()
    const offA = e.on('x', fn)
    e.on('x', fn)
    offA()
    e.emit('x', 1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a listener added during an emit waits for the next one; one removed during it does not run', () => {
    const e = new Emitter<{ x: number }>()
    const calls: string[] = []
    let offB = () => {}
    e.on('x', () => {
      calls.push('a')
      offB()
      e.on('x', () => calls.push('late'))
    })
    offB = e.on('x', () => calls.push('b'))
    e.emit('x', 1)
    expect(calls).toEqual(['a'])
    e.emit('x', 2)
    expect(calls).toEqual(['a', 'a', 'late'])
  })

  it('a throwing listener does not stop the others', () => {
    const e = new Emitter<{ x: number }>()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = vi.fn()
    e.on('x', () => {
      throw new Error('boom')
    })
    e.on('x', ok)
    e.emit('x', 1)
    expect(ok).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('math', () => {
  it('precise never returns negative zero', () => {
    expect(Object.is(precise(-0.00001), 0)).toBe(true)
    expect(Object.is(precise(-0), 0)).toBe(true)
  })
  it('precise keeps huge finite numbers finite', () => {
    expect(Number.isFinite(precise(Number.MAX_VALUE))).toBe(true)
  })
  it('Box.fromPoints ignores non-finite points instead of returning NaN sizes', () => {
    const b = Box.fromPoints([{ x: 1, y: 1 }, { x: Number.NaN, y: Number.NaN }, { x: 3, y: 5 }])
    expect(b).toEqual({ x: 1, y: 1, w: 2, h: 4 })
  })
})

describe('shortcuts', () => {
  it('Cmd+Shift+Z matches redo on Apple and Ctrl+Y on Windows, never the other way round', () => {
    const [redo, alt] = parseShortcuts('mod+shift+z,mod+y')
    const base = { key: 'z', code: 'KeyZ', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false }
    expect(matchShortcut(redo!, { ...base, metaKey: true }, true)).toBe(true)
    expect(matchShortcut(redo!, { ...base, metaKey: true }, false)).toBe(false)
    expect(matchShortcut(redo!, { ...base, ctrlKey: true }, false)).toBe(true)
    expect(matchShortcut(alt!, { ...base, key: 'y', code: 'KeyY', shiftKey: false, ctrlKey: true }, false)).toBe(true)
  })
  it('default actions have no shortcut conflicts on either platform', () => {
    const r = new ActionRegistry({ isApple: false } as never)
    r.registerMany(createDefaultActions())
    expect(r.conflicts(true)).toEqual([])
    expect(r.conflicts(false)).toEqual([])
  })
})

describe('content and migrations', () => {
  it('remapContent survives hostile shapes', () => {
    const out = remapContent(
      { kind: 'canvasflow/content', version: 1, bindings: [], assets: [], shapes: [null, { id: 'a', type: 'geo', parentId: 'a', props: null, x: 'str', groupIds: 'no' }, { id: 'a', type: 'geo' }] as never },
      'page:1',
    )
    expect(out.shapes.length).toBe(1)
    expect(out.shapes[0]!.parentId).toBe('page:1')
    expect(out.shapes[0]!.x).toBe(0)
    expect(out.shapes[0]!.groupIds).toEqual([])
  })
  it('migrateSnapshot tolerates garbage', () => {
    expect(migrateSnapshot({ schemaVersion: 'x', records: [null, 1, 'a', { typeName: 'shape', type: 'arrow', props: null }] } as never).schemaVersion).toBeGreaterThan(0)
  })
})
