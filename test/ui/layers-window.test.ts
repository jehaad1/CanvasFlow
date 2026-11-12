// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import { mountUI } from '../../src/ui'

const hosts: HTMLElement[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  cleanups.splice(0).forEach((c) => c())
  hosts.splice(0).forEach((x) => x.remove())
  localStorage.clear()
})

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const tick = async () => {
  await new Promise((r) => setTimeout(r, 5))
  await frame()
  await frame()
}

/** A board of `n` shapes with the layers panel open. `ids` is top-first, as the panel lists them. */
async function setup(n: number) {
  const el = document.createElement('div')
  el.style.cssText = 'width:1000px;height:700px'
  document.body.appendChild(el)
  hosts.push(el)
  const app = createCanvasFlow(el)
  const ui = mountUI(app, { panels: { layers: true } })
  cleanups.push(() => {
    ui.destroy()
    app.destroy()
  })
  const root = app.root.querySelector<HTMLElement>('.cfu-root')!
  const editor = app.editor
  editor.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 50) * 60, y: Math.floor(i / 50) * 50, props: { w: 48, h: 36 } })))
  editor.selectNone()
  await tick()
  const list = root.querySelector<HTMLElement>('.cfu-layers-list')!
  const ids = () => editor.getSortedChildren(editor.currentPageId).slice().reverse().map((s) => s.id)
  const rows = () => Array.from(root.querySelectorAll<HTMLElement>('.cfu-layer'))
  const row = (id: string) => root.querySelector<HTMLElement>(`.cfu-layer[data-id="${id}"]`)
  const scrollTo = async (y: number) => {
    list.scrollTop = y
    list.dispatchEvent(new Event('scroll'))
    await tick()
  }
  const key = (target: Element, k: string, init: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
  const active = () => (document.activeElement as HTMLElement | null)?.dataset?.id
  return { app, root, editor, list, ids, rows, row, scrollTo, key, active }
}

const dragEvent = (type: string, init: { clientY?: number; related?: Node | null } = {}) => {
  const ev = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clientY', { value: init.clientY ?? 0 })
  Object.defineProperty(ev, 'relatedTarget', { value: init.related ?? null })
  return ev
}

describe('layers panel: a drag while the list scrolls', () => {
  it('keeps the dragged row alive when the window moves away from it, and cleans up on dragend', async () => {
    const { list, ids, rows, row, scrollTo } = await setup(300)
    const src = ids()[0]!
    const dragged = row(src)!
    dragged.dispatchEvent(dragEvent('dragstart'))
    expect(dragged.classList.contains('cfu-dragging')).toBe(true)
    await scrollTo(3000)
    // The window now sits around row 100; the dragged row is not one of its rows, yet it is still in the list.
    expect(row(ids()[100]!)).toBeTruthy()
    expect(dragged.isConnected).toBe(true)
    expect(dragged.parentElement).toBe(list)
    expect(dragged.classList.contains('cfu-dragging')).toBe(true)
    expect(rows().filter((r) => r.dataset.id === src)).toHaveLength(1)
    // Parked at its real place: the spacers and the rows (the parked one included) still add up to the whole list.
    const spacers = Array.from(list.querySelectorAll<HTMLElement>('.cfu-layers-spacer')).reduce((a, x) => a + parseFloat(x.style.height || '0'), 0)
    expect(spacers + rows().length * 30).toBe(300 * 30)
    dragged.dispatchEvent(dragEvent('dragend'))
    await tick()
    expect(list.querySelector('.cfu-dragging')).toBeNull()
    // Parked rows are not left behind; the window is a normal one again.
    expect(row(src)).toBeNull()
    expect(rows().length).toBeLessThan(150)
  })

  it('drops onto a row that was not built when the drag began, at the right place', async () => {
    const { editor, ids, row, scrollTo } = await setup(300)
    const order = ids()
    const src = order[0]!
    const target = order[105]!
    const dragged = row(src)!
    dragged.dispatchEvent(dragEvent('dragstart'))
    await scrollTo(3000)
    const t = row(target)!
    vi.spyOn(t, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 30, bottom: 130, left: 0, right: 100, width: 100, x: 0, y: 100, toJSON() {} } as DOMRect)
    // Upper quarter of the target: the dragged layer goes just above it.
    t.dispatchEvent(dragEvent('dragover', { clientY: 105 }))
    expect(t.classList.contains('cfu-drop-before')).toBe(true)
    t.dispatchEvent(dragEvent('drop', { clientY: 105 }))
    dragged.dispatchEvent(dragEvent('dragend'))
    await tick()
    const after = ids()
    expect(after).toHaveLength(300)
    expect(after.indexOf(src)).toBe(after.indexOf(target) - 1)
    expect(editor.getShape(src)).toBeTruthy()
    expect(document.querySelector('.cfu-dragging, .cfu-drop-before, .cfu-drop-after, .cfu-drop-into')).toBeNull()
  })

  it('shows the drop mark on the first event over a row (dragenter), not only from the second (dragover)', async () => {
    const { ids, row } = await setup(40)
    const order = ids()
    const dragged = row(order[0]!)!
    dragged.dispatchEvent(dragEvent('dragstart'))
    const t = row(order[3]!)!
    vi.spyOn(t, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 30, bottom: 130, left: 0, right: 100, width: 100, x: 0, y: 100, toJSON() {} } as DOMRect)
    t.dispatchEvent(dragEvent('dragenter', { clientY: 125 }))
    expect(t.classList.contains('cfu-drop-after')).toBe(true)
    // Moving between the row's own children is not leaving it.
    t.dispatchEvent(dragEvent('dragleave', { related: t.querySelector('.cfu-layer-name') }))
    expect(t.classList.contains('cfu-drop-after')).toBe(true)
    t.dispatchEvent(dragEvent('dragleave', { related: document.body }))
    expect(t.classList.contains('cfu-drop-after')).toBe(false)
    dragged.dispatchEvent(dragEvent('dragend'))
  })

  it('scrolls the list while a row is held near its bottom or top edge, and stops when it leaves the edge or ends', async () => {
    const { list, ids, row, scrollTo } = await setup(300)
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 400, height: 300, left: 0, right: 260, width: 260, x: 0, y: 100, toJSON() {} } as DOMRect)
    const dragged = row(ids()[0]!)!
    dragged.dispatchEvent(dragEvent('dragstart'))
    // Over the bottom edge.
    dragged.dispatchEvent(dragEvent('dragover', { clientY: 396 }))
    await tick()
    await tick()
    const down = list.scrollTop
    expect(down).toBeGreaterThan(50)
    // In the middle of the list it holds still.
    dragged.dispatchEvent(dragEvent('dragover', { clientY: 250 }))
    await tick()
    const held = list.scrollTop
    await tick()
    expect(list.scrollTop).toBe(held)
    // Over the top edge it comes back up.
    await scrollTo(held)
    dragged.dispatchEvent(dragEvent('dragover', { clientY: 104 }))
    await tick()
    await tick()
    expect(list.scrollTop).toBeLessThan(held)
    // Ending the drag stops it for good.
    dragged.dispatchEvent(dragEvent('dragend'))
    const stopped = list.scrollTop
    await tick()
    await tick()
    expect(list.scrollTop).toBe(stopped)
  })
})

describe('layers panel: focus after Delete', () => {
  it('moves to the next row, and to the previous one when the last row goes', async () => {
    const { ids, row, key, active } = await setup(60)
    const order = ids()
    const r = row(order[4]!)!
    r.focus()
    key(r, 'Delete')
    await tick()
    expect(active()).toBe(order[5])
    key(document.activeElement!, 'End')
    expect(active()).toBe(order[59])
    key(document.activeElement!, 'Backspace')
    await tick()
    expect(active()).toBe(order[58])
  })

  it('reaches a neighbor that is outside the built rows', async () => {
    const { ids, rows, row, key, active, scrollTo } = await setup(300)
    const order = ids()
    await scrollTo(3000)
    const built = rows()
    const last = built[built.length - 1]!
    const at = order.indexOf(last.dataset.id!)
    expect(row(order[at + 1]!)).toBeNull()
    last.focus()
    key(last, 'Delete')
    await tick()
    expect(active()).toBe(order[at + 1])
  })

  it('goes to the row after a deleted frame, not into its children', async () => {
    const { editor, root, row, key, active } = await setup(3)
    const frameId = editor.createShape({ type: 'frame', x: 0, y: 2000, props: { w: 300, h: 300 } })
    const inside = editor.createShape({ type: 'geo', x: 20, y: 2020, props: { w: 40, h: 40 } })
    editor.reparentShapes([inside], frameId)
    editor.selectNone()
    await tick()
    const order = Array.from(root.querySelectorAll<HTMLElement>('.cfu-layer')).map((r) => r.dataset.id!)
    expect(order.slice(0, 2)).toEqual([frameId, inside])
    const r = row(frameId)!
    r.focus()
    key(r, 'Delete')
    await tick()
    expect(editor.getShape(inside)).toBeUndefined()
    expect(active()).toBe(order[2])
  })

  it('hands focus to the canvas when the only row goes', async () => {
    const { app, ids, row, key } = await setup(1)
    const r = row(ids()[0]!)!
    r.focus()
    key(r, 'Delete')
    await tick()
    expect(document.activeElement).toBe(app.root)
  })

  it('leaves focus alone when the delete changed nothing', async () => {
    const { editor, ids, row, key, active } = await setup(5)
    const order = ids()
    editor.setReadonly(true)
    await tick()
    const r = row(order[1]!)!
    r.focus()
    key(r, 'Delete')
    await tick()
    expect(editor.getShape(order[1]!)).toBeTruthy()
    // A later edit elsewhere must not drag focus off the row the user is on.
    editor.setSelectedIds([order[3]!])
    await tick()
    expect(active()).toBe(order[1])
  })
})

describe('layers panel: keyboard through a long list', () => {
  it('ArrowDown and ArrowUp go on past the last built row', async () => {
    const { ids, rows, row, key, active } = await setup(300)
    const order = ids()
    const built = rows()
    const last = built[built.length - 1]!
    const at = order.indexOf(last.dataset.id!)
    last.focus()
    key(last, 'ArrowDown')
    expect(active()).toBe(order[at + 1])
    expect(row(order[at + 1]!)).toBeTruthy()
    key(document.activeElement!, 'ArrowUp')
    expect(active()).toBe(order[at])
  })

  it('PageDown and PageUp move a screenful and stop at the ends', async () => {
    const { ids, row, key, active } = await setup(300)
    const order = ids()
    const first = row(order[0]!)!
    first.focus()
    key(first, 'PageDown')
    const jump = order.indexOf(active()!)
    expect(jump).toBeGreaterThan(5)
    key(document.activeElement!, 'PageUp')
    expect(active()).toBe(order[0])
    key(document.activeElement!, 'PageUp')
    expect(active()).toBe(order[0])
    key(document.activeElement!, 'End')
    key(document.activeElement!, 'PageDown')
    expect(active()).toBe(order[299])
  })

  it('every built row names its place in the whole list after scrolling', async () => {
    const { ids, rows, scrollTo } = await setup(300)
    await scrollTo(4000)
    const order = ids()
    expect(rows().length).toBeGreaterThan(10)
    for (const r of rows()) {
      expect(r.getAttribute('aria-posinset')).toBe(String(order.indexOf(r.dataset.id!) + 1))
      expect(r.getAttribute('aria-setsize')).toBe('300')
    }
  })
})

describe('layers panel: a rename and the window', () => {
  it('the field keeps its text and focus when its row scrolls out of the window, and Enter brings the row back', async () => {
    const { editor, list, ids, rows, row, scrollTo, key, active } = await setup(300)
    const id = ids()[3]!
    const r = row(id)!
    r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = list.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(input)
    input.value = 'Far away'
    await scrollTo(4000)
    // The window followed the scroll: rows around 133 are built, and the field is still there.
    expect(rows().some((x) => x.getAttribute('aria-posinset') === '134')).toBe(true)
    expect(list.querySelector('input')).toBe(input)
    expect(input.isConnected).toBe(true)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Far away')
    key(input, 'Enter')
    await tick()
    expect(editor.getShapeName(id)).toBe('Far away')
    expect(list.querySelector('input')).toBeNull()
    expect(active()).toBe(id)
    expect(list.scrollTop).toBeLessThan(500)
  })

  it('scrolling back to a renamed row finds the field in place', async () => {
    const { list, ids, row, scrollTo } = await setup(300)
    const r = row(ids()[3]!)!
    r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = list.querySelector<HTMLInputElement>('input')!
    await scrollTo(4000)
    await scrollTo(0)
    expect(list.querySelector('input')).toBe(input)
    expect(input.closest('.cfu-layer')!.getAttribute('aria-posinset')).toBe('4')
    expect(list.querySelectorAll('.cfu-layer[data-id="' + ids()[3] + '"]')).toHaveLength(1)
  })
})

describe('layers panel: a click leaves the rows alone', () => {
  it('selecting a layer re-marks the rows without rebuilding them, so a double-click finds the same row twice', async () => {
    const { editor, ids, row, rows } = await setup(40)
    const order = ids()
    const before = rows()
    const r = row(order[2]!)!
    r.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await tick()
    expect(editor.getSelectedIds()).toEqual([order[2]])
    expect(row(order[2]!)).toBe(r)
    expect(rows()).toEqual(before)
    expect(r.classList.contains('cfu-selected')).toBe(true)
    expect(r.getAttribute('aria-selected')).toBe('true')
    expect(r.getAttribute('tabindex')).toBe('0')
    // The second click of the double-click lands on that row and renames it.
    r.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(r.querySelector('input')).toBeTruthy()
    // Moving the selection elsewhere moves the marks and the tab stop.
    r.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    editor.setSelectedIds([order[5]!])
    await tick()
    expect(row(order[2]!)!.classList.contains('cfu-selected')).toBe(false)
    expect(row(order[2]!)!.getAttribute('aria-selected')).toBe('false')
    expect(row(order[2]!)!.getAttribute('tabindex')).toBe('-1')
    expect(row(order[5]!)!.getAttribute('aria-selected')).toBe('true')
    expect(row(order[5]!)!.getAttribute('tabindex')).toBe('0')
    // A shift-click after the selection moved still toggles by the current state.
    row(order[5]!)!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    expect(editor.getSelectedIds()).toEqual([])
  })
})
