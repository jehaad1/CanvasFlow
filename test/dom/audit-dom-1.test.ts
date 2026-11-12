// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow, insertDataTransfer } from '../../src/dom'

const hosts: HTMLElement[] = []
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => {
  hosts.splice(0).forEach((h) => h.remove())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const dt = (data: Record<string, string>) => ({ getData: (t: string) => data[t] ?? '', files: [], types: Object.keys(data) }) as unknown as DataTransfer

describe('DU1 pasted HTML keeps its line breaks', () => {
  const textOf = async (html: string) => {
    const app = createCanvasFlow(host())
    const ids = await insertDataTransfer(app.editor, dt({ 'text/html': html }))
    const text = (app.editor.getShape(ids[0]!)!.props as { text: string }).text
    app.destroy()
    return text
  }

  it('puts paragraphs, divs and list items on their own lines', async () => {
    expect(await textOf('<p>alpha</p><p>beta</p><div>gamma</div>')).toBe('alpha\nbeta\ngamma')
    expect(await textOf('<ul><li>one</li><li>two</li></ul>')).toBe('one\ntwo')
  })

  it('turns <br> into a line break and does not double the break after nested blocks', async () => {
    expect(await textOf('x<br>y')).toBe('x\ny')
    expect(await textOf('<div><p>a</p></div><div><p>b</p></div>')).toBe('a\nb')
  })

  it('still drops script and style content', async () => {
    expect(await textOf('<p>a</p><script>alert(1)</script><style>p{}</style><p>b</p>')).toBe('a\nb')
  })
})
