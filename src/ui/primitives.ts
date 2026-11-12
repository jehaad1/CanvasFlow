import { icon } from './icons'

type Child = Node | string | null | undefined | false
type Attrs = Record<string, unknown> & { class?: string; style?: string }

/** Tiny element builder: h('button', { class: 'x', onclick }, child…) */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'class') el.className = String(v)
    else if (k === 'style') el.setAttribute('style', String(v))
    else if (k === 'html') el.innerHTML = String(v)
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue
    el.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

export interface IconButtonOptions {
  icon: string
  label: string
  kbd?: string
  onClick?: (e: MouseEvent) => void
  class?: string
  pressed?: boolean
}

export function iconButton(o: IconButtonOptions): HTMLButtonElement {
  const b = h('button', {
    type: 'button',
    class: `cfu-btn ${o.class ?? ''}`,
    'aria-label': o.label,
    'data-tip': o.label,
    'data-kbd': o.kbd || undefined,
    html: icon(o.icon),
  })
  if (o.pressed !== undefined) b.setAttribute('aria-pressed', String(o.pressed))
  if (o.onClick) b.addEventListener('click', o.onClick)
  return b
}

/** The focused element for a node's tree: inside a shadow root `document.activeElement` is only the host. */
export function focusedIn(node: Node): Element | null {
  const root = node.getRootNode?.() as Partial<ShadowRoot> | undefined
  return root && 'activeElement' in root ? (root.activeElement ?? null) : (node.ownerDocument ?? document).activeElement
}

/** Where an event really came from, even when a shadow root retargeted it to its host. */
export const originOf = (e: Event) => (e.composedPath?.()[0] ?? e.target) as Element | null

export function setPressed(el: Element, on: boolean) {
  const v = String(on)
  if (el.getAttribute('aria-pressed') !== v) el.setAttribute('aria-pressed', v)
}

export function setDisabled(el: HTMLButtonElement | HTMLInputElement, off: boolean) {
  if (el.disabled !== off) el.disabled = off
}

/**
 * Disabled look without the `disabled` attribute: the button stays focusable, so the keyboard does not fall to
 * the page body when a press (the last undo) turns it off. The click handler must check `isSoftDisabled`.
 */
export function setSoftDisabled(el: HTMLElement, off: boolean) {
  const v = String(off)
  if (el.getAttribute('aria-disabled') !== v) el.setAttribute('aria-disabled', v)
}

export const isSoftDisabled = (el: Element) => el.getAttribute('aria-disabled') === 'true'

/**
 * Show or hide a part of the interface. A panel that hides while one of its controls holds focus (the Delete button after it
 * deleted the last shape, the layers list under Alt+L) would drop the keyboard onto the page body, where the shortcuts are
 * dead: focus goes to the canvas first.
 */
export function setHidden(el: HTMLElement, hidden: boolean) {
  if (el.hidden === hidden) return
  if (hidden && el.contains(focusedIn(el))) el.closest<HTMLElement>('.cf-root')?.focus({ preventScroll: true })
  el.hidden = hidden
}

export function isCoarse() {
  return typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
}

// ---------------------------------------------------------------------------------------------
// Popovers & menus

export interface PopoverOptions {
  /** `inline-end` is the side the text flows toward: right in left-to-right layouts, left in right-to-left ones. */
  placement?: 'bottom' | 'top' | 'right' | 'left' | 'inline-end'
  align?: 'start' | 'center' | 'end'
  onClose?: () => void
  /** Return focus here on close (defaults to the anchor). */
  returnFocus?: HTMLElement | null
  class?: string
  label?: string
}

interface OpenPopover {
  el: HTMLElement
  close: (restore?: boolean) => void
  anchor: HTMLElement | null
}

/** Elements that handle Escape themselves (inline rename fields) carry this attribute; layers leave their Escape alone. */
const OWN_ESCAPE = '[data-cf-esc]'
export const handlesOwnEscape = (ev: Event) => !!originOf(ev)?.closest?.(OWN_ESCAPE)

const stacks = new WeakMap<HTMLElement, OpenPopover[]>()

/** Anchored floating panel that flips to stay on screen; Escape / outside click close it. */
export function openPopover(layer: HTMLElement, anchor: HTMLElement | { x: number; y: number }, content: HTMLElement, opts: PopoverOptions = {}): (restore?: boolean) => void {
  const stack = stacks.get(layer) ?? []
  stacks.set(layer, stack)
  // Toggle: opening the same anchor again closes it.
  const existing = stack.find((p) => p.anchor && p.anchor === anchor)
  if (existing) {
    existing.close()
    return () => {}
  }
  // Close unrelated popovers (not ancestors of this anchor).
  for (const p of [...stack]) if (!(anchor instanceof HTMLElement && p.el.contains(anchor))) p.close()

  // A menu is its own widget: wrapping it in a dialog adds a redundant level for screen readers. The menu takes the
  // name instead (from the caller, else from the control that opened it).
  const isMenu = content.getAttribute('role') === 'menu'
  const el = h('div', { class: `cfu-popover ${opts.class ?? ''}`, role: isMenu ? undefined : 'dialog', 'aria-label': isMenu ? undefined : (opts.label ?? undefined) })
  if (isMenu && !content.hasAttribute('aria-label')) {
    const from = anchor instanceof HTMLElement ? anchor : null
    const name = opts.label ?? from?.querySelector('.cfu-menu-label')?.textContent ?? from?.getAttribute('aria-label') ?? from?.getAttribute('data-tip') ?? from?.textContent
    if (name?.trim()) content.setAttribute('aria-label', name.trim())
  }
  el.appendChild(content)
  layer.appendChild(el)
  const anchorEl = anchor instanceof HTMLElement ? anchor : null
  anchorEl?.setAttribute('aria-expanded', 'true')

  const place = () => {
    const lr = layer.getBoundingClientRect()
    // Laid-out size: the bounding box shrinks with the pre-open scale transform, which would let a panel poke past the edge once it opens.
    const pr = { width: el.offsetWidth, height: el.offsetHeight }
    let ax: number, ay: number, aw: number, ah: number
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect()
      ax = r.left - lr.left
      ay = r.top - lr.top
      aw = r.width
      ah = r.height
    } else {
      ax = (anchor as { x: number }).x
      ay = (anchor as { y: number }).y
      aw = 0
      ah = 0
    }
    const gap = 8
    const rtl = getComputedStyle(layer).direction === 'rtl'
    let placement: 'bottom' | 'top' | 'right' | 'left' = opts.placement === 'inline-end' ? (rtl ? 'left' : 'right') : (opts.placement ?? 'bottom')
    const fits = (p: string) =>
      p === 'bottom' ? ay + ah + gap + pr.height < lr.height : p === 'top' ? ay - gap - pr.height > 0 : p === 'right' ? ax + aw + gap + pr.width < lr.width : ax - gap - pr.width > 0
    if (!fits(placement)) {
      const flip = { bottom: 'top', top: 'bottom', right: 'left', left: 'right' }[placement] as typeof placement
      if (fits(flip)) placement = flip
    }
    let x: number
    let y: number
    if (placement === 'bottom' || placement === 'top') {
      y = placement === 'bottom' ? ay + ah + gap : ay - gap - pr.height
      // `start` and `end` follow the reading direction: the left edge of the anchor in left-to-right layouts, the right edge in right-to-left ones.
      const alignLeft = opts.align === (rtl ? 'end' : 'start')
      const alignRight = opts.align === (rtl ? 'start' : 'end')
      x = alignLeft ? ax : alignRight ? ax + aw - pr.width : ax + aw / 2 - pr.width / 2
    } else {
      x = placement === 'right' ? ax + aw + gap : ax - gap - pr.width
      y = opts.align === 'center' ? ay + ah / 2 - pr.height / 2 : ay
    }
    x = Math.max(8, Math.min(lr.width - pr.width - 8, x))
    y = Math.max(8, Math.min(lr.height - pr.height - 8, y))
    el.style.left = `${Math.round(x)}px`
    el.style.top = `${Math.round(y)}px`
    el.dataset.placement = placement
  }
  place()
  requestAnimationFrame(() => {
    place()
    el.classList.add('cfu-open')
  })

  const returnTo = opts.returnFocus ?? anchorEl
  let closed = false
  const onDown = (e: PointerEvent) => {
    const t = originOf(e) as Node
    if (el.contains(t) || (anchorEl && anchorEl.contains(t))) return
    // Clicks inside a child popover don't close the parent.
    if (stack.some((p) => p.el !== el && p.el.contains(t))) return
    close()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && stack[stack.length - 1]?.el === el && !handlesOwnEscape(e)) {
      e.stopPropagation()
      e.preventDefault()
      close(true)
    }
  }
  // The window can change size while a menu is open: keep it on screen.
  // Listeners go on the layer's own document (an iframe has its own); inside a shadow root events still reach it,
  // retargeted to the host, which is why `originOf` reads the composed path.
  const doc = layer.ownerDocument
  const win = doc.defaultView
  const onResize = () => place()
  let armed: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    armed = null
    doc.addEventListener('pointerdown', onDown, true)
    doc.addEventListener('keydown', onKey, true)
    win?.addEventListener('resize', onResize)
  })
  const close = (restore = false) => {
    if (closed) return
    closed = true
    // Closed before the listeners were armed: never arm them.
    if (armed !== null) clearTimeout(armed)
    doc.removeEventListener('pointerdown', onDown, true)
    doc.removeEventListener('keydown', onKey, true)
    win?.removeEventListener('resize', onResize)
    anchorEl?.setAttribute('aria-expanded', 'false')
    const hadFocus = el.contains(focusedIn(el))
    el.remove()
    const i = stack.findIndex((p) => p.el === el)
    if (i >= 0) stack.splice(i, 1)
    // Submenus and menus opened from inside this popover go with it.
    for (const p of [...stack]) if (p.anchor && el.contains(p.anchor)) p.close()
    const now = focusedIn(layer)
    if (restore || hadFocus || !now || now === doc.body) returnTo?.focus({ preventScroll: true })
    opts.onClose?.()
  }
  stack.push({ el, close, anchor: anchorEl })
  return close
}

export function closeAllPopovers(layer: HTMLElement): boolean {
  const stack = stacks.get(layer)
  if (!stack?.length) return false
  for (const p of [...stack].reverse()) p.close()
  return true
}

/** Close only the top-most popover (Escape peels one layer at a time) and give focus back to its opener. */
export function closeTopPopover(layer: HTMLElement): boolean {
  const top = stacks.get(layer)?.at(-1)
  if (!top) return false
  top.close(true)
  return true
}

export interface MenuItem {
  id?: string
  label: string
  icon?: string
  kbd?: string
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  onSelect?: () => void
  submenu?: () => MenuEntry[]
}

export type MenuEntry = MenuItem | 'separator' | { heading: string }

/** Keyboard-navigable menu (arrows, Home/End, typeahead, Enter/Space, → for submenus). */
export function buildMenu(entries: MenuEntry[], onDone: () => void, layer?: HTMLElement): HTMLElement {
  const menu = h('div', { class: 'cfu-menu', role: 'menu' })
  const items: HTMLButtonElement[] = []
  for (const entry of entries) {
    if (entry === 'separator') {
      menu.appendChild(h('div', { class: 'cfu-sep', role: 'separator' }))
      continue
    }
    if ('heading' in entry) {
      menu.appendChild(h('div', { class: 'cfu-menu-heading' }, entry.heading))
      continue
    }
    const it = entry
    const btn = h(
      'button',
      {
        type: 'button',
        class: `cfu-menu-item${it.danger ? ' cfu-danger' : ''}`,
        role: it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem',
        'aria-checked': it.checked !== undefined ? String(!!it.checked) : undefined,
        disabled: it.disabled,
        'aria-haspopup': it.submenu ? 'menu' : undefined,
      },
      h('span', { class: 'cfu-menu-icon', html: it.checked ? icon('check', 16) : it.icon ? icon(it.icon, 16) : '' }),
      h('span', { class: 'cfu-menu-label' }, it.label),
      it.kbd ? h('kbd', { class: 'cfu-kbd' }, it.kbd) : it.submenu ? h('span', { class: 'cfu-menu-chev', html: icon('chevron-right', 14) }) : null,
    )
    btn.addEventListener('click', () => {
      if (it.disabled) return
      if (it.submenu && layer) {
        const sub = buildMenu(it.submenu(), onDone, layer)
        const closeSub = openPopover(layer, btn, sub, { placement: 'inline-end', align: 'start' })
        // Back arrow (left in left-to-right layouts, right in right-to-left ones) returns to the parent menu.
        sub.addEventListener('keydown', (ev) => {
          if (ev.key !== (getComputedStyle(sub).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft')) return
          ev.preventDefault()
          ev.stopPropagation()
          closeSub(true)
        })
        return
      }
      onDone()
      it.onSelect?.()
    })
    items.push(btn)
    menu.appendChild(btn)
  }
  let typed = ''
  let typedAt = 0
  menu.addEventListener('keydown', (e) => {
    const enabled = items.filter((b) => !b.disabled)
    const i = enabled.indexOf(focusedIn(menu) as HTMLButtonElement)
    const go = (n: number) => enabled[(n + enabled.length) % enabled.length]?.focus()
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(enabled.length - 1)
    else if (e.key === (getComputedStyle(menu).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight') && enabled[i]?.getAttribute('aria-haspopup')) enabled[i]!.click()
    else if (e.key === 'Tab') {
      // Tabbing out of a menu closes it instead of leaving it floating.
      onDone()
      return
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now()
      typed = now - typedAt < 600 ? typed + e.key.toLowerCase() : e.key.toLowerCase()
      typedAt = now
      const hit = enabled.find((b) => b.textContent?.trim().toLowerCase().startsWith(typed))
      hit?.focus()
    } else return
    e.preventDefault()
    e.stopPropagation()
  })
  requestAnimationFrame(() => items.find((b) => !b.disabled)?.focus({ preventScroll: true }))
  return menu
}

// ---------------------------------------------------------------------------------------------
// Tooltips: delayed, instant between neighbors, show shortcuts, never on touch.

export function installTooltips(layer: HTMLElement): () => void {
  const tip = h('div', { class: 'cfu-tooltip', role: 'tooltip' })
  tip.hidden = true
  layer.appendChild(tip)
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastHide = 0
  let current: HTMLElement | null = null
  const show = (el: HTMLElement) => {
    const label = el.dataset.tip
    // The element may have been rebuilt while the delay ran: a tip for a detached node would float at the corner.
    if (!label || !el.isConnected) return
    current = el
    tip.innerHTML = ''
    tip.append(h('span', {}, label))
    if (el.dataset.kbd) tip.append(h('kbd', { class: 'cfu-kbd' }, el.dataset.kbd))
    tip.hidden = false
    const lr = layer.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const tr = tip.getBoundingClientRect()
    const below = r.top - lr.top < 60
    const x = Math.max(6, Math.min(lr.width - tr.width - 6, r.left - lr.left + r.width / 2 - tr.width / 2))
    const y = below ? r.bottom - lr.top + 8 : r.top - lr.top - tr.height - 8
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
  }
  const hide = () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (!tip.hidden) lastHide = Date.now()
    tip.hidden = true
    current = null
  }
  const over = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return
    const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null
    if (!el || el === current) return
    if (el.getAttribute('aria-expanded') === 'true') return
    hide()
    timer = setTimeout(() => show(el), Date.now() - lastHide < 400 ? 0 : 500)
  }
  const out = (e: PointerEvent) => {
    const el = (e.target as HTMLElement).closest?.('[data-tip]')
    const to = (e.relatedTarget as HTMLElement | null)?.closest?.('[data-tip]')
    if (el && el !== to) hide()
  }
  layer.addEventListener('pointerover', over)
  layer.addEventListener('pointerout', out)
  layer.addEventListener('pointerdown', hide, true)
  const onFocus = (e: FocusEvent) => {
    const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null
    if (el && el.matches(':focus-visible')) show(el)
  }
  layer.addEventListener('focusin', onFocus)
  layer.addEventListener('focusout', hide)
  // Hover and focus content must be dismissible without moving the pointer or focus (Escape).
  const doc = layer.ownerDocument
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') hide()
  }
  doc.addEventListener('keydown', onEsc, true)
  return () => {
    doc.removeEventListener('keydown', onEsc, true)
    hide()
    tip.remove()
    layer.removeEventListener('pointerover', over)
    layer.removeEventListener('pointerout', out)
    layer.removeEventListener('pointerdown', hide, true)
    layer.removeEventListener('focusin', onFocus)
    layer.removeEventListener('focusout', hide)
  }
}

// ---------------------------------------------------------------------------------------------
// Dialogs (focus trapped, Escape closes, focus returns to the opener)

const openDialogs = new WeakMap<HTMLElement, Map<string, { close: () => void; panel: HTMLElement }>>()

/** Close the newest open dialog (Escape reaches it even when focus sits outside the panel). */
export function closeTopDialog(layer: HTMLElement): boolean {
  const all = openDialogs.get(layer)
  const top = all && Array.from(all.values()).at(-1)
  if (!top) return false
  top.close()
  return true
}

export function openDialog(layer: HTMLElement, title: string, body: HTMLElement, opts: { onClose?: () => void; wide?: boolean } = {}): () => void {
  // Asking for the dialog that is already open (a double press of ⌘K or ?) brings that one forward instead of stacking another.
  const already = openDialogs.get(layer)?.get(title)
  if (already) {
    already.panel.focus({ preventScroll: true })
    return already.close
  }
  const opener = focusedIn(layer) as HTMLElement | null
  const closeBtn = iconButton({ icon: 'x', label: 'Close', class: 'cfu-dialog-close' })
  const titleId = `cfu-d-${Math.random().toString(36).slice(2, 8)}`
  // Focusable itself, so a click on plain text inside keeps focus (and Escape / Tab) in the dialog.
  const panel = h('div', { class: `cfu-dialog${opts.wide ? ' cfu-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' }, h('div', { class: 'cfu-dialog-head' }, h('h2', { id: titleId }, title), closeBtn), body)
  const backdrop = h('div', { class: 'cfu-backdrop' }, panel)
  layer.appendChild(backdrop)
  requestAnimationFrame(() => backdrop.classList.add('cfu-open'))
  const focusables = () => Array.from(panel.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex]:not([tabindex="-1"]),a[href]')).filter((x) => !(x as HTMLButtonElement).disabled)
  const first = focusables().find((x) => x !== closeBtn) ?? closeBtn
  requestAnimationFrame(() => first.focus({ preventScroll: true }))
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'Tab') {
      const f = focusables()
      if (!f.length) return
      const i = f.indexOf(focusedIn(panel) as HTMLElement)
      if (e.shiftKey && i <= 0) {
        e.preventDefault()
        f[f.length - 1]!.focus()
      } else if (!e.shiftKey && i === f.length - 1) {
        e.preventDefault()
        f[0]!.focus()
      }
    }
  }
  panel.addEventListener('keydown', onKey)
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) close()
  })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    openDialogs.get(layer)?.delete(title)
    // Focus that has moved on to something outside the dialog (a text edit that began meanwhile) stays there: pulling it back to the
    // opener would blur that field, and a blur ends the edit. Only focus the dialog held, or nobody held, returns to the opener.
    const now = focusedIn(layer)
    const elsewhere = !!now && now !== layer.ownerDocument.body && !backdrop.contains(now)
    backdrop.remove()
    if (!elsewhere) opener?.focus?.({ preventScroll: true })
    opts.onClose?.()
  }
  closeBtn.addEventListener('click', close)
  const mine = openDialogs.get(layer) ?? new Map()
  mine.set(title, { close, panel })
  openDialogs.set(layer, mine)
  return close
}

// ---------------------------------------------------------------------------------------------
// Toasts

export interface ToastOptions {
  message: string
  action?: { label: string; run: () => void }
  /** Several choices; `action` is shorthand for one. */
  actions?: { label: string; run: () => void }[]
  kind?: 'info' | 'success' | 'warning' | 'error'
  /** Milliseconds on screen; Infinity keeps the toast until one of its actions runs. */
  duration?: number
}

export class Toaster {
  readonly el: HTMLElement
  private items: { el: HTMLElement; timer: ReturnType<typeof setTimeout> | null; remaining: number; started: number }[] = []

  constructor(layer: HTMLElement) {
    this.el = h('div', { class: 'cfu-toasts', role: 'region', 'aria-label': 'Notifications', 'aria-live': 'polite' })
    layer.appendChild(this.el)
  }

  show(o: ToastOptions): () => void {
    // Same message twice in a row: refresh instead of stacking.
    const dup = this.items.find((i) => i.el.dataset.msg === o.message)
    if (dup) this.dismiss(dup.el, true)
    const actions = o.actions ?? (o.action ? [o.action] : [])
    const buttons = actions.map((a) => {
      const b = h('button', { type: 'button', class: 'cfu-toast-action' }, a.label)
      b.addEventListener('click', () => {
        a.run()
        this.dismiss(el)
      })
      return b
    })
    const el = h('div', { class: `cfu-toast cfu-${o.kind ?? 'info'}`, role: o.kind === 'error' ? 'alert' : 'status', 'data-msg': o.message }, h('span', {}, o.message), ...buttons)
    const item = { el, timer: null as ReturnType<typeof setTimeout> | null, remaining: o.duration ?? (actions.length ? 7000 : 3500), started: Date.now() }
    const start = () => {
      if (item.timer) clearTimeout(item.timer)
      item.started = Date.now()
      // setTimeout treats Infinity as 0: a sticky toast simply has no timer.
      if (Number.isFinite(item.remaining)) item.timer = setTimeout(() => this.dismiss(el), item.remaining)
    }
    // Hovering or keyboard focus on the toast (its buttons) holds the timer, so Undo cannot vanish under a Tab key.
    let paused = false
    const pause = () => {
      if (paused) return
      paused = true
      if (item.timer) clearTimeout(item.timer)
      item.timer = null
      item.remaining -= Date.now() - item.started
    }
    const resume = () => {
      if (!paused) return
      paused = false
      start()
    }
    let hovered = false
    el.addEventListener('pointerenter', () => ((hovered = true), pause()))
    el.addEventListener('pointerleave', () => ((hovered = false), el.contains(focusedIn(el)) || resume()))
    el.addEventListener('focusin', pause)
    el.addEventListener('focusout', () => hovered || resume())
    // Swipe to dismiss.
    // Only a swipe that began on the toast counts: a press that started elsewhere and ends over it is not a swipe.
    let sx: number | null = null
    el.addEventListener('pointerdown', (e) => (sx = e.clientX))
    el.addEventListener('pointercancel', () => (sx = null))
    el.addEventListener('pointerup', (e) => {
      const from = sx
      sx = null
      // A sticky toast is waiting for a choice: a stray swipe must not discard it.
      if (from !== null && Number.isFinite(item.remaining) && Math.abs(e.clientX - from) > 60) this.dismiss(el)
    })
    this.items.push(item)
    this.el.appendChild(el)
    requestAnimationFrame(() => el.classList.add('cfu-open'))
    start()
    // Keep at most three. A sticky toast waits for a choice, so timed ones go first (never the one just shown);
    // only a pile of six sticky toasts pushes out the oldest of them.
    while (this.items.length > 3) {
      const timed = this.items.find((i) => i !== item && Number.isFinite(i.remaining))
      if (!timed && this.items.length <= 6) break
      this.dismiss((timed ?? this.items[0]!).el, true)
    }
    return () => this.dismiss(el)
  }

  dismiss(el: HTMLElement, instant = false) {
    const i = this.items.findIndex((x) => x.el === el)
    if (i < 0) return
    const [item] = this.items.splice(i, 1)
    if (item!.timer) clearTimeout(item!.timer)
    if (instant) el.remove()
    else {
      el.classList.remove('cfu-open')
      setTimeout(() => el.remove(), 220)
    }
  }

  clear() {
    for (const i of [...this.items]) this.dismiss(i.el, true)
  }
}
