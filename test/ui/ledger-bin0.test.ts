// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((c) => c())
  localStorage.clear()
})

function setup() {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app)
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
    el.remove()
  })
  return { app, ui, root: app.root }
}

describe('ledger bin0: ui actions', () => {
  it('a PNG export that fails says so instead of leaving an unhandled rejection', async () => {
    const { app, root } = setup()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      app.downloadPng = vi.fn().mockRejectedValue(new Error('Image failed to load'))
      app.editor.actions.run('export-png')
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).not.toHaveBeenCalled()
      expect(root.querySelector('.cfu-toast.cfu-error')?.textContent).toContain('export')
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
