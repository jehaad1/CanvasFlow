import { describe, expect, it } from 'vitest'
import { shallowEqual } from '../../src/bindings/shared'
import { shallowEqual as reactShallowEqual } from '../../src/react'
import { shallowEqual as vueShallowEqual } from '../../src/vue'

describe('shallowEqual', () => {
  it('compares arrays and plain objects one level deep', () => {
    expect(shallowEqual([1, 2], [1, 2])).toBe(true)
    expect(shallowEqual([1, 2], [1, 3])).toBe(false)
    expect(shallowEqual([1], [1, 2])).toBe(false)
    expect(shallowEqual({ x: 1, y: 2 }, { x: 1, y: 2 })).toBe(true)
    expect(shallowEqual({ x: 1 }, { x: 1, y: 2 })).toBe(false)
    expect(shallowEqual({ a: [1] }, { a: [1] })).toBe(false)
    expect(shallowEqual(null, {})).toBe(false)
    expect(shallowEqual(Number.NaN, Number.NaN)).toBe(true)
    expect(shallowEqual([] as unknown, {} as unknown)).toBe(false)
  })

  it('does not call two different Sets, Maps or Dates equal because they have no own keys', () => {
    expect(shallowEqual(new Set([1]), new Set([2]))).toBe(false)
    expect(shallowEqual(new Set([1, 2]), new Set([2, 1]))).toBe(true)
    expect(shallowEqual(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false)
    expect(shallowEqual(new Map([['a', 1]]), new Map([['a', 1]]))).toBe(true)
    expect(shallowEqual(new Date(1), new Date(2))).toBe(false)
    expect(shallowEqual(new Date(1), new Date(1))).toBe(true)
    expect(shallowEqual(new Set() as unknown, new Map() as unknown)).toBe(false)
  })

  it('is the same function in every binding', () => {
    expect(reactShallowEqual).toBe(shallowEqual)
    expect(vueShallowEqual).toBe(shallowEqual)
  })
})
