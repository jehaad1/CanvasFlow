import type { Component, UIContext } from './context'
import { icon } from './icons'
import { buildMenu, focusedIn, h, iconButton, openPopover, setPressed } from './primitives'

export interface ToolbarTool {
  id: string
  icon: string
  label: string
}

export const PRIMARY_TOOLS: ToolbarTool[] = [
  { id: 'select', icon: 'pointer', label: 'Select' },
  { id: 'hand', icon: 'hand', label: 'Hand' },
  { id: 'rectangle', icon: 'rectangle', label: 'Rectangle' },
  { id: 'ellipse', icon: 'ellipse', label: 'Ellipse' },
  { id: 'diamond', icon: 'diamond', label: 'Diamond' },
  { id: 'arrow', icon: 'arrow', label: 'Arrow' },
  { id: 'line', icon: 'line', label: 'Line' },
  { id: 'draw', icon: 'pencil', label: 'Draw' },
  { id: 'text', icon: 'text', label: 'Text' },
  { id: 'note', icon: 'note', label: 'Sticky note' },
  { id: 'image', icon: 'image', label: 'Image' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser' },
]

export const MORE_TOOLS: ToolbarTool[] = [
  { id: 'frame', icon: 'frame', label: 'Frame' },
  { id: 'highlight', icon: 'highlighter', label: 'Highlighter' },
  { id: 'laser', icon: 'laser', label: 'Laser pointer' },
  { id: 'embed', icon: 'embed', label: 'Embed (YouTube, Figma…)' },
  { id: 'triangle', icon: 'triangle', label: 'Triangle' },
  { id: 'star', icon: 'star', label: 'Star' },
  { id: 'hexagon', icon: 'hexagon', label: 'Hexagon' },
  { id: 'pentagon', icon: 'pentagon', label: 'Pentagon' },
  { id: 'octagon', icon: 'octagon', label: 'Octagon' },
  { id: 'cloud', icon: 'cloud', label: 'Cloud' },
  { id: 'heart', icon: 'heart', label: 'Heart' },
  { id: 'parallelogram', icon: 'parallelogram', label: 'Parallelogram' },
  { id: 'trapezoid', icon: 'trapezoid', label: 'Trapezoid' },
  { id: 'arrow-right', icon: 'arrow-right', label: 'Arrow right' },
  { id: 'arrow-left', icon: 'arrow-left', label: 'Arrow left' },
  { id: 'arrow-up', icon: 'arrow-up', label: 'Arrow up' },
  { id: 'arrow-down', icon: 'arrow-down', label: 'Arrow down' },
  { id: 'check-box', icon: 'check-box', label: 'Check box' },
  { id: 'x-box', icon: 'x-box', label: 'X box' },
]

/** Tool bar: one tap per tool, shortcuts in tooltips, the last "more" tool is remembered. */
export function createToolbar(ctx: UIContext, tools: ToolbarTool[] = PRIMARY_TOOLS, more: ToolbarTool[] = MORE_TOOLS): Component {
  const e = ctx.editor
  const buttons = new Map<string, HTMLButtonElement>()
  const run = (id: string) => {
    if (id === 'image' || id === 'embed') {
      ctx.run(`tool.${id}`, 'toolbar')
      return
    }
    // Pressing the active tool again returns to select (toggle-back).
    if (e.state.toolId === id && id !== 'select') e.setTool('select')
    else e.setTool(id)
  }
  const available = (t: ToolbarTool) => t.id === 'image' || t.id === 'embed' || !!e.root.children?.[t.id]

  const lockBtn = iconButton({ icon: 'unlock', label: 'Keep tool active', kbd: ctx.kbd('toggle-tool-lock'), class: 'cfu-lock', onClick: () => ctx.run('toggle-tool-lock', 'toolbar') })
  const group = h('div', { class: 'cfu-tools', role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'horizontal' })
  for (const t of tools.filter(available)) {
    const b = iconButton({ icon: t.icon, label: t.label, kbd: ctx.kbd(`tool.${t.id}`), class: 'cfu-tool', onClick: () => run(t.id), pressed: false })
    b.dataset.tool = t.id
    buttons.set(t.id, b)
    group.appendChild(b)
  }
  // "More" slot shows the last picked extra tool (none at all when `moreTools` is empty).
  const hasMore = more.length > 0
  let lastMore = more.find(available) ?? more[0] ?? { id: '', icon: 'dots', label: 'More tools' }
  const moreSlot = iconButton({ icon: lastMore.icon, label: lastMore.label, kbd: hasMore ? ctx.kbd(`tool.${lastMore.id}`) : undefined, class: 'cfu-tool cfu-more-slot', onClick: () => run(lastMore.id), pressed: false })
  const showMore = (t: ToolbarTool) => {
    lastMore = t
    moreSlot.innerHTML = icon(t.icon)
    moreSlot.setAttribute('aria-label', t.label)
    moreSlot.dataset.tip = t.label
    moreSlot.dataset.kbd = ctx.kbd(`tool.${t.id}`)
  }
  const moreBtn = h('button', { type: 'button', class: 'cfu-btn cfu-more', 'aria-label': 'More tools', 'data-tip': 'More tools', 'aria-haspopup': 'true', 'aria-expanded': 'false', html: icon('chevron', 16) })
  moreBtn.addEventListener('click', () => {
    const grid = h('div', { class: 'cfu-tool-grid', role: 'menu', 'aria-label': 'More tools' })
    let close = () => {}
    for (const t of more.filter(available)) {
      const b = iconButton({
        icon: t.icon,
        label: t.label,
        kbd: ctx.kbd(`tool.${t.id}`),
        class: 'cfu-tool',
        onClick: () => {
          close()
          showMore(t)
          run(t.id)
        },
      })
      b.setAttribute('role', 'menuitem')
      grid.appendChild(b)
    }
    grid.addEventListener('keydown', (ev) => {
      // Tabbing out of the grid closes it (focus goes back to its button first), like every other menu.
      if (ev.key === 'Tab') {
        close()
        return
      }
      const items = Array.from(grid.querySelectorAll('button'))
      const i = items.indexOf(focusedIn(grid) as HTMLButtonElement)
      const cols = 5
      const rtl = getComputedStyle(grid).direction === 'rtl'
      const move: Record<string, number> = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1, ArrowDown: cols, ArrowUp: -cols }
      if (move[ev.key] !== undefined) {
        ev.preventDefault()
        items[Math.max(0, Math.min(items.length - 1, i + move[ev.key]!))]?.focus()
      }
    })
    close = openPopover(ctx.root, moreBtn, grid, { placement: ctx.root.classList.contains('cfu-mobile') ? 'top' : 'bottom', label: 'More tools' })
    requestAnimationFrame(() => grid.querySelector('button')?.focus())
  })
  if (hasMore) group.append(h('div', { class: 'cfu-divider' }), moreSlot, moreBtn)

  // One tab stop for the whole toolbar; arrows, Home and End move inside it (roving tabindex).
  const stops = () => Array.from(group.querySelectorAll<HTMLButtonElement>('button'))
  const setStop = (target: HTMLElement) => {
    for (const b of stops()) b.tabIndex = b === target ? 0 : -1
  }
  group.addEventListener('focusin', (ev) => {
    const b = (ev.target as HTMLElement).closest?.('button')
    if (b && group.contains(b)) setStop(b)
  })
  group.addEventListener('keydown', (ev) => {
    const list = stops()
    const i = list.indexOf(focusedIn(group) as HTMLButtonElement)
    if (i < 0 || ev.altKey || ev.ctrlKey || ev.metaKey) return
    const rtl = getComputedStyle(group).direction === 'rtl'
    const dir = ev.key === 'ArrowRight' ? (rtl ? -1 : 1) : ev.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0
    let next: HTMLButtonElement | undefined
    if (ev.key === 'Home' || ev.key === 'End') {
      const order = ev.key === 'Home' ? list : list.slice().reverse()
      next = order.find((b) => (b.focus(), focusedIn(group) === b))
    } else if (dir) {
      // Hidden tools (compact layouts, read-only) can't take focus: skip past them.
      for (let n = 1; n < list.length && !next; n++) {
        const cand = list[(i + dir * n + list.length * n) % list.length]!
        cand.focus()
        if (focusedIn(group) === cand) next = cand
      }
    } else return
    if (next) {
      ev.preventDefault()
      ev.stopPropagation()
    }
  })

  const el = h('div', { class: 'cfu-panel cfu-toolbar', 'data-cf-ui': '' }, lockBtn, h('div', { class: 'cfu-divider' }), group)

  return {
    el,
    update() {
      const tool = e.state.toolId
      for (const [id, b] of buttons) setPressed(b, id === tool)
      const moreActive = more.find((t) => t.id === tool)
      if (moreActive && moreActive !== lastMore) showMore(moreActive)
      setPressed(moreSlot, tool === lastMore.id)
      // Keep the single tab stop on the active tool (or the first one).
      const active = focusedIn(group)
      const focused = active && group.contains(active) ? active : null
      if (!focused) {
        // Compact, mobile and read-only layouts hide some tools: the tab stop must land on a visible one.
        const visible = (b: HTMLElement | undefined) => !!b && b.offsetParent !== null
        const want = buttons.get(tool) ?? (tool === lastMore.id && hasMore ? moreSlot : undefined)
        setStop(visible(want) ? want! : (stops().find(visible) ?? want ?? stops()[0] ?? moreSlot))
      }
      setPressed(lockBtn, e.state.toolLocked)
      const lockIcon = e.state.toolLocked ? 'lock' : 'unlock'
      if (lockBtn.dataset.icon !== lockIcon) {
        lockBtn.dataset.icon = lockIcon
        lockBtn.innerHTML = icon(lockIcon)
      }
      el.classList.toggle('cfu-readonly', e.isReadonly)
    },
  }
}

export { buildMenu }
