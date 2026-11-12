// @vitest-environment happy-dom
import { StrictMode, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { CanvasFlow, CanvasFlowCanvas, useEditor, useEditorEvent, useValue, type Editor } from '../../src/react'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let cleanups: (() => void)[] = []
afterEach(() => {
  for (const c of cleanups.splice(0)) c()
  document.body.innerHTML = ''
})

function host() {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  const root = createRoot(el)
  cleanups.push(() => act(() => root.unmount()))
  return { el, root }
}

describe('React under StrictMode (effects run, clean up and run again)', () => {
  it('ends with exactly one live canvas and one UI, and runs each onMount cleanup once', async () => {
    const { el, root } = host()
    const mounted: Editor[] = []
    let cleaned = 0
    await act(async () =>
      root.render(
        <StrictMode>
          <CanvasFlow
            onMount={(editor) => {
              mounted.push(editor)
              return () => void cleaned++
            }}
          />
        </StrictMode>,
      ),
    )
    expect(el.querySelectorAll('.cf-root')).toHaveLength(1)
    expect(el.querySelectorAll('.cfu-root')).toHaveLength(1)
    // The first mount was torn down (its cleanup ran, its editor is disposed); the last one is live.
    expect(mounted).toHaveLength(2)
    expect(cleaned).toBe(1)
    expect(mounted[0]!.disposed).toBe(true)
    expect(mounted[1]!.disposed).toBe(false)
    await act(async () => root.unmount())
    expect(cleaned).toBe(2)
    expect(mounted[1]!.disposed).toBe(true)
    expect(el.querySelector('.cf-root')).toBeNull()
  })

  it('children get the live editor, and their hooks follow it and unsubscribe', async () => {
    const { el, root } = host()
    let editor: Editor | null = null
    let events = 0
    function Panel() {
      editor = useEditor()
      const n = useValue((e) => e.getCurrentPageShapes().length)
      useEditorEvent('contextmenu', () => void events++)
      return <output>{n}</output>
    }
    await act(async () =>
      root.render(
        <StrictMode>
          <CanvasFlowCanvas>
            <Panel />
          </CanvasFlowCanvas>
        </StrictMode>,
      ),
    )
    expect(editor!.disposed).toBe(false)
    await act(async () => void editor!.createShape({ type: 'geo', x: 0, y: 0 }))
    expect(el.querySelector('output')!.textContent).toBe('1')
    editor!.emit('contextmenu', { point: { x: 0, y: 0 }, shapeId: null })
    expect(events).toBe(1)
  })

  it('a parent re-render does not remount the canvas', async () => {
    const { el, root } = host()
    const editors: Editor[] = []
    let bump!: () => void
    function App() {
      const [n, setN] = useState(0)
      bump = () => setN((v) => v + 1)
      return (
        <StrictMode>
          <CanvasFlowCanvas className={`c${n}`} onMount={(e) => void editors.push(e)} />
        </StrictMode>
      )
    }
    await act(async () => root.render(<App />))
    const count = editors.length
    await act(async () => bump())
    expect(editors).toHaveLength(count)
    expect(el.querySelector('[data-canvasflow]')!.className).toBe('c1')
    expect(editors.at(-1)!.disposed).toBe(false)
  })
})
