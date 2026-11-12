// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createFlow, createFlowCanvas, flowStores } from '../../src/svelte'

const hosts: HTMLElement[] = []
function host() {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => {
  hosts.splice(0)
  document.body.innerHTML = ''
})
const read = <T>(store: { subscribe(run: (v: T) => void): () => void }): T => {
  let value!: T
  store.subscribe((v) => (value = v))()
  return value
}

describe('canvasflow/svelte', () => {
  it('the action mounts the canvas and the stores follow it', () => {
    const flow = createFlow()
    const el = host()
    expect(read(flow.editor)).toBeNull()
    const action = flow.action(el, { persistenceKey: undefined })
    expect(el.querySelector('.cf-root')).not.toBeNull()
    expect(el.querySelector('.cfu-root')).not.toBeNull()
    const editor = read(flow.editor)!
    expect(editor).not.toBeNull()
    const count = flow.value((e) => e.getCurrentPageShapes().length)
    const seen: (number | undefined)[] = []
    const off = count.subscribe((v) => seen.push(v))
    editor.createShape({ type: 'geo', x: 0, y: 0 })
    off()
    expect(seen).toEqual([0, 1])
    action.destroy()
    expect(read(flow.editor)).toBeNull()
    expect(read(count)).toBeUndefined()
    expect(el.querySelector('.cf-root')).toBeNull()
  })

  it('a value store waits for the canvas', () => {
    const flow = createFlowCanvas()
    const tool = flow.value((e) => e.state.toolId)
    const seen: (string | undefined)[] = []
    tool.subscribe((v) => seen.push(v))
    expect(seen).toEqual([undefined])
    const action = flow.action(host())
    expect(seen).toEqual([undefined, 'select'])
    flow.editor && read(flow.editor)!.setTool('hand')
    expect(seen.at(-1)).toBe('hand')
    action.destroy()
  })

  it('the headless flow has no UI; events and the ready callback work', () => {
    const flow = createFlowCanvas()
    const el = host()
    let ready = 0
    const events: string[] = []
    flow.on('tool', (t) => events.push(t.id))
    const action = flow.action(el, { onMount: () => void ready++ })
    expect(el.querySelector('.cfu-root')).toBeNull()
    expect(ready).toBe(1)
    read(flow.editor)!.setTool('hand')
    expect(events).toEqual(['hand'])
    action.destroy()
  })

  it('direction can change through update()', () => {
    const flow = createFlowCanvas()
    const action = flow.action(host(), { dir: 'ltr' })
    const editor = read(flow.editor)!
    expect(editor.state.direction).toBe('ltr')
    action.update({ dir: 'rtl' })
    expect(editor.state.direction).toBe('rtl')
    action.destroy()
  })

  it('ready-made stores', () => {
    const flow = createFlowCanvas()
    const stores = flowStores(flow)
    const action = flow.action(host())
    expect(read(stores.tool)).toBe('select')
    expect(read(stores.canUndo)).toBe(false)
    expect(read(stores.selectedIds)).toEqual([])
    expect(read(stores.direction)).toBe('ltr')
    action.destroy()
  })
})
