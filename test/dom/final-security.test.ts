// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((c) => c()))
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const tick = async () => {
  await new Promise((r) => setTimeout(r, 5))
  await frame()
  await frame()
}

function setup() {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app, { toolbar: false })
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
    el.remove()
  })
  return { app, root: app.root.querySelector<HTMLElement>('.cfu-root')!, editor: app.editor }
}

describe('style panel', () => {
  it('a document color that is not a plain hex never reaches the swatch CSS variable', async () => {
    const { editor, root } = setup()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })
    editor.updateShape({ id, props: { color: '#fff url(https://evil.example/p.png)' } })
    editor.setSelectedIds([id])
    await tick()
    const wrap = root.querySelector<HTMLElement>('.cfu-style-panel .cfu-custom-color')!
    expect(wrap).not.toBeNull()
    expect(wrap.classList.contains('cfu-checked')).toBe(false)
    expect(wrap.getAttribute('style') ?? '').not.toContain('evil')
  })

  it('a plain hex color still shows as the custom swatch', async () => {
    const { editor, root } = setup()
    const id = editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })
    editor.updateShape({ id, props: { color: '#12ab34' } })
    editor.setSelectedIds([id])
    await tick()
    expect(root.querySelector('.cfu-style-panel .cfu-custom-color.cfu-checked')).not.toBeNull()
  })
})

describe('embed sandbox', () => {
  const mounted = (url: string) => {
    const { editor } = setup()
    const id = editor.createShape({ type: 'embed', x: 0, y: 0, props: { url, w: 200, h: 100 } })
    const shape = editor.getShape(id)!
    const node = editor.getShapeUtil(shape).render(shape, { isExport: false, isEditing: false } as never) as { children: { type: string; mount?: (c: unknown) => void }[] }
    const html = node.children.find((c) => c.type === 'html')!
    const div = document.createElement('div')
    html.mount!(div)
    return div.querySelector('iframe')!
  }

  it('a page on the app\'s own origin never gets allow-same-origin together with allow-scripts', () => {
    ;(window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('https://app.example.test/board')
    const own = mounted('https://app.example.test/uploads/evil.html')
    expect(own.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(own.getAttribute('sandbox')).toContain('allow-scripts')
    const other = mounted('https://player.example.test/x')
    expect(other.getAttribute('sandbox')).toContain('allow-same-origin')
    expect(other.getAttribute('referrerpolicy')).toBe('no-referrer')
  })
})

describe('dropped files', () => {
  it('a .canvasflow file without records is refused, not thrown on', async () => {
    const { editor } = setup()
    const { insertDataTransfer } = await import('../../src/dom/external')
    const text = JSON.stringify({ type: 'canvasflow', snapshot: { schemaVersion: 1 } })
    const file = { name: 'x.canvasflow', type: '', size: text.length, text: async () => text }
    const withNull = { name: 'y.canvasflow', type: '', size: 40, text: async () => JSON.stringify({ type: 'canvasflow', snapshot: { records: [null, 5, { typeName: 'page', id: 'page:z' }] } }) }
    const dt = { getData: () => '', files: [file, withNull] } as unknown as DataTransfer
    await expect(insertDataTransfer(editor, dt)).resolves.toEqual([])
  })
})

describe('grid', () => {
  it('a document with a zero, negative or NaN grid size still paints (the grid loop must end)', async () => {
    const { editor } = setup()
    for (const gridSize of [0, -5, NaN, Infinity, 1e-320, 'x' as unknown as number]) {
      editor.updateDocument({ gridSize })
      editor.updateState({ grid: 'dots' })
      await tick()
    }
    expect(editor.getDocument()).toBeDefined()
  })
})
