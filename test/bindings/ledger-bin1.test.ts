// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mountCanvasFlow } from '../../src/angular'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ledger bin1: angular host', () => {
  it('keeps the size the host element already has', () => {
    const el = document.createElement('div')
    el.style.cssText = 'height:420px;border:1px solid red'
    document.body.appendChild(el)
    const flow = mountCanvasFlow(el)
    expect(el.style.height).toBe('420px')
    expect(el.style.border).toContain('red')
    expect(el.style.position).toBe('relative')
    expect(el.style.width).toBe('100%')
    flow.destroy()
  })
})
