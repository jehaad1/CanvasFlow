// @vitest-environment happy-dom
import { createElement, Fragment, StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createEditor, type Editor } from '../../src/core'
import { CanvasFlowView, type CanvasFlowViewHandle } from '../../src/react-native/CanvasFlowView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The mocks hold what the component rendered, so tests can call the responder props directly.
const rn = vi.hoisted(() => ({
  responder: null as null | Record<string, (e: unknown) => void>,
  root: null as null | { onLayout: (e: unknown) => void },
  windowOrigin: { x: 0, y: 0 },
  measureCalls: 0,
  fonts: [] as string[],
  inputValues: [] as string[],
  reduceMotion: { enabled: false, listener: null as null | ((reduce: boolean) => void), removed: 0 },
  scheme: { value: 'light' as string | null, listener: null as null | ((p: { colorScheme: string | null }) => void), removed: 0, added: 0 },
}))

vi.mock('react-native', async () => {
  const React = await import('react')
  const View = React.forwardRef<unknown, Record<string, unknown>>(function View(props, ref) {
    React.useImperativeHandle(ref, () => ({
      measureInWindow: (cb: (x: number, y: number) => void) => {
        rn.measureCalls++
        cb(rn.windowOrigin.x, rn.windowOrigin.y)
      },
    }))
    if (props.onResponderGrant) rn.responder = props as never
    if (props.onLayout) rn.root = props as never
    return React.createElement('div', null, props.children as never)
  })
  return {
    Platform: { select: (o: Record<string, unknown>) => o.default },
    StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
    TextInput: (props: { value?: string }) => (rn.inputValues.push(props.value ?? ''), null),
    View,
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(rn.reduceMotion.enabled),
      addEventListener: (_name: string, listener: (reduce: boolean) => void) => {
        rn.reduceMotion.listener = listener
        return { remove: () => void rn.reduceMotion.removed++ }
      },
    },
    Appearance: {
      getColorScheme: () => rn.scheme.value,
      addChangeListener: (listener: (p: { colorScheme: string | null }) => void) => {
        rn.scheme.listener = listener
        rn.scheme.added++
        return { remove: () => void rn.scheme.removed++ }
      },
    },
  }
})

vi.mock('react-native-svg', async () => {
  const React = await import('react')
  const host = (name: string) =>
    function Mock(props: Record<string, unknown>) {
      if (name === 'Text' && typeof props.fontFamily === 'string') rn.fonts.push(props.fontFamily)
      return React.createElement('div', { 'data-svg': name }, props.children as never)
    }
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

type Touch = { identifier: number; pageX: number; pageY: number; locationX?: number; locationY?: number }
const ev = (touches: Touch[], changedTouches: Touch[] = touches) => ({ nativeEvent: { touches, changedTouches } })
const t = (identifier: number, x: number, y: number): Touch => ({ identifier, pageX: x, pageY: y })
const call = (name: string, e: unknown) => {
  rn.responder![name]!(e)
}

function setup() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  return { host, root: createRoot(host) }
}

const layout = async (w = 400, h = 300) => {
  await act(async () => rn.root!.onLayout({ nativeEvent: { layout: { width: w, height: h } } }))
}

type Dispatched = { type: string; name: string; pointerId: number; point: { x: number; y: number } }
function spyDispatch(editor: Editor) {
  const calls: Dispatched[] = []
  const real = editor.dispatch.bind(editor)
  vi.spyOn(editor, 'dispatch').mockImplementation(((info: Dispatched) => {
    if (info.type === 'pointer') calls.push(info)
    return real(info as never)
  }) as never)
  return calls
}
const names = (calls: Dispatched[]) => calls.map((c) => `${c.name}:${c.pointerId}`)

let mounted: { unmount: () => void }[] = []
beforeEach(() => {
  rn.responder = null
  rn.root = null
  rn.windowOrigin = { x: 0, y: 0 }
  rn.measureCalls = 0
  rn.fonts = []
  rn.inputValues = []
  rn.reduceMotion = { enabled: false, listener: null, removed: 0 }
  rn.scheme = { value: 'light', listener: null, removed: 0, added: 0 }
})
afterEach(async () => {
  for (const m of mounted) await act(async () => m.unmount())
  mounted = []
  document.body.innerHTML = ''
})

async function mountOwned(props: Record<string, unknown> = {}) {
  const { root } = setup()
  mounted.push(root)
  let handle: CanvasFlowViewHandle | null = null
  const ref = (h: CanvasFlowViewHandle | null) => void (handle = h ?? handle)
  // The pointer path is opt-in: these tests run with `'auto'`, which serves the responder path until a pointer event arrives.
  const view = (p: Record<string, unknown>) => createElement(CanvasFlowView as never, { ref, inputEvents: 'auto', ...p })
  await act(async () => root.render(view(props)))
  await layout()
  return { root, view, editor: () => handle!.editor }
}

describe('React Native touch input', () => {
  it('sends exactly one pointer_down and one pointer_up per finger', async () => {
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    const a = t(0, 50, 60)
    // Grant and Start both report the first finger; End and Release both report its lifting.
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a]))
    call('onResponderMove', ev([{ ...a, pageX: 70, pageY: 80 }]))
    call('onResponderEnd', ev([], [a]))
    call('onResponderRelease', ev([], [a]))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_move:1', 'pointer_up:1'])
    expect(calls[0]!.point).toMatchObject({ x: 50, y: 60 })
    expect(calls[1]!.point).toMatchObject({ x: 70, y: 80 })
  })

  it('tracks two fingers as their own pointers and pinches the camera', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    const z0 = editor.camera.z
    call('onResponderMove', ev([t(0, 50, 100), t(1, 250, 100)]))
    expect(editor.camera.z).toBeGreaterThan(z0)
    call('onResponderEnd', ev([a], [b]))
    call('onResponderEnd', ev([], [a]))
    call('onResponderRelease', ev([], [a]))
    expect(names(calls).filter((n) => n.startsWith('pointer_down'))).toEqual(['pointer_down:1', 'pointer_down:2'])
    expect(names(calls).filter((n) => n.startsWith('pointer_up'))).toEqual(['pointer_up:2', 'pointer_up:1'])
    expect(editor.inputs.isPinching).toBe(false)
  })

  it('cancels a finger the system stopped reporting', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    // Finger 1's up was lost: the next move only reports finger 0.
    call('onResponderMove', ev([a]))
    expect(names(calls)).toContain('pointer_cancel:2')
    expect(names(calls).filter((n) => n === 'pointer_cancel:2')).toHaveLength(1)
    // The identifier is free again: a new finger 1 goes down as a fresh pointer.
    call('onResponderStart', ev([a, b], [b]))
    expect(names(calls).filter((n) => n === 'pointer_down:2')).toHaveLength(2)
  })

  it('terminate cancels every tracked finger once', async () => {
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    call('onResponderTerminate', ev([], [a, b]))
    expect(names(calls).filter((n) => n.startsWith('pointer_cancel')).sort()).toEqual(['pointer_cancel:1', 'pointer_cancel:2'])
    expect(m.editor().inputs.isPinching).toBe(false)
  })

  it('a new grant resets fingers left over from a lost session', async () => {
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    call('onResponderGrant', ev([t(0, 10, 10)]))
    // No end/release arrives; a new session starts with a different finger.
    call('onResponderGrant', ev([t(5, 90, 90)]))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_cancel:1', 'pointer_down:6'])
  })

  it('uses locationX/Y (relative to the view) over the measured origin', async () => {
    rn.windowOrigin = { x: 30, y: 40 }
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    call('onResponderGrant', ev([{ identifier: 0, pageX: 100, pageY: 100, locationX: 12, locationY: 34 }]))
    call('onResponderRelease', ev([], [{ identifier: 0, pageX: 100, pageY: 100, locationX: 12, locationY: 34 }]))
    expect(calls[0]!.point).toMatchObject({ x: 12, y: 34 })
  })

  it('falls back to pageX minus a freshly measured origin when locationX is absent', async () => {
    rn.windowOrigin = { x: 0, y: 0 }
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    // The parent scrolled after layout: the window origin moved.
    rn.windowOrigin = { x: 20, y: 70 }
    const before = rn.measureCalls
    call('onResponderGrant', ev([t(0, 120, 170)]))
    expect(rn.measureCalls).toBe(before + 1)
    call('onResponderMove', ev([t(0, 130, 180)]))
    expect(calls[0]!.point).toMatchObject({ x: 100, y: 100 })
    expect(calls[1]!.point).toMatchObject({ x: 110, y: 110 })
  })
})

describe('React Native gestures', () => {
  it('keeps the remaining finger of a pinch tracked as its own pointer, and ends the gesture when it lifts', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    call('onResponderMove', ev([t(0, 80, 100), t(1, 220, 100)]))
    expect(editor.inputs.isPinching).toBe(true)
    call('onResponderEnd', ev([t(0, 80, 100)], [t(1, 220, 100)]))
    // The core ends a pinch only when every finger is up, so the one left does not start a stray stroke.
    expect(editor.inputs.isPinching).toBe(true)
    // The finger that stayed keeps moving as pointer 1, and is not sent down a second time.
    call('onResponderMove', ev([t(0, 60, 110)]))
    call('onResponderEnd', ev([], [t(0, 60, 110)]))
    call('onResponderRelease', ev([], [t(0, 60, 110)]))
    expect(names(calls).filter((n) => n === 'pointer_down:1')).toHaveLength(1)
    expect(names(calls).at(-1)).toBe('pointer_up:1')
    expect(names(calls).filter((n) => n.startsWith('pointer_move:1')).length).toBeGreaterThan(1)
    expect(editor.inputs.isPinching).toBe(false)
    expect(editor.inputs.isPointing).toBe(false)
  })

  it('a system cancel (call, alert, app switch) leaves the editor idle and the next touch works', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    call('onResponderGrant', ev([t(0, 100, 100)]))
    call('onResponderMove', ev([t(0, 140, 120)]))
    call('onResponderTerminate', ev([], [t(0, 140, 120)]))
    expect(editor.inputs.isPointing).toBe(false)
    // The release that may still follow a terminate is ignored.
    call('onResponderRelease', ev([], [t(0, 140, 120)]))
    expect(names(calls).filter((n) => n.startsWith('pointer_up'))).toEqual([])
    call('onResponderGrant', ev([t(0, 10, 10)]))
    expect(editor.inputs.isPointing).toBe(true)
    call('onResponderRelease', ev([], [t(0, 10, 10)]))
  })

  it('sends pen pressure only for the pen, and the pointer type of the prop', async () => {
    const pen = await mountOwned({ pointerType: 'pen' })
    const calls = spyDispatch(pen.editor())
    call('onResponderGrant', ev([{ ...t(0, 5, 5), force: 0.8 } as Touch]))
    call('onResponderMove', ev([{ ...t(0, 6, 6), force: 3 } as Touch]))
    call('onResponderRelease', ev([], [t(0, 6, 6)]))
    expect(calls.map((c) => (c as unknown as { pointerType: string }).pointerType)).toEqual(['pen', 'pen', 'pen'])
    expect(calls[0]!.point).toMatchObject({ z: 0.8 })
    // A finger's force is not pressure: hard presses do not thicken a stroke.
    expect(calls[1]!.point).toMatchObject({ z: 1 })
  })

  it('does not take a finger\'s force for pen pressure', async () => {
    const touch = await mountOwned()
    const touchCalls = spyDispatch(touch.editor())
    call('onResponderGrant', ev([{ ...t(0, 5, 5), force: 0.9 } as Touch]))
    call('onResponderRelease', ev([], [t(0, 5, 5)]))
    expect(touchCalls[0]!.point).toMatchObject({ z: 0.5 })
  })

  it('a held finger opens the context menu, and a canceled one does not', async () => {
    vi.useFakeTimers()
    try {
      const m = await mountOwned()
      const menus: unknown[] = []
      m.editor().on('contextmenu', (p) => void menus.push(p))
      call('onResponderGrant', ev([t(0, 50, 50)]))
      await act(async () => void vi.advanceTimersByTime(2000))
      expect(menus).toHaveLength(1)
      call('onResponderRelease', ev([], [t(0, 50, 50)]))
      call('onResponderGrant', ev([t(0, 60, 60)]))
      call('onResponderTerminate', ev([], [t(0, 60, 60)]))
      await act(async () => void vi.advanceTimersByTime(2000))
      expect(menus).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('React Native lifecycle', () => {
  it('StrictMode mount does not dispose the live editor', async () => {
    const { root } = setup()
    mounted.push(root)
    let handle: CanvasFlowViewHandle | null = null
    await act(async () =>
      root.render(
        <StrictMode>
          <CanvasFlowView ref={(h) => void (handle = h ?? handle)} />
        </StrictMode>,
      ),
    )
    await act(async () => void (await Promise.resolve()))
    await new Promise((r) => setTimeout(r, 0))
    expect(handle!.editor.disposed).toBe(false)
    await layout()
    const calls = spyDispatch(handle!.editor)
    call('onResponderGrant', ev([t(0, 5, 5)]))
    expect(calls).toHaveLength(1)
  })

  it('under StrictMode every editor the view makes is disposed, the discarded duplicate of the double render included', async () => {
    const live = new Set<number>()
    let n = 0
    const plugin = {
      id: 'probe',
      setup: () => {
        const id = ++n
        live.add(id)
        return () => void live.delete(id)
      },
    }
    const { root } = setup()
    mounted.push(root)
    await act(async () => root.render(<StrictMode><CanvasFlowView plugins={[plugin as never]} /></StrictMode>))
    await act(async () => void (await Promise.resolve()))
    await new Promise((r) => setTimeout(r, 0))
    // One editor serves the mounted view; any other made along the way (the double render) is gone already.
    expect(live.size).toBe(1)
    expect(n).toBe(1)
    await act(async () => root.unmount())
    mounted = []
    await new Promise((r) => setTimeout(r, 0))
    expect(live.size).toBe(0)
  })

  it('mounting the same element again after an unmount makes a fresh editor', async () => {
    const { root } = setup()
    mounted.push(root)
    const editors: Editor[] = []
    const probe = createElement(CanvasFlowView as never, { plugins: [{ id: 'p', setup: (e: Editor) => void editors.push(e) }] })
    await act(async () => root.render(<StrictMode>{probe}</StrictMode>))
    await act(async () => root.unmount())
    mounted = []
    await new Promise((r) => setTimeout(r, 0))
    const second = setup()
    mounted.push(second.root)
    await act(async () => second.root.render(<StrictMode>{probe}</StrictMode>))
    await new Promise((r) => setTimeout(r, 0))
    expect(editors).toHaveLength(2)
    expect(editors[0]).not.toBe(editors[1])
    expect(editors[0]!.disposed).toBe(true)
    expect(editors[1]!.disposed).toBe(false)
  })

  it('one element placed twice in a tree gives each view an editor of its own', async () => {
    const { root } = setup()
    mounted.push(root)
    const editors: Editor[] = []
    const probe = createElement(CanvasFlowView as never, { plugins: [{ id: 'twice', setup: (e: Editor) => void editors.push(e) }] })
    await act(async () => root.render(createElement(Fragment, null, probe, probe)))
    await new Promise((r) => setTimeout(r, 0))
    // Both renders found the same props object; only a view that owns its editor may keep it.
    const live = new Set(editors.filter((e) => !e.disposed))
    expect(live.size).toBe(2)
    await act(async () => root.unmount())
    mounted = []
    await new Promise((r) => setTimeout(r, 0))
    expect(editors.every((e) => e.disposed)).toBe(true)
  })

  it('unmount disposes the owned editor but not an external one', async () => {
    const owned = await mountOwned()
    const ownedEditor = owned.editor()
    await act(async () => owned.root.unmount())
    mounted = []
    await act(async () => void (await Promise.resolve()))
    await new Promise((r) => setTimeout(r, 0))
    expect(ownedEditor.disposed).toBe(true)

    const external = createEditor()
    const { root } = setup()
    await act(async () => root.render(<CanvasFlowView editor={external} />))
    await act(async () => root.unmount())
    await new Promise((r) => setTimeout(r, 0))
    expect(external.disposed).toBe(false)
    external.dispose()
  })

  it('changing from an owned to an external editor disposes the owned one', async () => {
    const m = await mountOwned()
    const ownedEditor = m.editor()
    const external = createEditor()
    await act(async () => m.root.render(m.view({ editor: external })))
    await new Promise((r) => setTimeout(r, 0))
    expect(ownedEditor.disposed).toBe(true)
    expect(external.disposed).toBe(false)
    external.dispose()
  })

  it('follows the readonly prop', async () => {
    const m = await mountOwned({ readonly: false })
    expect(m.editor().isReadonly).toBe(false)
    await act(async () => m.root.render(m.view({ readonly: true })))
    expect(m.editor().isReadonly).toBe(true)
    await act(async () => m.root.render(m.view({ readonly: false })))
    expect(m.editor().isReadonly).toBe(false)
  })
})

describe('React Native fonts', () => {
  it('re-renders text with a changed fonts prop', async () => {
    const m = await mountOwned({ fonts: { hand: 'Alpha' } })
    await act(async () => void m.editor().createShape({ type: 'text', x: 10, y: 10, props: { text: 'hello' } }))
    expect(rn.fonts.at(-1)).toBe('Alpha')
    await act(async () => m.root.render(m.view({ fonts: { hand: 'Beta' } })))
    expect(rn.fonts.at(-1)).toBe('Beta')
    // An equal inline object does not rebuild the paint context.
    const n = rn.fonts.length
    await act(async () => m.root.render(m.view({ fonts: { hand: 'Beta' } })))
    expect(rn.fonts.length).toBe(n)
  })
})

describe('React Native drawing', () => {
  const texts = (host: ParentNode) => Array.from(host.querySelectorAll('[data-svg="TSpan"], [data-svg="Text"]'), (el) => el.textContent)

  it('draws the shapes near the view and drops the others, hidden ones never', async () => {
    const m = await mountOwned()
    const e = m.editor()
    const text = (x: number, label: string) => ({ type: 'text' as const, x, y: 20, props: { text: label } })
    let far = ''
    await act(async () => {
      e.createShape(text(20, 'near'))
      far = e.createShape(text(5000, 'far'))
      const parent = e.createShape({ type: 'frame', x: 60, y: 60, props: { w: 100, h: 80 } } as never)
      e.createShape({ ...text(10, 'child'), parentId: parent } as never)
    })
    expect(texts(document)).toContain('near')
    expect(texts(document)).toContain('child')
    expect(texts(document)).not.toContain('far')
    await act(async () => e.setCamera({ x: -4950, y: 0, z: 1 }))
    expect(texts(document)).toContain('far')
    expect(texts(document)).not.toContain('near')
    await act(async () => e.deleteShapes([far]))
    expect(texts(document)).not.toContain('far')
  })

  it('a camera move over the same shapes renders none of them again', async () => {
    const m = await mountOwned()
    const e = m.editor()
    await act(async () => void e.createShapes([0, 1, 2].map((i) => ({ type: 'text' as const, x: 20 + i * 60, y: 20, props: { text: `t${i}` } }))))
    const n = rn.fonts.length
    await act(async () => e.setCamera({ x: 12, y: 7, z: 1.1 }))
    expect(rn.fonts.length).toBe(n)
    // A change to one of them renders that one.
    await act(async () => e.updateShapes([{ id: e.getCurrentPageShapes()[1]!.id, props: { text: 'changed' } } as never]))
    expect(rn.fonts.length).toBe(n + 1)
    expect(texts(document)).toContain('changed')
  })

  it('draws labels that follow the direction of the document again when it flips', async () => {
    const m = await mountOwned()
    const e = m.editor()
    await act(async () => void e.createShape({ type: 'text', x: 20, y: 20, props: { text: '123' } }))
    const n = rn.fonts.length
    await act(async () => e.setDirection('rtl'))
    expect(rn.fonts.length).toBeGreaterThan(n)
  })
})

describe('React Native accessibility', () => {
  it('labels the drawing surface, not the root, so toolbars and the text input stay reachable by screen readers', async () => {
    await mountOwned()
    // An accessible parent is one element to VoiceOver and TalkBack: its children could not be focused.
    expect((rn.root as unknown as Record<string, unknown>).accessible).toBeFalsy()
    expect(rn.responder).toMatchObject({ accessible: true, accessibilityLabel: 'Canvas' })
  })
})

describe('React Native size and editor changes', () => {
  it('tells a replacement editor the size of the view, since no new layout comes for it', async () => {
    const first = createEditor()
    const second = createEditor()
    const { root } = setup()
    mounted.push(root)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor: first })))
    await layout(400, 300)
    expect(first.state.viewport).toEqual({ w: 400, h: 300 })
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor: second })))
    expect(second.state.viewport).toEqual({ w: 400, h: 300 })
    first.dispose()
    second.dispose()
  })

  it('a finger still down when the view unmounts does not stay pressed in an external editor', async () => {
    const editor = createEditor()
    const { root } = setup()
    const calls = spyDispatch(editor)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor })))
    await layout()
    const a = t(0, 100, 100)
    const b = t(1, 200, 100)
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a, b], [b]))
    expect(editor.inputs.isPinching).toBe(true)
    await act(async () => root.unmount())
    expect(names(calls).filter((n) => n.startsWith('pointer_cancel')).sort()).toEqual(['pointer_cancel:1', 'pointer_cancel:2'])
    expect(editor.inputs.isPinching).toBe(false)
    editor.dispose()
  })
})

describe('React Native reduced motion', () => {
  it('follows the system setting, at mount and when it changes, and stops listening on unmount', async () => {
    rn.reduceMotion.enabled = true
    const m = await mountOwned()
    const editor = m.editor()
    await act(async () => void (await Promise.resolve()))
    expect(editor.state.reduceMotion).toBe(true)
    await act(async () => rn.reduceMotion.listener!(false))
    expect(editor.state.reduceMotion).toBe(false)
    await act(async () => rn.reduceMotion.listener!(true))
    expect(editor.state.reduceMotion).toBe(true)
    await act(async () => m.root.unmount())
    mounted = []
    expect(rn.reduceMotion.removed).toBeGreaterThan(0)
  })
})

describe('React Native system color scheme', () => {
  it('starts in the system scheme, follows it when it changes, and stops listening on unmount', async () => {
    rn.scheme.value = 'dark'
    const m = await mountOwned()
    const editor = m.editor()
    expect(editor.state.theme).toBe('dark')
    await act(async () => rn.scheme.listener!({ colorScheme: 'light' }))
    expect(editor.state.theme).toBe('light')
    await act(async () => rn.scheme.listener!({ colorScheme: 'dark' }))
    expect(editor.state.theme).toBe('dark')
    // No preference reported: light.
    await act(async () => rn.scheme.listener!({ colorScheme: null }))
    expect(editor.state.theme).toBe('light')
    await act(async () => m.root.unmount())
    mounted = []
    expect(rn.scheme.removed).toBe(rn.scheme.added)
    expect(rn.scheme.added).toBeGreaterThan(0)
  })

  it('stops following once the user picks a theme with the action, like the web', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    expect(editor.state.theme).toBe('light')
    editor.actions.run('toggle-dark-mode')
    expect(editor.state.theme).toBe('dark')
    await act(async () => rn.scheme.listener!({ colorScheme: 'light' }))
    expect(editor.state.theme).toBe('dark')
  })

  it('followSystemTheme={false} starts light and ignores the system; initialState.theme wins at start', async () => {
    rn.scheme.value = 'dark'
    const off = await mountOwned({ followSystemTheme: false })
    expect(off.editor().state.theme).toBe('light')
    await act(async () => rn.scheme.listener!({ colorScheme: 'dark' }))
    expect(off.editor().state.theme).toBe('light')
    await act(async () => off.root.unmount())
    mounted = []
    const explicit = await mountOwned({ initialState: { theme: 'light' } })
    expect(explicit.editor().state.theme).toBe('light')
  })

  it('an external editor follows later changes too, and the prop can change while mounted', async () => {
    const editor = createEditor()
    const { root } = setup()
    mounted.push(root)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor })))
    await act(async () => rn.scheme.listener!({ colorScheme: 'dark' }))
    expect(editor.state.theme).toBe('dark')
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor, followSystemTheme: false })))
    await act(async () => rn.scheme.listener!({ colorScheme: 'light' }))
    expect(editor.state.theme).toBe('dark')
  })
})

describe('React Native text editing', () => {
  it('opens the input with the text of the shape being edited, not the text of the one edited before', async () => {
    const editor = createEditor()
    const a = editor.createShape({ type: 'geo', x: 0, y: 0, props: { text: 'alpha', w: 200, h: 100 } })
    const b = editor.createShape({ type: 'geo', x: 300, y: 0, props: { text: 'beta', w: 200, h: 100 } })
    const { root } = setup()
    mounted.push(root)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor })))
    await layout()
    await act(async () => editor.startEditing(a))
    expect(rn.inputValues.at(0)).toBe('alpha')
    await act(async () => editor.stopEditing())
    rn.inputValues = []
    await act(async () => editor.startEditing(b))
    // Every render of the input, the first included, shows beta.
    expect(rn.inputValues.length).toBeGreaterThan(0)
    expect(new Set(rn.inputValues)).toEqual(new Set(['beta']))
    editor.dispose()
  })
})

// ---- Pointer events (pen versus finger, palm rejection) ----

type PointerKind = 'touch' | 'pen' | 'mouse'
const pev = (pointerId: number, pointerType: PointerKind, x: number, y: number, extra: Record<string, unknown> = {}) => ({
  nativeEvent: { pointerId, pointerType, offsetX: x, offsetY: y, clientX: x, clientY: y, pressure: 0, button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...extra },
})
const ptr = (name: 'Down' | 'Move' | 'Up' | 'Cancel', e: unknown) => {
  rn.responder![`onPointer${name}`]!(e)
}
type Full = Dispatched & { pointerType: string; point: { x: number; y: number; z?: number } }
const full = (calls: Dispatched[]) => calls as Full[]

describe('React Native pointer events', () => {
  it('a pen draws with pen semantics and pressure, then a finger pans (pen mode), like the web', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    editor.setTool('draw')
    const calls = spyDispatch(editor)
    expect(editor.state.isPenMode).toBe(false)
    ptr('Down', pev(9, 'pen', 100, 100, { pressure: 0.3 }))
    expect(editor.state.isPenMode).toBe(true)
    ptr('Move', pev(9, 'pen', 140, 120, { pressure: 0.7 }))
    ptr('Move', pev(9, 'pen', 180, 140, { pressure: 0.9 }))
    ptr('Up', pev(9, 'pen', 180, 140))
    expect(editor.getCurrentPageShapes().filter((s) => s.type === 'draw')).toHaveLength(1)
    expect(full(calls).every((c) => c.pointerType === 'pen' && c.pointerId === 9)).toBe(true)
    expect(full(calls).map((c) => c.point.z)).toEqual([0.3, 0.7, 0.9, undefined])
    expect(editor.inputs.isPointing).toBe(false)

    // The finger pans, it does not draw.
    const cam = { ...editor.camera }
    ptr('Down', pev(1, 'touch', 200, 200))
    ptr('Move', pev(1, 'touch', 230, 260))
    ptr('Up', pev(1, 'touch', 230, 260))
    expect(editor.getCurrentPageShapes().filter((s) => s.type === 'draw')).toHaveLength(1)
    expect(editor.camera.x).not.toBe(cam.x)
    expect(editor.camera.y).not.toBe(cam.y)
    expect(editor.camera.z).toBe(cam.z)
    expect(full(calls).filter((c) => c.pointerId === 1).every((c) => c.pointerType === 'touch')).toBe(true)
  })

  it('ignores a palm that lands while the pen is down, from its down to its up', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    editor.setTool('draw')
    const calls = spyDispatch(editor)
    ptr('Down', pev(9, 'pen', 100, 100, { pressure: 0.5 }))
    const cam = { ...editor.camera }
    ptr('Down', pev(3, 'touch', 120, 300))
    ptr('Move', pev(3, 'touch', 130, 330))
    ptr('Move', pev(9, 'pen', 150, 110, { pressure: 0.5 }))
    // A second palm finger would pinch if it counted.
    ptr('Down', pev(4, 'touch', 160, 300))
    ptr('Move', pev(4, 'touch', 260, 300))
    ptr('Up', pev(3, 'touch', 130, 330))
    ptr('Up', pev(4, 'touch', 260, 300))
    ptr('Up', pev(9, 'pen', 150, 110))
    expect(full(calls).filter((c) => c.pointerType === 'touch')).toEqual([])
    expect(editor.camera).toMatchObject(cam)
    expect(editor.inputs.isPinching).toBe(false)
    expect(editor.getCurrentPageShapes().filter((s) => s.type === 'draw')).toHaveLength(1)
    // The palm is gone: the next finger counts again.
    ptr('Down', pev(3, 'touch', 50, 50))
    ptr('Move', pev(3, 'touch', 80, 90))
    ptr('Up', pev(3, 'touch', 80, 90))
    expect(editor.camera.x).not.toBe(cam.x)
  })

  it('keeps ignoring a touch that started during the stroke after the pen lifts', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    ptr('Down', pev(9, 'pen', 100, 100))
    ptr('Down', pev(3, 'touch', 120, 300))
    ptr('Up', pev(9, 'pen', 100, 100))
    ptr('Move', pev(3, 'touch', 130, 330))
    ptr('Up', pev(3, 'touch', 130, 330))
    expect(full(calls).filter((c) => c.pointerType === 'touch')).toEqual([])
  })

  it('a pen that lands on a resting palm takes over: the finger is canceled and stays ignored', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    editor.setTool('draw')
    const calls = spyDispatch(editor)
    ptr('Down', pev(3, 'touch', 120, 300))
    ptr('Move', pev(3, 'touch', 125, 310))
    ptr('Down', pev(9, 'pen', 100, 100, { pressure: 0.4 }))
    expect(names(calls)).toEqual(['pointer_down:3', 'pointer_move:3', 'pointer_cancel:3', 'pointer_down:9'])
    ptr('Move', pev(3, 'touch', 130, 330))
    ptr('Move', pev(9, 'pen', 150, 110, { pressure: 0.4 }))
    ptr('Up', pev(9, 'pen', 150, 110))
    ptr('Up', pev(3, 'touch', 130, 330))
    expect(names(calls).slice(4)).toEqual(['pointer_move:9', 'pointer_up:9'])
    expect(editor.getCurrentPageShapes().filter((s) => s.type === 'draw')).toHaveLength(1)
  })

  it('a pen that went quiet without an up does not reject fingers forever', async () => {
    vi.useFakeTimers()
    try {
      const m = await mountOwned()
      const editor = m.editor()
      const calls = spyDispatch(editor)
      ptr('Down', pev(9, 'pen', 100, 100))
      await act(async () => void vi.advanceTimersByTime(6000))
      ptr('Down', pev(3, 'touch', 50, 50))
      expect(names(calls)).toEqual(['pointer_down:9', 'pointer_cancel:9', 'pointer_down:3'])
      ptr('Up', pev(3, 'touch', 50, 50))
    } finally {
      vi.useRealTimers()
    }
  })

  it('maps types and positions like the web: a finger is a touch with pressure 0.5, positions are the view\'s own', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    // Pressure 0 on a pen is "unreported" (0.5), as on the web; a finger's pressure is never taken.
    ptr('Down', pev(9, 'pen', 10, 20, { pressure: 0 }))
    ptr('Up', pev(9, 'pen', 10, 20))
    ptr('Down', pev(1, 'touch', 30, 40, { pressure: 1 }))
    ptr('Up', pev(1, 'touch', 30, 40))
    // No offset: the window position minus the measured origin.
    rn.windowOrigin = { x: 5, y: 7 }
    ptr('Down', pev(2, 'touch', 0, 0, { offsetX: undefined, offsetY: undefined, clientX: 65, clientY: 87 }))
    ptr('Up', pev(2, 'touch', 0, 0, { offsetX: undefined, offsetY: undefined, clientX: 65, clientY: 87 }))
    const f = full(calls)
    expect(f[0]).toMatchObject({ pointerType: 'pen', point: { x: 10, y: 20, z: 0.5 } })
    expect(f[2]).toMatchObject({ pointerType: 'touch', point: { x: 30, y: 40, z: 0.5 } })
    expect(f[4]).toMatchObject({ pointerType: 'touch' })
    // The origin is measured on the down itself, so the first fallback may still use the old one; the second is exact.
    ptr('Down', pev(2, 'touch', 0, 0, { offsetX: undefined, offsetY: undefined, clientX: 65, clientY: 87 }))
    expect(full(calls).at(-1)!.point).toMatchObject({ x: 60, y: 80 })
    ptr('Up', pev(2, 'touch', 0, 0, { offsetX: undefined, offsetY: undefined, clientX: 65, clientY: 87 }))
    // A pointer with no usable position is dropped, not sent as NaN.
    const before = calls.length
    ptr('Down', pev(5, 'touch', 0, 0, { offsetX: undefined, offsetY: undefined, clientX: undefined, clientY: undefined }))
    expect(calls.length).toBe(before)
    expect(editor.inputs.isPointing).toBe(false)
  })

  it('a hovering pen turns pen mode on, but a hover never moves a camera that a finger pans', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    ptr('Move', pev(9, 'pen', 100, 100))
    expect(editor.state.isPenMode).toBe(true)
    const calls = spyDispatch(editor)
    ptr('Down', pev(1, 'touch', 200, 200))
    ptr('Move', pev(9, 'pen', 400, 10))
    ptr('Move', pev(1, 'touch', 210, 210))
    ptr('Up', pev(1, 'touch', 210, 210))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_move:1', 'pointer_up:1'])
    // A touch that is not down sends nothing.
    ptr('Move', pev(1, 'touch', 220, 220))
    expect(calls).toHaveLength(3)
  })

  it('the pointerType prop still forces the type of every contact', async () => {
    const m = await mountOwned({ pointerType: 'pen' })
    const calls = spyDispatch(m.editor())
    ptr('Down', pev(1, 'touch', 10, 10, { pressure: 0.6 }))
    ptr('Up', pev(1, 'touch', 10, 10))
    expect(full(calls).map((c) => c.pointerType)).toEqual(['pen', 'pen'])
    expect(calls[0]!.point).toMatchObject({ z: 0.6 })
    // One view at a time: the mock hands out the props of the view that rendered last.
    await act(async () => mounted.pop()!.unmount())
    const t2 = await mountOwned({ pointerType: 'touch' })
    const calls2 = spyDispatch(t2.editor())
    ptr('Down', pev(9, 'pen', 10, 10, { pressure: 0.6 }))
    ptr('Up', pev(9, 'pen', 10, 10))
    expect(full(calls2).map((c) => c.pointerType)).toEqual(['touch', 'touch'])
    expect(calls2[0]!.point).toMatchObject({ z: 0.5 })
  })

  it('two fingers pinch the camera, each its own pointer, and the pinch ends when both lift', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    ptr('Down', pev(1, 'touch', 100, 100))
    ptr('Down', pev(2, 'touch', 200, 100))
    expect(editor.inputs.isPinching).toBe(true)
    const z0 = editor.camera.z
    ptr('Move', pev(1, 'touch', 50, 100))
    ptr('Move', pev(2, 'touch', 250, 100))
    expect(editor.camera.z).toBeGreaterThan(z0)
    ptr('Up', pev(2, 'touch', 250, 100))
    ptr('Up', pev(1, 'touch', 50, 100))
    expect(editor.inputs.isPinching).toBe(false)
    expect(names(calls).filter((n) => n.startsWith('pointer_down'))).toEqual(['pointer_down:1', 'pointer_down:2'])
  })

  it('pinch works in pen mode too', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    ptr('Move', pev(9, 'pen', 1, 1))
    ptr('Down', pev(1, 'touch', 100, 100))
    ptr('Down', pev(2, 'touch', 200, 100))
    const z0 = editor.camera.z
    ptr('Move', pev(1, 'touch', 50, 100))
    ptr('Move', pev(2, 'touch', 250, 100))
    expect(editor.camera.z).toBeGreaterThan(z0)
    ptr('Up', pev(1, 'touch', 50, 100))
    ptr('Up', pev(2, 'touch', 250, 100))
    expect(editor.inputs.isPinching).toBe(false)
  })

  it('a held contact opens the context menu (a pen too), and a canceled one does not', async () => {
    vi.useFakeTimers()
    try {
      const m = await mountOwned()
      const menus: unknown[] = []
      m.editor().on('contextmenu', (p) => void menus.push(p))
      ptr('Down', pev(1, 'touch', 50, 50))
      await act(async () => void vi.advanceTimersByTime(2000))
      expect(menus).toHaveLength(1)
      ptr('Up', pev(1, 'touch', 50, 50))
      ptr('Down', pev(1, 'touch', 60, 60))
      ptr('Cancel', pev(1, 'touch', 60, 60))
      await act(async () => void vi.advanceTimersByTime(2000))
      expect(menus).toHaveLength(1)
      ptr('Down', pev(9, 'pen', 70, 70))
      await act(async () => void vi.advanceTimersByTime(2000))
      expect(menus).toHaveLength(2)
      ptr('Up', pev(9, 'pen', 70, 70))
    } finally {
      vi.useRealTimers()
    }
  })

  it('pointercancel releases the contact in the editor, and the next one works', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    ptr('Down', pev(1, 'touch', 100, 100))
    ptr('Down', pev(2, 'touch', 200, 100))
    expect(editor.inputs.isPinching).toBe(true)
    ptr('Cancel', pev(1, 'touch', 100, 100))
    ptr('Cancel', pev(2, 'touch', 200, 100))
    expect(editor.inputs.isPinching).toBe(false)
    expect(names(calls).filter((n) => n.startsWith('pointer_cancel'))).toEqual(['pointer_cancel:1', 'pointer_cancel:2'])
    // A cancel for something not tracked sends nothing.
    ptr('Cancel', pev(1, 'touch', 100, 100))
    expect(calls).toHaveLength(4)
    ptr('Down', pev(1, 'touch', 10, 10))
    expect(editor.inputs.isPointing).toBe(true)
    ptr('Up', pev(1, 'touch', 10, 10))
  })

  it('a down for an id still tracked (its up was lost) starts over instead of sticking', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    ptr('Down', pev(1, 'touch', 10, 10))
    ptr('Down', pev(1, 'touch', 20, 20))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_cancel:1', 'pointer_down:1'])
    ptr('Up', pev(1, 'touch', 20, 20))
    expect(editor.inputs.isPointing).toBe(false)
  })

  it('unmount releases every tracked pointer, a rejected one included, in an external editor', async () => {
    const editor = createEditor()
    const { root } = setup()
    const calls = spyDispatch(editor)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor, inputEvents: 'auto' })))
    await layout()
    ptr('Down', pev(9, 'pen', 100, 100))
    ptr('Down', pev(3, 'touch', 120, 300))
    expect(editor.inputs.isPointing).toBe(true)
    await act(async () => root.unmount())
    expect(names(calls).filter((n) => n.startsWith('pointer_cancel'))).toEqual(['pointer_cancel:9'])
    expect(editor.inputs.isPointing).toBe(false)
    // Two fingers: both canceled.
    const second = setup()
    mounted.push(second.root)
    await act(async () => second.root.render(createElement(CanvasFlowView as never, { editor, inputEvents: 'auto' })))
    await layout()
    ptr('Down', pev(1, 'touch', 100, 100))
    ptr('Down', pev(2, 'touch', 200, 100))
    expect(editor.inputs.isPinching).toBe(true)
    await act(async () => second.root.unmount())
    expect(editor.inputs.isPinching).toBe(false)
    expect(names(calls).filter((n) => n.startsWith('pointer_cancel'))).toEqual(['pointer_cancel:9', 'pointer_cancel:1', 'pointer_cancel:2'])
    editor.dispose()
  })

  it('swapping the editor releases the old editor\'s pointers, and the new one starts clean', async () => {
    const a = createEditor()
    const b = createEditor()
    const { root } = setup()
    mounted.push(root)
    const callsA = spyDispatch(a)
    const callsB = spyDispatch(b)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor: a, inputEvents: 'auto' })))
    await layout()
    ptr('Down', pev(9, 'pen', 100, 100))
    expect(a.inputs.isPointing).toBe(true)
    await act(async () => root.render(createElement(CanvasFlowView as never, { editor: b, inputEvents: 'auto' })))
    await layout()
    expect(a.inputs.isPointing).toBe(false)
    expect(names(callsA)).toEqual(['pointer_down:9', 'pointer_cancel:9'])
    // The pen's later events belong to nobody: nothing reaches the new editor.
    ptr('Up', pev(9, 'pen', 100, 100))
    expect(callsB).toHaveLength(0)
    a.dispose()
    b.dispose()
  })

  it('a touch rejected as a palm is forgotten when the view unmounts or the pen is canceled', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    ptr('Down', pev(9, 'pen', 100, 100))
    ptr('Down', pev(3, 'touch', 120, 300))
    ptr('Cancel', pev(9, 'pen', 100, 100))
    ptr('Cancel', pev(3, 'touch', 120, 300))
    // The same ids are usable again.
    ptr('Down', pev(3, 'touch', 120, 300))
    ptr('Up', pev(3, 'touch', 120, 300))
    expect(names(calls)).toEqual(['pointer_down:9', 'pointer_cancel:9', 'pointer_down:3', 'pointer_up:3'])
  })
})

describe('React Native input systems', () => {
  it('without pointer events the responder path works exactly as before (auto mode)', async () => {
    const m = await mountOwned()
    const calls = spyDispatch(m.editor())
    const a = t(0, 50, 60)
    call('onResponderGrant', ev([a]))
    call('onResponderMove', ev([{ ...a, pageX: 70, pageY: 80 }]))
    call('onResponderRelease', ev([], [a]))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_move:1', 'pointer_up:1'])
    expect(full(calls).every((c) => c.pointerType === 'touch')).toBe(true)
  })

  it('once a pointer event has arrived, the responder events of the same contact dispatch nothing', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    const a = t(0, 50, 60)
    // Pointer events first (the usual order), the responder events follow for the same contact.
    ptr('Down', pev(1, 'touch', 50, 60))
    call('onResponderGrant', ev([a]))
    call('onResponderStart', ev([a]))
    ptr('Move', pev(1, 'touch', 70, 80))
    call('onResponderMove', ev([{ ...a, pageX: 70, pageY: 80 }]))
    ptr('Up', pev(1, 'touch', 70, 80))
    call('onResponderEnd', ev([], [a]))
    call('onResponderRelease', ev([], [a]))
    call('onResponderTerminate', ev([], [a]))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_move:1', 'pointer_up:1'])
    expect(editor.inputs.isPointing).toBe(false)
    // And the responder never gets the view back: a later responder-only contact is not dispatched.
    call('onResponderGrant', ev([t(0, 5, 5)]))
    call('onResponderRelease', ev([], [t(0, 5, 5)]))
    expect(calls).toHaveLength(3)
  })

  it('when the responder grant races ahead of the first pointer event, that contact is not delivered twice', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    const a = t(0, 50, 60)
    call('onResponderGrant', ev([a]))
    expect(editor.inputs.isPointing).toBe(true)
    ptr('Down', pev(1, 'touch', 50, 60))
    // The responder's contact is canceled; the pointer path takes the contact from its own down.
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_cancel:1', 'pointer_down:1'])
    call('onResponderMove', ev([{ ...a, pageX: 70, pageY: 80 }]))
    ptr('Move', pev(1, 'touch', 70, 80))
    call('onResponderRelease', ev([], [a]))
    ptr('Up', pev(1, 'touch', 70, 80))
    expect(names(calls).slice(3)).toEqual(['pointer_move:1', 'pointer_up:1'])
    expect(editor.inputs.isPointing).toBe(false)
  })

  it('the default is the responder path: pointer events are ignored until an app opts in', async () => {
    const m = await mountOwned({ inputEvents: undefined })
    // No pointer handlers are attached at all, so a build that has pointer events behaves exactly as before.
    expect(rn.responder!.onPointerDown).toBeUndefined()
    const calls = spyDispatch(m.editor())
    call('onResponderGrant', ev([t(0, 5, 5)]))
    call('onResponderRelease', ev([], [t(0, 5, 5)]))
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_up:1'])
  })

  it('inputEvents="responder" ignores pointer events; "pointer" ignores responder events from the start', async () => {
    const r = await mountOwned({ inputEvents: 'responder' })
    const rc = spyDispatch(r.editor())
    expect(rn.responder!.onPointerDown).toBeUndefined()
    call('onResponderGrant', ev([t(0, 5, 5)]))
    call('onResponderRelease', ev([], [t(0, 5, 5)]))
    expect(names(rc)).toEqual(['pointer_down:1', 'pointer_up:1'])
    await act(async () => mounted.pop()!.unmount())

    const p = await mountOwned({ inputEvents: 'pointer' })
    const pc = spyDispatch(p.editor())
    call('onResponderGrant', ev([t(0, 5, 5)]))
    call('onResponderRelease', ev([], [t(0, 5, 5)]))
    expect(pc).toHaveLength(0)
    ptr('Down', pev(7, 'pen', 5, 5))
    ptr('Up', pev(7, 'pen', 5, 5))
    expect(names(pc)).toEqual(['pointer_down:7', 'pointer_up:7'])
  })

  it('changing inputEvents mid-gesture releases the contact of the old path', async () => {
    const m = await mountOwned()
    const editor = m.editor()
    const calls = spyDispatch(editor)
    call('onResponderGrant', ev([t(0, 5, 5)]))
    expect(editor.inputs.isPointing).toBe(true)
    await act(async () => m.root.render(m.view({ inputEvents: 'pointer' })))
    expect(editor.inputs.isPointing).toBe(false)
    expect(names(calls)).toEqual(['pointer_down:1', 'pointer_cancel:1'])
  })

  it('works under StrictMode', async () => {
    const { root } = setup()
    mounted.push(root)
    let handle: CanvasFlowViewHandle | null = null
    await act(async () => root.render(createElement(StrictMode, null, createElement(CanvasFlowView as never, { inputEvents: 'auto', ref: (h: CanvasFlowViewHandle | null) => void (handle = h ?? handle) }))))
    await layout()
    const calls = spyDispatch(handle!.editor)
    ptr('Down', pev(9, 'pen', 10, 10))
    ptr('Up', pev(9, 'pen', 10, 10))
    expect(names(calls)).toEqual(['pointer_down:9', 'pointer_up:9'])
  })
})
