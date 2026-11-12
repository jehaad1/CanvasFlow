// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Component } from 'react'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { h, render } from 'preact'
import { createComponent, createRoot as createSolidRoot } from 'solid-js'
import { createRoot as createShadowRoot, flushSync } from '@shadow-js/core'
import * as ReactBinding from '../../src/react'
import { CanvasFlowCanvas as ReactCanvas, CanvasFlowProvider, useCanvasFlow } from '../../src/react'
import { CanvasFlowCanvas as PreactCanvas } from '../../src/preact'
import { CanvasFlowCanvas as SolidCanvas } from '../../src/solid'
import { CanvasFlowCanvas as ShadowCanvas } from '../../src/shadow'
import { createFlowCanvas } from '../../src/svelte'
import { mountCanvasFlowCanvas } from '../../src/angular'
import { createCanvasFlow } from '../../src/dom'
import type { Editor } from '../../src/core'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  return el
}

/** An `onMount` that notes when its canvas is disposed, then throws like buggy app code would. */
function throwingMount() {
  const state = { disposed: 0, editor: null as Editor | null }
  const onMount = (editor: Editor) => {
    state.editor = editor
    editor.on('dispose', () => void state.disposed++)
    throw new Error('app bug in onMount')
  }
  return { state, onMount }
}

class Boundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

describe('an onMount that throws does not leave a canvas behind', () => {
  it('react', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { state, onMount } = throwingMount()
    const root = createRoot(host())
    await act(async () => {
      root.render(
        <Boundary>
          <ReactCanvas onMount={onMount} />
        </Boundary>,
      )
    })
    expect(state.editor).not.toBeNull()
    expect(state.disposed).toBe(1)
    await act(async () => root.unmount())
  })

  it('preact', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { state, onMount } = throwingMount()
    const el = host()
    try {
      render(h(PreactCanvas, { onMount }), el)
      await new Promise((r) => setTimeout(r, 20))
    } catch {
      // The error may surface here or be swallowed by Preact; the canvas must be gone either way.
    }
    expect(state.editor).not.toBeNull()
    expect(state.disposed).toBe(1)
    render(null, el)
  })

  it('svelte', () => {
    const { state, onMount } = throwingMount()
    const flow = createFlowCanvas()
    expect(() => flow.action(host(), { onMount })).toThrow('app bug')
    expect(state.disposed).toBe(1)
  })

  it('angular', () => {
    const { state, onMount } = throwingMount()
    expect(() => mountCanvasFlowCanvas(host(), { onMount })).toThrow('app bug')
    expect(state.disposed).toBe(1)
  })

  it('solid', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { state, onMount } = throwingMount()
    const el = host()
    let dispose = () => {}
    try {
      createSolidRoot((d) => {
        dispose = d
        el.appendChild(createComponent(SolidCanvas, { onMount }) as Node)
      })
      await new Promise((r) => setTimeout(r, 20))
    } catch {
      // Solid reports an error from an effect; the canvas must be gone either way.
    }
    expect(state.editor).not.toBeNull()
    dispose()
    expect(state.disposed).toBe(1)
  })

  it('shadow', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { state, onMount } = throwingMount()
    const el = host()
    let dispose = () => {}
    try {
      createShadowRoot((d) => {
        dispose = d
        el.appendChild(ShadowCanvas({ onMount }))
      })
      flushSync()
    } catch {
      // The error may surface here; the canvas must be gone either way.
    }
    expect(state.editor).not.toBeNull()
    dispose()
    expect(state.disposed).toBe(1)
  })
})

describe('react binding surface', () => {
  it('has the same convenience hooks as the other bindings, including useDirection', () => {
    expect(typeof (ReactBinding as Record<string, unknown>).useDirection).toBe('function')
  })

  it('CanvasFlowProvider hands out one context object across re-renders', async () => {
    const app = createCanvasFlow(host())
    const seen: unknown[] = []
    function Probe() {
      seen.push(useCanvasFlow())
      return null
    }
    const root = createRoot(host())
    await act(async () => root.render(<CanvasFlowProvider app={app}><Probe /></CanvasFlowProvider>))
    await act(async () => root.render(<CanvasFlowProvider app={app}><Probe /></CanvasFlowProvider>))
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(new Set(seen).size).toBe(1)
    await act(async () => root.unmount())
    app.destroy()
  })
})

describe('angular binding surface', () => {
  it('has a camera signal like the other bindings', () => {
    const flow = mountCanvasFlowCanvas(host())
    const camera = (flow as unknown as { camera?: () => { z: number } }).camera
    expect(typeof camera).toBe('function')
    expect(camera!().z).toBe(flow.editor.camera.z)
    flow.destroy()
  })
})

describe('solid host element', () => {
  it('a style or class that is dropped later is removed from the host', async () => {
    const { createSignal } = await import('solid-js')
    const el = host()
    let setStyle!: (s: Record<string, string> | undefined) => void
    let setClass!: (c: string | undefined) => void
    const dispose = createSolidRoot((d) => {
      const [style, sStyle] = createSignal<Record<string, string> | undefined>({ color: 'red' })
      const [cls, sCls] = createSignal<string | undefined>('board')
      setStyle = sStyle
      setClass = sCls
      el.appendChild(createComponent(SolidCanvas, { get style() { return style() }, get class() { return cls() } }) as Node)
      return d
    })
    await new Promise((r) => setTimeout(r, 0))
    const root = el.querySelector('[data-canvasflow]') as HTMLElement
    expect(root.style.color).toBe('red')
    expect(root.className).toBe('board')
    setStyle(undefined)
    setClass(undefined)
    await new Promise((r) => setTimeout(r, 0))
    expect(root.style.color).toBe('')
    expect(root.className).toBe('')
    expect(root.style.position).toBe('relative')
    dispose()
  })
})
