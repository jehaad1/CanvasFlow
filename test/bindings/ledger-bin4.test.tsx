// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createEditor } from '../../src/core'
import { CanvasFlowView } from '../../src/react-native/CanvasFlowView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const rn = vi.hoisted(() => ({
  root: null as null | { onLayout: (e: unknown) => void },
  input: null as null | { style: Record<string, unknown> },
}))

vi.mock('react-native', async () => {
  const React = await import('react')
  const View = React.forwardRef<unknown, Record<string, unknown>>(function View(props, ref) {
    React.useImperativeHandle(ref, () => ({ measureInWindow: (cb: (x: number, y: number) => void) => cb(0, 0) }))
    if (props.onLayout) rn.root = props as never
    return React.createElement('div', null, props.children as never)
  })
  return {
    Platform: { select: (o: Record<string, unknown>) => o.default },
    StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
    TextInput: (props: { style: Record<string, unknown> }) => ((rn.input = props), null),
    View,
    AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove() {} }) },
    Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  }
})

vi.mock('react-native-svg', async () => {
  const React = await import('react')
  const host = () => (props: Record<string, unknown>) => React.createElement('div', null, props.children as never)
  return {
    default: host(), ClipPath: host(), Defs: host(), Ellipse: host(), G: host(), Image: host(), Path: host(), Pattern: host(), Rect: host(), Text: host(), TSpan: host(),
  }
})

let unmount: (() => void) | null = null
afterEach(async () => {
  if (unmount) await act(async () => unmount!())
  unmount = null
  document.body.innerHTML = ''
})

describe('ledger bin4: native text editor', () => {
  it('turns a rotated shape around its top-left corner, where the page transform puts the box', async () => {
    const editor = createEditor()
    const id = editor.createShape({ type: 'geo', x: 40, y: 40, rotation: Math.PI / 6, props: { text: 'hi', w: 200, h: 100 } })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    unmount = () => root.unmount()
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor })))
    await act(async () => rn.root!.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }))
    await act(async () => editor.startEditing(id))
    expect(rn.input).not.toBeNull()
    expect(rn.input!.style.transformOrigin).toBe('top left')
  })

  it('aligns by the physical side of the text direction, like the drawn label does', async () => {
    const editor = createEditor()
    const id = editor.createShape({ type: 'geo', props: { text: '\u0645\u0631\u062d\u0628\u0627', align: 'start', w: 200, h: 100 } })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    unmount = () => root.unmount()
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor })))
    await act(async () => rn.root!.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }))
    await act(async () => editor.startEditing(id))
    await act(async () => {})
    expect(rn.input!.style.textAlign).toBe('right')
    expect(rn.input!.style.writingDirection).toBe('rtl')
  })
})
