// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createEditor } from '../../src/core'
import { memoryStorage } from '../../src/core/persistence'
import { createCanvasFlow } from '../../src/dom'

const hosts: HTMLElement[] = []
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => hosts.splice(0).forEach((h) => h.remove()))

describe('persistenceKey with an editor you provide', () => {
  it('autosaves that editor, and stops when the app is destroyed', async () => {
    const storage = memoryStorage()
    const editor = createEditor()
    const app = createCanvasFlow(host(), { editor, persistenceKey: 'mine', storage })
    expect(app.persistence).not.toBeNull()
    await app.persistence!.loaded
    editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 40, h: 40 } })
    await app.persistence!.flush()
    const saved = storage.data.get('canvasflow:doc:mine')
    expect(saved).toBeTruthy()
    expect(JSON.parse(saved!).records.some((r: { typeName: string }) => r.typeName === 'shape')).toBe(true)

    app.destroy()
    // The editor outlives the app; the app's autosave does not.
    editor.createShape({ type: 'geo', x: 100, y: 0, props: { w: 40, h: 40 } })
    await app.persistence!.flush()
    await new Promise((r) => setTimeout(r, 450))
    expect(storage.data.get('canvasflow:doc:mine')).toBe(saved)
    editor.dispose()
  })

  it('the editor the app creates still autosaves', async () => {
    const storage = memoryStorage()
    const app = createCanvasFlow(host(), { persistenceKey: 'own', storage })
    await app.persistence!.loaded
    app.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 40, h: 40 } })
    await app.persistence!.flush()
    expect(storage.data.has('canvasflow:doc:own')).toBe(true)
    app.destroy()
  })
})
