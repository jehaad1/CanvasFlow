// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { safeFileName } from '../../src/dom'

describe('DU4 safeFileName', () => {
  it('never cuts a character in half when it shortens the name', () => {
    const name = safeFileName('a' + '😀'.repeat(60))
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(name)).toBe(false)
    expect(Array.from(name).length).toBeLessThanOrEqual(80)
  })

  it('drops control characters, which no file system keeps', () => {
    expect(safeFileName('line1\nline2\u0000\u001f')).toBe('line1line2')
  })

  it('keeps the old rules', () => {
    expect(safeFileName('a/b:c')).toBe('a-b-c')
    expect(safeFileName('')).toBe('Untitled')
    expect(safeFileName('\n')).toBe('Untitled')
  })
})
