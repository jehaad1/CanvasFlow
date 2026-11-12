// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFlow, insertImageFiles, insertText, laserPath } from '../../src/dom'

const hosts: HTMLElement[] = []
afterEach(() => hosts.splice(0).forEach((h) => h.remove()))
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}

describe('ledger bin1: dom', () => {
  it('pasted text is placed and centered in a single undo step', async () => {
    const app = createCanvasFlow(host())
    const [id] = await insertText(app.editor, 'hello', { x: 400, y: 300 })
    app.editor.undo()
    expect(app.editor.getShape(id!)).toBeUndefined()
    app.destroy()
  })

  it('an empty laser trail draws nothing instead of throwing', () => {
    expect(laserPath([], 0, 'cf-laser')).toBe('')
  })

  it('an image dropped on a frame is created and parented in one undo step', async () => {
    const app = createCanvasFlow(host())
    const frame = app.editor.createShape({ type: 'frame', x: 0, y: 0, props: { w: 4000, h: 4000 } })
    // happy-dom cannot decode images: stand in for the loader the way the browser would answer.
    const OriginalImage = globalThis.Image
    class FakeImage {
      decoding = ''
      naturalWidth = 100
      naturalHeight = 80
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_v: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as { Image: unknown }).Image = FakeImage
    try {
      const ids = await insertImageFiles(app.editor, [new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })], { x: 200, y: 200 })
      expect(ids).toHaveLength(1)
      expect(app.editor.getShape(ids[0]!)!.parentId).toBe(frame)
      app.editor.undo()
      expect(app.editor.getShape(ids[0]!)).toBeUndefined()
    } finally {
      ;(globalThis as { Image: unknown }).Image = OriginalImage
      app.destroy()
    }
  })
})
