// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createFlow, createFlowCanvas } from '../../src/svelte'

const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  return el
}
afterEach(() => {
  document.body.innerHTML = ''
})
const read = <T>(store: { subscribe(run: (v: T) => void): () => void }): T => {
  let value!: T
  store.subscribe((v) => (value = v))()
  return value
}

describe('one flow, one canvas', () => {
  it('a second node cannot take over a mounted flow: it is a clear error and the first canvas keeps its stores', () => {
    const flow = createFlowCanvas()
    const first = host()
    const second = host()
    const action = flow.action(first)
    const editor = read(flow.editor)
    expect(() => flow.action(second)).toThrow(/already mounted/i)
    expect(second.querySelector('.cf-root')).toBeNull()
    expect(second.hasAttribute('data-canvasflow')).toBe(false)
    expect(read(flow.editor)).toBe(editor)
    action.destroy()
    expect(read(flow.editor)).toBeNull()
  })

  it('the flow can be mounted again once the first node is gone', () => {
    const flow = createFlow()
    const a = flow.action(host())
    a.destroy()
    const b = flow.action(host())
    expect(read(flow.editor)).not.toBeNull()
    b.destroy()
    expect(read(flow.editor)).toBeNull()
  })

  it('a mount that fails leaves the flow free for the next one', () => {
    const flow = createFlowCanvas()
    expect(() => flow.action(host(), { onMount: () => { throw new Error('boom') } })).toThrow('boom')
    expect(read(flow.editor)).toBeNull()
    const action = flow.action(host())
    expect(read(flow.editor)).not.toBeNull()
    action.destroy()
  })

  it('two flows are independent', () => {
    const a = createFlowCanvas()
    const b = createFlowCanvas()
    const x = a.action(host())
    const y = b.action(host())
    expect(read(a.editor)).not.toBe(read(b.editor))
    x.destroy()
    expect(read(b.editor)).not.toBeNull()
    y.destroy()
  })

  it('destroying twice is harmless', () => {
    const flow = createFlowCanvas()
    const action = flow.action(host())
    action.destroy()
    const again = flow.action(host())
    action.destroy()
    expect(read(flow.editor)).not.toBeNull()
    again.destroy()
  })
})
