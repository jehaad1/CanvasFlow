// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const setup = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width:800px;height:600px'
  document.body.appendChild(el)
  const app = createCanvasFlow(el)
  return { app, ui: mountUI(app) }
}
const press = (el: Element, type: 'pointerdown' | 'pointerup', clientX: number) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }))

describe('DU3 a toast is only swiped away by a swipe that started on it', () => {
  it('a press that began elsewhere and ends over the toast does not dismiss it', () => {
    vi.useFakeTimers()
    const { ui } = setup()
    ui.toaster.show({ message: 'Deleted', action: { label: 'Undo', run() {} } })
    const toast = ui.ctx.root.querySelector('.cfu-toast')!
    press(toast, 'pointerup', 300)
    vi.advanceTimersByTime(500)
    expect(ui.ctx.root.querySelector('.cfu-toast')).not.toBeNull()
  })

  it('a swipe that starts on the toast still dismisses it', () => {
    vi.useFakeTimers()
    const { ui } = setup()
    ui.toaster.show({ message: 'Saved' })
    const toast = ui.ctx.root.querySelector('.cfu-toast')!
    press(toast, 'pointerdown', 100)
    press(toast, 'pointerup', 200)
    vi.advanceTimersByTime(500)
    expect(ui.ctx.root.querySelector('.cfu-toast')).toBeNull()
  })

  it('one swipe does not leave its start behind for the next stray release', () => {
    vi.useFakeTimers()
    const { ui } = setup()
    ui.toaster.show({ message: 'Saved' })
    const toast = ui.ctx.root.querySelector('.cfu-toast')!
    press(toast, 'pointerdown', 100)
    press(toast, 'pointerup', 110)
    press(toast, 'pointerup', 400)
    vi.advanceTimersByTime(500)
    expect(ui.ctx.root.querySelector('.cfu-toast')).not.toBeNull()
  })
})
