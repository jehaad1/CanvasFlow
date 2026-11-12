// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mountCanvasFlow } from '../../src/angular'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('angular destroy', () => {
  it('runs the onMount cleanup once, however often destroy is called', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    let cleaned = 0
    const flow = mountCanvasFlow(el, { onMount: () => () => void cleaned++ })
    flow.destroy()
    flow.destroy()
    expect(cleaned).toBe(1)
  })

  it('a signal or listener made after destroy does not subscribe to the dead editor', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const flow = mountCanvasFlow(el)
    flow.destroy()
    let calls = 0
    flow.on('change', () => void calls++)
    const value = flow.value((e) => e.getCurrentPageShapes().length)
    expect(value()).toBe(0)
    expect(() => flow.editor.createShape({ type: 'geo', x: 0, y: 0 })).not.toThrow()
    expect(calls).toBe(0)
  })
})
