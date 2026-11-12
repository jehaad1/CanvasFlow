// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { CanvasFlow, CanvasFlowCanvas, useEditor, useValue, type Editor } from '../../src/react'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Count() {
  const n = useValue((e) => e.getCurrentPageShapes().length)
  const editor = useEditor()
  return <output data-testid="n" data-tool={editor.state.toolId}>{n}</output>
}

describe('<CanvasFlow/>', () => {
  it('mounts, exposes the editor, and hooks update', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'width:800px;height:600px'
    document.body.appendChild(host)
    let editor: Editor | null = null
    const root = createRoot(host)
    await act(async () => {
      root.render(
        <CanvasFlow ui={false} onMount={(e) => void (editor = e)}>
          <Count />
        </CanvasFlow>,
      )
    })
    expect(editor).not.toBeNull()
    expect(host.querySelector('.cf-root')).not.toBeNull()
    expect(host.querySelector('[data-testid="n"]')!.textContent).toBe('0')
    await act(async () => {
      editor!.createShape({ type: 'geo', x: 0, y: 0 })
    })
    expect(host.querySelector('[data-testid="n"]')!.textContent).toBe('1')
    await act(async () => root.unmount())
    expect(host.querySelector('.cf-root')).toBeNull()
  })

  it('mounts the default UI', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => root.render(<CanvasFlow />))
    expect(host.querySelector('.cfu-toolbar')).not.toBeNull()
    await act(async () => root.unmount())
  })

  it('<CanvasFlowCanvas/> is headless: canvas + hooks, no UI', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    let ui: unknown = 'unset'
    const root = createRoot(host)
    await act(async () =>
      root.render(
        <CanvasFlowCanvas onMount={(_e, _app, mounted) => void (ui = mounted)}>
          <Count />
        </CanvasFlowCanvas>,
      ),
    )
    expect(ui).toBeNull()
    expect(host.querySelector('.cf-root')).not.toBeNull()
    expect(host.querySelector('.cfu-toolbar')).toBeNull()
    expect(host.querySelector('[data-testid="n"]')!.textContent).toBe('0')
    await act(async () => root.unmount())
  })
})

describe('direction', () => {
  it('follows the dir prop', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'width:800px;height:600px'
    document.body.appendChild(host)
    let editor: Editor | null = null
    const root = createRoot(host)
    const view = (dir: 'ltr' | 'rtl') => <CanvasFlowCanvas dir={dir} onMount={(e) => void (editor = e)} />
    await act(async () => root.render(view('ltr')))
    expect(editor!.state.direction).toBe('ltr')
    await act(async () => root.render(view('rtl')))
    expect(editor!.state.direction).toBe('rtl')
    await act(async () => root.unmount())
  })
})
