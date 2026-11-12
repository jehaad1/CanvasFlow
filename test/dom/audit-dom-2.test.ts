// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { createEditor } from '../../src/core/index'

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



describe('DU2 a provided editor still honors prefers-reduced-motion', () => {
  const media = (reduce: boolean) => (q: string) => ({ matches: q.includes('reduced-motion') ? reduce : false, media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList

  it('turns reduceMotion on when the OS asks for it', () => {
    vi.stubGlobal('matchMedia', media(true))
    window.matchMedia = media(true)
    const editor = createEditor({})
    expect(editor.state.reduceMotion).toBe(false)
    const app = createCanvasFlow(host(), { editor })
    expect(app.editor.state.reduceMotion).toBe(true)
    app.destroy()
    editor.dispose()
  })

  it('leaves a provided editor alone when the OS asks for nothing', () => {
    window.matchMedia = media(false)
    const editor = createEditor({ initialState: { reduceMotion: true } })
    const app = createCanvasFlow(host(), { editor })
    expect(app.editor.state.reduceMotion).toBe(true)
    app.destroy()
    editor.dispose()
  })
})
