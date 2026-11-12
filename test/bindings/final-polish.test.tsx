// @vitest-environment happy-dom
import { createElement } from 'react'
import type { ReactElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lightTheme, type Editor, type RenderNode } from '../../src/core'
import { CanvasFlowView, type CanvasFlowViewHandle } from '../../src/react-native/CanvasFlowView'
import { renderNode, type NativePaintContext } from '../../src/react-native/SvgNode'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const rn = vi.hoisted(() => ({
  responder: null as null | Record<string, (e: unknown) => void>,
  root: null as null | { onLayout: (e: unknown) => void },
}))

vi.mock('react-native', async () => {
  const React = await import('react')
  const View = React.forwardRef<unknown, Record<string, unknown>>(function View(props, ref) {
    React.useImperativeHandle(ref, () => ({ measureInWindow: (cb: (x: number, y: number) => void) => cb(0, 0) }))
    if (props.onResponderGrant) rn.responder = props as never
    if (props.onLayout) rn.root = props as never
    return React.createElement('div', null, props.children as never)
  })
  return {
    Platform: { select: (o: Record<string, unknown>) => o.default },
    StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
    TextInput: () => null,
    View,
    AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove() {} }) },
    Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  }
})

vi.mock('react-native-svg', async () => {
  const React = await import('react')
  const host = (name: string) =>
    Object.assign(
      function Mock(props: Record<string, unknown>) {
        return React.createElement('div', { 'data-svg': name }, props.children as never)
      },
      { displayName: name },
    )
  return {
    default: host('Svg'),
    ClipPath: host('ClipPath'),
    Defs: host('Defs'),
    Ellipse: host('Ellipse'),
    G: host('G'),
    Image: host('Image'),
    Path: host('Path'),
    Pattern: host('Pattern'),
    Rect: host('Rect'),
    Text: host('Text'),
    TSpan: host('TSpan'),
  }
})

type El = ReactElement<Record<string, unknown>>
const name = (e: El) => (e.type as { displayName?: string }).displayName
function all(e: unknown, out: El[] = []): El[] {
  if (Array.isArray(e)) e.forEach((c) => all(c, out))
  else if (e && typeof e === 'object' && 'props' in e) {
    out.push(e as El)
    all((e as El).props.children, out)
  }
  return out
}
const find = (e: unknown, n: string) => all(e).filter((x) => name(x) === n)
const ctx = (): NativePaintContext => {
  let n = 0
  return { theme: lightTheme, font: (f) => f, patterns: new Map(), uid: () => `c${++n}` }
}

describe('react-native pattern fills', () => {
  const draw = (c: NativePaintContext, fill: unknown) => renderNode({ type: 'rect', x: 0, y: 0, w: 10, h: 10, fill } as unknown as RenderNode, c)!

  it('caps the gap like the DOM and string renderers', () => {
    const c = ctx()
    expect(find(draw(c, { pattern: 'dots', color: 'red', gap: 1e9 }), 'Pattern')[0]!.props.width).toBe(512)
    expect(find(draw(c, { pattern: 'dots', color: 'red', gap: Infinity }), 'Pattern')[0]!.props.width).toBe(8)
    expect(find(draw(c, { pattern: 'dots', color: 'red', gap: -4 }), 'Pattern')[0]!.props.width).toBe(8)
    expect(find(draw(c, { pattern: 'dots', color: 'red', gap: 0 }), 'Pattern')[0]!.props.width).toBe(8)
    expect(find(draw(c, { pattern: 'dots', color: 'red', gap: 12 }), 'Pattern')[0]!.props.width).toBe(12)
  })

  it('values that draw the same share one pattern, so junk cannot grow the defs', () => {
    const c = ctx()
    for (const gap of [1e9, 2e9, 513, 600, 512]) draw(c, { pattern: 'hachure', color: 'red', gap })
    for (const gap of [undefined, Number.NaN, -1, 0, 8]) draw(c, { pattern: 'hachure', color: 'red', gap })
    for (const pattern of ['hachure', 'evil"><x', 5, undefined]) draw(c, { pattern, color: 'red' })
    // 512 and 8: two patterns in all.
    expect(c.patterns.size).toBe(2)
  })

  it('draws an unknown kind as hachure', () => {
    const el = draw(ctx(), { pattern: 'swirl', color: 'red', gap: 10 })
    expect(find(el, 'Path').some((p) => p.props.strokeWidth === 1.4)).toBe(true)
    expect(find(el, 'Pattern')[0]!.props.id).toMatch(/^pat-hachure-10-/)
  })
})

describe('React Native cancel', () => {
  type Touch = { identifier: number; pageX: number; pageY: number }
  const t = (identifier: number, x: number, y: number): Touch => ({ identifier, pageX: x, pageY: y })
  const ev = (touches: Touch[], changedTouches: Touch[] = touches) => ({ nativeEvent: { touches, changedTouches } })
  const call = (n: string, e: unknown) => rn.responder![n]!(e)

  let unmount: (() => void) | null = null
  beforeEach(() => {
    rn.responder = null
    rn.root = null
  })
  afterEach(async () => {
    if (unmount) await act(async () => unmount!())
    unmount = null
    document.body.innerHTML = ''
  })

  it('a cancel that lists only one finger still ends the other, in the editor and in the tracking', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    unmount = () => root.unmount()
    let handle: CanvasFlowViewHandle | null = null
    await act(async () => root.render(createElement(CanvasFlowView as never, { ref: (h: CanvasFlowViewHandle | null) => void (handle = h ?? handle) })))
    await act(async () => rn.root!.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } }))
    const editor: Editor = handle!.editor
    const calls: string[] = []
    const real = editor.dispatch.bind(editor)
    vi.spyOn(editor, 'dispatch').mockImplementation(((info: { type: string; name: string; pointerId: number }) => {
      if (info.type === 'pointer') calls.push(`${info.name}:${info.pointerId}`)
      return real(info as never)
    }) as never)
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    // The system cancels the session and names only finger 0; finger 1 is still in `touches`.
    call('onResponderTerminate', ev([b], [a]))
    expect(calls.filter((c) => c.startsWith('pointer_cancel')).sort()).toEqual(['pointer_cancel:1', 'pointer_cancel:2'])
    expect(editor.inputs.isPinching).toBe(false)
    // Nothing is left tracked: finger 1 can go down again as a new pointer.
    call('onResponderGrant', ev([b]))
    expect(calls.filter((c) => c === 'pointer_down:2')).toHaveLength(2)
    expect(calls.filter((c) => c === 'pointer_cancel:2')).toHaveLength(1)
  })
})
