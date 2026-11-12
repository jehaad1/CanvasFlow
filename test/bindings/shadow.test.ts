// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createRoot, flushSync, useSignal } from '@shadow-js/core'
import { CanvasFlow, CanvasFlowCanvas, useCanUndo, useSelectedIds, useValue } from '../../src/shadow'
import type { Editor } from '../../src/shadow'

const disposers: (() => void)[] = []
function mount<T>(view: () => T) {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  let result!: T
  const dispose = createRoot((d) => {
    result = view()
    return d
  })
  disposers.push(dispose)
  return { el, result, dispose }
}
afterEach(() => {
  for (const d of disposers.splice(0)) d()
  document.body.innerHTML = ''
})

describe('canvasflow/shadow', () => {
  it('mounts the canvas with the default UI and hands over the editor', () => {
    let editor: Editor | null = null
    const el = document.createElement('div')
    document.body.appendChild(el)
    // The component returns its host: put it in the page, and it mounts.
    const { result } = mount(() => CanvasFlow({ onMount: (e) => void (editor = e) }))
    el.appendChild(result)
    flushSync()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    expect(editor).not.toBeNull()
  })

  it('dir and readonly follow signals read through the props', () => {
    let editor: Editor | null = null
    const el = document.createElement('div')
    document.body.appendChild(el)
    const [readonly, setReadonly] = useSignal(false)
    const [dir, setDir] = useSignal<'auto' | 'rtl'>('auto')
    const { result } = mount(() =>
      CanvasFlowCanvas({
        get readonly() {
          return readonly()
        },
        get dir() {
          return dir()
        },
        onMount: (e) => void (editor = e),
      }),
    )
    el.appendChild(result)
    flushSync()
    expect(editor!.isReadonly).toBe(false)
    setReadonly(true)
    setDir('rtl')
    flushSync()
    expect(editor!.isReadonly).toBe(true)
    expect(editor!.state.direction).toBe('rtl')
    setReadonly(false)
    flushSync()
    expect(editor!.isReadonly).toBe(false)
  })

  it('the headless canvas has no UI', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const { result } = mount(() => CanvasFlowCanvas({}))
    el.appendChild(result)
    flushSync()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).toBeNull()
  })

  it('signals follow the editor', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const state = mount(() => {
      const [editor, setEditor] = useSignal<Editor | null>(null)
      const host = CanvasFlowCanvas({ onMount: (e) => setEditor(e) })
      return { host, editor, shapes: useValue(editor, (e) => e.getCurrentPageShapes().length), selected: useSelectedIds(editor), canUndo: useCanUndo(editor) }
    }).result
    el.appendChild(state.host)
    flushSync()
    expect(state.shapes()).toBe(0)
    const editor = state.editor()!
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    editor.select(id)
    flushSync()
    expect(state.shapes()).toBe(1)
    expect(state.selected()).toEqual([id])
    expect(state.canUndo()).toBe(true)
  })

  it('disposing removes the canvas', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const { result, dispose } = mount(() => CanvasFlow({}))
    el.appendChild(result)
    flushSync()
    expect(el.querySelector('.cf-root')).not.toBeNull()
    dispose()
    expect(el.querySelector('.cf-root')).toBeNull()
  })

  it('class and style follow later changes, and a dropped one is dropped from the element', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const [cls, setCls] = useSignal<string | undefined>('board')
    const [style, setStyle] = useSignal<string | undefined>('color:red')
    const { result } = mount(() =>
      CanvasFlowCanvas({
        get class() {
          return cls()
        },
        get style() {
          return style()
        },
      }),
    )
    el.appendChild(result)
    flushSync()
    expect(result.className).toBe('board')
    expect(result.style.color).toBe('red')
    setCls('other')
    setStyle('color:blue')
    flushSync()
    expect(result.className).toBe('other')
    expect(result.style.color).toBe('blue')
    setCls(undefined)
    setStyle(undefined)
    flushSync()
    expect(result.className).toBe('')
    expect(result.style.color).toBe('')
    expect(result.style.position).toBe('relative')
    // The canvas itself is untouched by the host changes.
    expect(result.querySelectorAll('.cf-root')).toHaveLength(1)
  })
})
