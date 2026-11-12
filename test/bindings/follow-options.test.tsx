// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { h, render } from 'preact'
import { act as preactAct } from 'preact/test-utils'
import { createApp, h as vueH, nextTick, ref } from 'vue'
import { createComponent as solidComponent, createRoot as solidRoot, createSignal } from 'solid-js'
import { CanvasFlowCanvas as ReactCanvas } from '../../src/react'
import { CanvasFlowCanvas as PreactCanvas } from '../../src/preact'
import { CanvasFlowCanvas as VueCanvas } from '../../src/vue'
import { CanvasFlowCanvas as SolidCanvas } from '../../src/solid'
import { createFlowCanvas } from '../../src/svelte'
import { followOptions } from '../../src/bindings/shared'
import type { Editor } from '../../src/core'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// One rule for every binding: `dir` and `readonly` follow the latest value, and an omitted value means the default
// ('auto' / false), the way it does on a fresh mount.
type Props = { dir?: 'ltr' | 'rtl'; readonly?: boolean }
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  return el
}
const tick = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => {
  document.body.innerHTML = ''
})

/** Drive `set(props)` through the sequence and read the editor after each step. */
async function exercise(editor: () => Editor, set: (p: Props) => Promise<void>) {
  const seen: { readonly: boolean; dir: string }[] = []
  const read = () => seen.push({ readonly: editor().isReadonly, dir: editor().state.direction })
  await set({ dir: 'rtl', readonly: true })
  read()
  await set({})
  read()
  await set({ dir: 'ltr' })
  read()
  return seen
}

describe('dir and readonly after mount, in every binding', () => {
  it('React', async () => {
    let editor!: Editor
    const root = createRoot(host())
    const view = (p: Props) => <ReactCanvas {...p} onMount={(e) => void (editor = e)} />
    await act(async () => root.render(view({})))
    const seen = await exercise(
      () => editor,
      (p) => act(async () => root.render(view(p))),
    )
    expect(seen).toEqual([
      { readonly: true, dir: 'rtl' },
      { readonly: false, dir: 'ltr' }, // omitted dir = 'auto', which resolves to the page (ltr)
      { readonly: false, dir: 'ltr' },
    ])
    await act(async () => root.unmount())
  })

  it('React keeps what onMount set when the props never changed', async () => {
    let editor!: Editor
    const root = createRoot(host())
    const view = (n: number) => <ReactCanvas key="k" onMount={(e) => void ((editor = e), e.setReadonly(true))} label={`l${n}`} />
    await act(async () => root.render(view(1)))
    await act(async () => root.render(view(2)))
    expect(editor.isReadonly).toBe(true)
    await act(async () => root.unmount())
  })

  it('Preact', async () => {
    let editor!: Editor
    const el = host()
    const view = (p: Props) => h(PreactCanvas, { ...p, onMount: (e: Editor) => void (editor = e) })
    await preactAct(() => render(view({}), el))
    const seen = await exercise(
      () => editor,
      (p) => preactAct(() => render(view(p), el)),
    )
    expect(seen.map((s) => s.readonly)).toEqual([true, false, false])
    expect(seen[0]!.dir).toBe('rtl')
    expect(seen[1]!.dir).toBe('ltr')
    await preactAct(() => render(null, el))
  })

  it('Vue', async () => {
    let editor!: Editor
    const props = ref<Props>({})
    const app = createApp({ render: () => vueH(VueCanvas as never, { ...props.value, onMount: (e: Editor) => (editor = e) }) })
    app.mount(host())
    await nextTick()
    const seen = await exercise(
      () => editor,
      async (p) => {
        props.value = p
        await nextTick()
      },
    )
    expect(seen.map((s) => s.readonly)).toEqual([true, false, false])
    expect(seen.map((s) => s.dir)).toEqual(['rtl', 'ltr', 'ltr'])
    app.unmount()
  })

  it('Solid', async () => {
    let editor!: Editor
    const [props, setProps] = createSignal<Props>({})
    const dispose = solidRoot((d) => {
      const node = solidComponent(SolidCanvas, {
        get dir() {
          return props().dir
        },
        get readonly() {
          return props().readonly
        },
        onMount: (e: Editor) => void (editor = e),
      }) as Node
      host().appendChild(node)
      return d
    })
    await tick()
    const seen = await exercise(
      () => editor,
      async (p) => {
        setProps(p)
        await tick()
      },
    )
    expect(seen.map((s) => s.readonly)).toEqual([true, false, false])
    expect(seen.map((s) => s.dir)).toEqual(['rtl', 'ltr', 'ltr'])
    dispose()
  })

  it('Svelte: update() receives the complete options, so an omitted value is the default', async () => {
    const flow = createFlowCanvas()
    const action = flow.action(host(), { dir: 'rtl', readonly: true })
    let editor!: Editor
    flow.editor.subscribe((e) => e && (editor = e))()
    expect(editor.isReadonly).toBe(true)
    expect(editor.state.direction).toBe('rtl')
    const seen = await exercise(
      () => editor,
      async (p) => action.update(p),
    )
    expect(seen.map((s) => s.readonly)).toEqual([true, false, false])
    expect(seen.map((s) => s.dir)).toEqual(['rtl', 'ltr', 'ltr'])
    action.destroy()
  })
})

describe('followOptions', () => {
  it('writes only what differs from the last applied value', () => {
    const app = { setDirection: vi.fn() }
    const editor = { setReadonly: vi.fn() }
    const follow = followOptions({ app, editor }, { dir: 'rtl' })
    follow({ dir: 'rtl' })
    expect(app.setDirection).not.toHaveBeenCalled()
    expect(editor.setReadonly).not.toHaveBeenCalled()
    follow({ readonly: true })
    expect(app.setDirection).toHaveBeenCalledWith('auto')
    expect(editor.setReadonly).toHaveBeenCalledWith(true)
    follow({})
    expect(editor.setReadonly).toHaveBeenLastCalledWith(false)
  })

  it('an omitted value and its explicit default are the same, so a re-render never undoes an onMount setting', () => {
    const app = { setDirection: vi.fn() }
    const editor = { setReadonly: vi.fn() }
    const follow = followOptions({ app, editor }, {})
    follow({ dir: 'auto', readonly: false })
    expect(app.setDirection).not.toHaveBeenCalled()
    expect(editor.setReadonly).not.toHaveBeenCalled()
  })
})
