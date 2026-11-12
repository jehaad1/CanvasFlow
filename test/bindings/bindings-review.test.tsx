// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { h, render } from 'preact'
import { act as preactAct } from 'preact/test-utils'
import { CanvasFlowCanvas as ReactCanvas, useValue as useReactValue, type Editor } from '../../src/react'
import { CanvasFlowCanvas as PreactCanvas, useValue as usePreactValue } from '../../src/preact'
import { mountFlow } from '../../src/bindings/shared'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  document.body.innerHTML = ''
})
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  return el
}

describe('bindings review', () => {
  it('react useValue keeps one subscription across re-renders', async () => {
    const el = host()
    let editor: Editor | null = null
    function Count() {
      const n = useReactValue((e) => e.getCurrentPageShapes().length)
      return <output>{n}</output>
    }
    const root = createRoot(el)
    await act(async () => {
      root.render(
        <ReactCanvas onMount={(e) => void (editor = e)}>
          <Count />
        </ReactCanvas>,
      )
    })
    const original = editor!.subscribe.bind(editor!)
    let subscribed = 0
    editor!.subscribe = (cb: () => void) => {
      subscribed++
      return original(cb)
    }
    for (let i = 0; i < 3; i++) await act(async () => void editor!.createShape({ type: 'geo', x: i * 10, y: 0 }))
    expect(el.querySelector('output')!.textContent).toBe('3')
    expect(subscribed).toBe(0)
    await act(async () => root.unmount())
  })

  it('preact useValue follows a selector that depends on props', async () => {
    const el = host()
    let editor: Editor | null = null
    function X({ id }: { id: string }) {
      const x = usePreactValue((e) => e.getShape(id as never)?.x)
      return h('output', null, String(x))
    }
    const app = (id: string) => h(PreactCanvas, { onMount: (e) => void (editor = e) }, h(X, { id }))
    await preactAct(() => render(app('none'), el))
    const a = editor!.createShape({ type: 'geo', x: 11, y: 0 })
    const b = editor!.createShape({ type: 'geo', x: 22, y: 0 })
    await preactAct(() => render(app(a), el))
    expect(el.querySelector('output')!.textContent).toBe('11')
    await preactAct(() => render(app(b), el))
    expect(el.querySelector('output')!.textContent).toBe('22')
    await preactAct(() => render(null, el))
  })

  it('mountFlow tears the canvas down when the UI fails to mount', () => {
    const el = host()
    expect(() =>
      mountFlow(el, () => {
        throw new Error('ui failed')
      }),
    ).toThrow('ui failed')
    expect(el.querySelector('.cf-root')).toBeNull()
  })
})
