import type { ShapeRecord } from '../core/index'
import { Box, MAX_NESTING } from '../core/index'
import type { Component, UIContext } from './context'
import { icon } from './icons'
import { focusedIn, h, iconButton, setHidden } from './primitives'

const TYPE_ICON: Record<string, string> = {
  geo: 'rectangle',
  text: 'text',
  note: 'note',
  draw: 'pencil',
  highlight: 'highlighter',
  line: 'line',
  arrow: 'arrow',
  image: 'image',
  frame: 'frame',
  embed: 'embed',
}

/**
 * Layers: top-most first, frames expand to their children, click selects (Shift/⌘ add), drag to
 * reorder or drop into frames, inline rename (double-click / F2), eye & lock toggles.
 */
export function createLayersPanel(ctx: UIContext): Component {
  const e = ctx.editor
  const list = h('div', { class: 'cfu-layers-list', role: 'tree', 'aria-label': 'Layers', 'aria-multiselectable': 'true' })
  // The panel hides itself next frame: hand focus to the canvas first, or it falls to the page body.
  const close = iconButton({
    icon: 'x',
    label: 'Close layers',
    onClick: () => {
      ctx.setPanel('layers', false)
      ctx.app.focus()
    },
  })
  const el = h('aside', { class: 'cfu-panel cfu-layers', 'aria-label': 'Layers', 'data-cf-ui': '' }, h('div', { class: 'cfu-panel-head' }, h('h2', {}, 'Layers'), close), list)
  let sig = ''
  /** The selection the rows show: a change of it alone only re-marks the rows, so a double-click on a row finds the same row twice. */
  let selSig = ''
  const collapsed = new Set<string>()
  let dragId: string | null = null

  // The list is windowed: every row is a fixed height, so only the rows in (and just around) the visible part of the scroller are
  // built, between two spacers that stand in for the rest. A board of ten thousand shapes would otherwise freeze the page for
  // seconds on every selection change.
  interface Item {
    s: ShapeRecord
    depth: number
    /** Position among its siblings (1-based) and how many siblings there are, for assistive technology. */
    pos: number
    size: number
  }
  const OVERSCAN = 15
  let items: Item[] = []
  let shown: [number, number] = [0, 0]
  /** The row height the spacers were measured with. */
  let builtRowHeight = 30
  const rowHeight = () => (ctx.root.classList.contains('cfu-coarse') ? 44 : 30)
  const spacer = () => h('div', { class: 'cfu-layers-spacer', role: 'presentation', 'aria-hidden': 'true' })
  const top = spacer()
  const bottom = spacer()
  /** Fills the space between the pinned row and the window when the two are apart. */
  const gap = spacer()
  /**
   * A row that must outlive a rebuild: the one being dragged (its `dragend` fires on it, and Firefox sends none when it is gone) or the
   * one with an open rename field (rebuilding it would drop the text and focus). Scrolling far away keeps it in the list, at its real
   * place between spacers, so it never moves (a browser scrolls a field back into view when its layout shifts).
   */
  let pinned: { id: string; el: HTMLElement } | null = null
  /** The open rename field, if any. A tree has one at a time: starting another row's rename ends this one first, as the blur of a click would. */
  let renaming: { id: string; input: HTMLInputElement; finish: (save: boolean) => void } | null = null
  /** Where focus goes once the list has been rebuilt: the neighbor of a deleted row, or a renamed row that was scrolled out of the window. */
  let pending: { id?: string; removed?: string; items?: Item[]; at?: number } | null = null
  const rowEl = (id: string) => list.querySelector<HTMLElement>(`.cfu-layer[data-id="${CSS.escape(id)}"]`)

  const row = (it: Item): HTMLElement => {
    const { s, depth } = it
    const selected = e.isSelected(s.id)
    const isFrame = e.getShapeUtil(s).isContainer(s)
    const shown = e.getShapeName(s.id) || s.type
    const name = h('span', { class: 'cfu-layer-name' }, shown)
    const readonly = e.isReadonly
    // Every row has these buttons: "Hide" alone would be the same word fifty times to a screen reader.
    const vis = iconButton({ icon: s.hidden ? 'eye-off' : 'eye', label: `${s.hidden ? 'Show' : 'Hide'} ${shown}`, class: 'cfu-layer-toggle' })
    vis.dataset.act = 'vis'
    vis.disabled = readonly
    vis.addEventListener('click', (ev) => {
      ev.stopPropagation()
      e.toggleHidden([s.id])
    })
    const lock = iconButton({ icon: s.locked ? 'lock' : 'unlock', label: `${s.locked ? 'Unlock' : 'Lock'} ${shown}`, class: 'cfu-layer-toggle' })
    lock.dataset.act = 'lock'
    lock.disabled = readonly
    lock.addEventListener('click', (ev) => {
      ev.stopPropagation()
      e.toggleLock([s.id])
    })
    const twisty = isFrame
      ? h('button', { type: 'button', class: 'cfu-twisty', 'aria-label': `${collapsed.has(s.id) ? 'Expand' : 'Collapse'} ${shown}`, html: icon(collapsed.has(s.id) ? 'chevron-right' : 'chevron', 14) })
      : h('span', { class: 'cfu-twisty' })
    twisty.dataset.act = 'twisty'
    twisty.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (collapsed.has(s.id)) collapsed.delete(s.id)
      else collapsed.add(s.id)
      sig = ''
      ctx.refresh()
    })
    const r = h(
      'div',
      {
        class: `cfu-layer${selected ? ' cfu-selected' : ''}${e.isShapeHidden(s) ? ' cfu-hidden' : ''}${s.locked ? ' cfu-locked' : ''}`,
        role: 'treeitem',
        'aria-selected': String(selected),
        'aria-level': String(depth + 1),
        'aria-posinset': String(it.pos),
        'aria-setsize': String(it.size),
        'aria-expanded': isFrame ? String(!collapsed.has(s.id)) : undefined,
        // One tab stop for the whole tree: `render` gives it to the first selected row.
        tabindex: '-1',
        draggable: readonly ? undefined : 'true',
        'data-id': s.id,
        style: `padding-inline-start:${8 + depth * 16}px`,
      },
      twisty,
      h('span', { class: 'cfu-layer-icon', html: icon(s.type === 'geo' ? ((s.props as { geo?: string }).geo ?? 'rectangle') : (TYPE_ICON[s.type] ?? 'shapes'), 16) }),
      name,
      s.groupIds.length ? h('span', { class: 'cfu-layer-badge', role: 'img', 'aria-label': 'In a group', title: 'In a group' }, 'G') : null,
      vis,
      lock,
    )
    r.addEventListener('click', (ev) => {
      if (e.state.toolId !== 'select') e.setTool('select')
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
        if (e.isSelected(s.id)) e.removeFromSelection([s.id])
        else e.addToSelection([s.id])
      } else e.setSelectedIds([s.id])
      const b = e.getShapePageBounds(s)
      if (b && !Box.collides(e.getViewportPageBounds(), b)) e.centerOnPoint(Box.center(b), { animate: true })
    })
    const rename = () => {
      if (readonly) return
      if (renaming) {
        // A double-click inside the open field (selecting a word) or F2 on its row is the field's own.
        if (renaming.id === s.id && renaming.input.isConnected) {
          renaming.input.focus()
          return
        }
        renaming.finish(true)
      }
      const input = h('input', { class: 'cfu-input cfu-layer-input', value: e.getShapeName(s.id), 'aria-label': 'Layer name', 'data-cf-esc': '' }) as HTMLInputElement
      name.replaceWith(input)
      pinned = { id: s.id, el: r }
      input.focus()
      input.select()
      let finished = false
      const done = (save: boolean) => {
        if (finished) return
        finished = true
        if (renaming?.input === input) renaming = null
        if (save) e.renameShape(s.id, input.value.trim())
        if (pinned?.el === r) pinned = null
        // The list is not rebuilt while another field has focus (a rename started right after this one): put the label back now.
        if (input.isConnected) {
          name.textContent = e.getShapeName(s.id) || s.type
          input.replaceWith(name)
        }
        // The list skips rebuilds while a field has focus: hand focus back to the row first (scrolling back to it if it left the window).
        r.focus({ preventScroll: true })
        pending = { id: s.id }
        sig = ''
        ctx.refresh()
      }
      renaming = { id: s.id, input, finish: done }
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation()
        // The Enter that picks an input-method candidate (Safari: isComposing false, keyCode 229) and the Escape that drops one are the IME's.
        if (ev.isComposing || ev.keyCode === 229) return
        if (ev.key === 'Enter') done(true)
        if (ev.key === 'Escape') done(false)
      })
      input.addEventListener('blur', () => done(true))
    }
    r.addEventListener('dblclick', (ev) => {
      // Double-clicking the eye or lock is two toggles, not a rename.
      if (!(ev.target as HTMLElement).closest('button')) rename()
    })
    r.addEventListener('keydown', (ev) => {
      // Keys on the row's own buttons (eye, lock, twisty) or rename field belong to them.
      if (ev.target !== r) return
      const i = items.findIndex((it) => it.s.id === s.id)
      // A page is what the list shows, less one row so the last one stays as the landmark.
      const page = () => Math.max(1, Math.floor((list.clientHeight || rowHeight() * 40) / rowHeight()) - 1)
      if (ev.key === 'ArrowDown') focusItem(Math.min(items.length - 1, i + 1))
      else if (ev.key === 'ArrowUp') focusItem(Math.max(0, i - 1))
      else if (ev.key === 'PageDown') focusItem(Math.min(items.length - 1, i + page()))
      else if (ev.key === 'PageUp') focusItem(Math.max(0, i - page()))
      else if (ev.key === 'Home') focusItem(0)
      else if (ev.key === 'End') focusItem(items.length - 1)
      // Shift, Ctrl or ⌘ with Enter or Space adds to the selection, as the same keys do with a click.
      else if (ev.key === 'Enter' || ev.key === ' ') r.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: ev.shiftKey, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey }))
      else if (ev.key === 'F2') rename()
      else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        // A lock protects the layer from Delete here as on the canvas, and a deletion offers Undo in both places.
        if (!s.locked && !readonly) {
          // Focus goes to the next row afterwards (the previous one at the end), as in a native tree.
          pending = { removed: s.id, items, at: i }
          e.deleteShapes([s.id])
          e.emit('toast', { message: 'Deleted 1 shape', undoable: true })
        }
      }
      else return
      ev.preventDefault()
      ev.stopPropagation()
    })
    // Drag & drop reorder (drop above/below; onto a frame's middle = into the frame).
    r.addEventListener('dragstart', (ev) => {
      dragId = s.id
      pinned = { id: s.id, el: r }
      ev.dataTransfer?.setData('text/cf-layer', s.id)
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'
      r.classList.add('cfu-dragging')
    })
    r.addEventListener('dragend', () => {
      dragId = null
      if (pinned?.el === r) pinned = null
      stopAutoScroll()
      r.classList.remove('cfu-dragging')
      list.querySelectorAll('.cfu-drop-before,.cfu-drop-after,.cfu-drop-into').forEach((x) => x.classList.remove('cfu-drop-before', 'cfu-drop-after', 'cfu-drop-into'))
      // The kept row may be a stale copy, or parked outside the window: build the list afresh.
      sig = ''
      ctx.refresh()
    })
    const zone = (ev: DragEvent) => {
      const rect = r.getBoundingClientRect()
      const y = (ev.clientY - rect.top) / rect.height
      if (isFrame && y > 0.3 && y < 0.7) return 'into'
      return y < 0.5 ? 'before' : 'after'
    }
    // `dragenter` too: a browser sends `dragover` on a row only from its second event there, and the mark should show at once.
    const over = (ev: DragEvent) => {
      if (!dragId || dragId === s.id) return
      ev.preventDefault()
      const z = zone(ev)
      r.classList.toggle('cfu-drop-before', z === 'before')
      r.classList.toggle('cfu-drop-after', z === 'after')
      r.classList.toggle('cfu-drop-into', z === 'into')
    }
    r.addEventListener('dragenter', over)
    r.addEventListener('dragover', over)
    r.addEventListener('dragleave', (ev) => {
      // Moving between the row's own children is not leaving it.
      if (ev.relatedTarget instanceof Node && r.contains(ev.relatedTarget)) return
      r.classList.remove('cfu-drop-before', 'cfu-drop-after', 'cfu-drop-into')
    })
    r.addEventListener('drop', (ev) => {
      ev.preventDefault()
      stopAutoScroll()
      const id = dragId
      if (!id || id === s.id) return
      const z = zone(ev)
      if (z === 'into') {
        e.reparentShapes([id], s.id)
      } else {
        // List is top-first; the store is bottom-first.
        const siblings = e.getSortedChildren(s.parentId).filter((x) => x.id !== id)
        const idx = siblings.findIndex((x) => x.id === s.id)
        e.moveShapeToIndex(id, s.parentId, z === 'before' ? idx + 1 : idx)
      }
    })
    return r
  }

  /** The flat, top-first model of what the list shows (collapsed frames hide their children). */
  const buildItems = () => {
    items = []
    const visit = (parentId: string, depth: number) => {
      const kids = e.getSortedChildren(parentId).slice().reverse()
      kids.forEach((s, k) => {
        items.push({ s, depth, pos: k + 1, size: kids.length })
        if (depth < MAX_NESTING && e.getShapeUtil(s).isContainer(s) && !collapsed.has(s.id)) visit(s.id, depth + 1)
      })
    }
    visit(e.currentPageId, 0)
  }

  /** Builds the rows in and around the visible part of the scroller; focus stays on the control that had it when that row is still built. */
  const render = () => {
    const active = focusedIn(el) as HTMLElement | null
    const inList = active && list.contains(active) ? active : null
    const focusedId = inList?.closest?.('.cfu-layer')?.getAttribute('data-id')
    const focusedAct = inList?.dataset?.act
    const n = items.length
    const rh = rowHeight()
    builtRowHeight = rh
    const viewH = list.clientHeight || rh * 40
    const first = Math.min(n, Math.max(0, Math.floor(list.scrollTop / rh)))
    const last = Math.min(n, Math.ceil((list.scrollTop + viewH) / rh))
    const from = Math.max(0, first - OVERSCAN)
    const to = Math.min(n, last + OVERSCAN)
    shown = [from, to]
    // The pinned row is neither rebuilt nor moved (moving a node drops its focus): the rest is built around it.
    const at = pinned && pinned.el.parentNode === list ? items.findIndex((it) => it.s.id === pinned!.id) : -1
    const keep = at >= 0 ? pinned!.el : null
    for (const c of Array.from(list.childNodes)) if (c !== keep) c.remove()
    if (!n) {
      list.appendChild(h('div', { class: 'cfu-empty' }, 'Shapes you add appear here.'))
      return
    }
    const inWindow = !!keep && at >= from && at < to
    const rowsOf = (a: number, b: number) => {
      const out: Node[] = []
      for (let i = a; i < b; i++) if (i !== at || !keep) out.push(row(items[i]!))
      return out
    }
    // Rows and spacers before the kept row go in front of it, the others after it; the kept row itself is never moved.
    let before: Node[]
    let after: Node[] = []
    if (!keep) {
      top.style.height = `${from * rh}px`
      bottom.style.height = `${(n - to) * rh}px`
      before = [top, ...rowsOf(from, to), bottom]
    } else if (inWindow) {
      top.style.height = `${from * rh}px`
      bottom.style.height = `${(n - to) * rh}px`
      before = [top, ...rowsOf(from, at)]
      after = [...rowsOf(at + 1, to), bottom]
    } else if (at < from) {
      top.style.height = `${at * rh}px`
      gap.style.height = `${(from - at - 1) * rh}px`
      bottom.style.height = `${(n - to) * rh}px`
      before = [top]
      after = [gap, ...rowsOf(from, to), bottom]
    } else {
      top.style.height = `${from * rh}px`
      gap.style.height = `${(at - to) * rh}px`
      bottom.style.height = `${(n - at - 1) * rh}px`
      before = [top, ...rowsOf(from, to), gap]
      after = [bottom]
    }
    for (const x of before) list.insertBefore(x, keep)
    for (const x of after) list.appendChild(x)
    if (keep) keep.setAttribute('tabindex', '-1')
    // The first selected row is the tab stop (the first row built when nothing selected is in view).
    ;(list.querySelector('.cfu-selected') ?? list.querySelector('.cfu-layer'))?.setAttribute('tabindex', '0')
    if (focusedId && inList && !inList.isConnected) {
      // The eye, lock and twisty buttons are rebuilt with the row: focus goes back to the same button, not the row.
      const again = list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusedId)}"]`)
      const target = focusedAct ? again?.querySelector<HTMLElement>(`[data-act="${focusedAct}"]:not(:disabled)`) : null
      // A row scrolled out of the window cannot keep focus: the nearest built row takes it, or it would fall to the page body.
      const built = list.querySelectorAll<HTMLElement>('.cfu-layer')
      const nearest = items.findIndex((it) => it.s.id === focusedId) < from ? built[0] : built[built.length - 1]
      ;(target ?? again ?? nearest)?.focus({ preventScroll: true })
    }
  }

  const scrollToItem = (i: number) => {
    const rh = rowHeight()
    const viewH = list.clientHeight || rh * 40
    // The list has 4 px of padding above its first row.
    const at = i * rh
    if (at < list.scrollTop) list.scrollTop = at
    else if (at + rh + 4 > list.scrollTop + viewH) list.scrollTop = at + rh + 4 - viewH
  }

  /** Focus a row by its place in the list, scrolling to it and building it first when it is outside the window (arrows, Home, End, pages). */
  const focusItem = (i: number) => {
    const it = items[i]
    if (!it) return
    scrollToItem(i)
    let target = rowEl(it.s.id)
    if (!target) {
      render()
      target = rowEl(it.s.id)
    }
    target?.focus({ preventScroll: true })
    // The scroll may have moved the visible part past what is built.
    ensureWindow()
  }

  /** Builds the rows that came into view when the visible part has left what is built (scrolling, or a list that grew taller). */
  const ensureWindow = () => {
    if (!ctx.panels.layers || !items.length) return
    const rh = rowHeight()
    const first = Math.floor(list.scrollTop / rh)
    const last = Math.ceil((list.scrollTop + (list.clientHeight || rh * 40)) / rh)
    // The row height follows the pointer type: spacers measured with the other one would put the rows in the wrong place.
    if (rh !== builtRowHeight || (first < shown[0] && shown[0] > 0) || (last > shown[1] && shown[1] < items.length)) render()
  }

  // Scrolling builds the rows that come into view (and drops the ones far away) once the visible part leaves what is built.
  let scrollFrame: number | null = null
  list.addEventListener('scroll', () => {
    if (scrollFrame !== null) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null
      ensureWindow()
    })
  })
  // While a row is dragged, holding it near the top or bottom edge scrolls the list (native lists do), so rows that were not built when the
  // drag began can be reached. A frame loop keeps it going between `dragover` events, which stop when the pointer rests.
  let dragY = 0
  let autoFrame: number | null = null
  const edgeSpeed = () => {
    const box = list.getBoundingClientRect()
    const zone = Math.min(rowHeight() * 1.6, box.height / 3)
    const fromTop = dragY - box.top
    const fromBottom = box.bottom - dragY
    if (!(zone > 0)) return 0
    if (fromTop < zone) return -Math.ceil(Math.min(1, (zone - fromTop) / zone) * 24)
    if (fromBottom < zone) return Math.ceil(Math.min(1, (zone - fromBottom) / zone) * 24)
    return 0
  }
  function stopAutoScroll() {
    if (autoFrame !== null) cancelAnimationFrame(autoFrame)
    autoFrame = null
  }
  const autoScrollStep = () => {
    autoFrame = null
    const v = dragId ? edgeSpeed() : 0
    if (!v) return
    const before = list.scrollTop
    list.scrollTop = before + v
    if (list.scrollTop === before) return
    ensureWindow()
    autoFrame = requestAnimationFrame(autoScrollStep)
  }
  const dragMoved = (ev: DragEvent) => {
    if (!dragId) return
    dragY = ev.clientY
    if (autoFrame === null && edgeSpeed()) autoFrame = requestAnimationFrame(autoScrollStep)
  }
  list.addEventListener('dragenter', dragMoved)
  list.addEventListener('dragover', dragMoved)
  list.addEventListener('dragleave', (ev) => {
    if (!(ev.relatedTarget instanceof Node) || !list.contains(ev.relatedTarget)) stopAutoScroll()
  })
  // A panel that grows (a taller window, the panel shown again) shows rows past what was built for its old height, and no scroll happens.
  const resizes = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => ensureWindow()) : null
  resizes?.observe(list)

  /** Re-marks the built rows for the current selection without rebuilding them. */
  const markSelection = () => {
    for (const r of Array.from(list.querySelectorAll<HTMLElement>('.cfu-layer'))) {
      const on = e.isSelected(r.dataset.id!)
      r.classList.toggle('cfu-selected', on)
      r.setAttribute('aria-selected', String(on))
      r.setAttribute('tabindex', '-1')
    }
    ;(list.querySelector('.cfu-selected') ?? list.querySelector('.cfu-layer'))?.setAttribute('tabindex', '0')
  }

  /** Puts focus where `pending` says, unless the user has since moved it out of the list. */
  const settleFocus = () => {
    const p = pending
    pending = null
    if (!p) return
    const active = focusedIn(el)
    // Focus still in the list, or dropped to the page because its row went: it is ours to place. On the canvas or elsewhere, leave it.
    if (active && active !== el.ownerDocument.body && !el.contains(active)) return
    const at = new Map(items.map((it, k) => [it.s.id, k]))
    let target = p.id !== undefined ? (at.get(p.id) ?? -1) : -1
    if (p.removed !== undefined && p.items) {
      if (e.getShape(p.removed)) return
      const old = p.items
      const from = p.at ?? 0
      for (let j = from + 1; target < 0 && j < old.length; j++) target = at.get(old[j]!.s.id) ?? -1
      for (let j = from - 1; target < 0 && j >= 0; j--) target = at.get(old[j]!.s.id) ?? -1
      if (target < 0) {
        // The last row went: nothing in the list can take focus.
        ctx.app.focus()
        return
      }
    }
    if (target < 0) return
    const wanted = rowEl(items[target]!.s.id)
    if (wanted && active === wanted) return
    focusItem(target)
  }

  /** What the list shows: structure, names, icons and flags. Moving or resizing shapes changes none of it. */
  const listSignature = () => {
    const names = e.getCurrentPageShapes().map((s) => `${s.id}|${s.parentId}|${s.index}|${s.type}|${(s.props as { geo?: string }).geo ?? ''}|${s.hidden ? 1 : 0}${s.locked ? 1 : 0}${s.groupIds.length}|${e.getShapeName(s.id)}`)
    return `${e.currentPageId}|${e.isReadonly ? 1 : 0}|${[...collapsed].join(',')}|${names.join('\n')}`
  }

  return {
    el,
    update() {
      setHidden(el, !ctx.panels.layers)
      if (!ctx.panels.layers) return
      const active = focusedIn(el)
      if (active && el.contains(active) && active.tagName === 'INPUT') return
      const s = listSignature()
      const sel = e.getSelectedIds().join(',')
      if (s === sig && sel === selSig) {
        pending = null
        return
      }
      const structural = s !== sig
      sig = s
      selSig = sel
      const focused = !!active && list.contains(active)
      if (structural) {
        buildItems()
        render()
      } else markSelection()
      if (!focused) {
        const at = items.findIndex((it) => e.isSelected(it.s.id))
        if (at >= 0) {
          const before = list.scrollTop
          scrollToItem(at)
          // Scrolling to the selection moves the window: build the rows that are in view now.
          if (list.scrollTop !== before) render()
        }
      }
      settleFocus()
    },
    dispose() {
      stopAutoScroll()
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame)
      scrollFrame = null
      resizes?.disconnect()
    },
  }
}

// ---------------------------------------------------------------------------------------------

/** Minimap: page overview, viewport rectangle, click/drag to navigate. */
export function createMinimap(ctx: UIContext): Component {
  const e = ctx.editor
  const W = 200
  const H = 130
  const canvas = h('canvas', { class: 'cfu-minimap-canvas', width: W * 2, height: H * 2, 'aria-label': 'Minimap', role: 'img' }) as HTMLCanvasElement
  canvas.style.width = `${W}px`
  canvas.style.height = `${H}px`
  const el = h('div', { class: 'cfu-panel cfu-minimap', 'data-cf-ui': '' }, canvas)
  let sig = ''
  let world = { x: 0, y: 0, w: 1, h: 1, k: 1 }

  const draw = () => {
    const g = canvas.getContext('2d')
    if (!g) return
    const shapes = e.getCurrentPageShapes().filter((s) => !s.hidden && s.parentId === s.pageId)
    const vp = e.getViewportPageBounds()
    const content = Box.union(shapes.map((s) => e.getShapePageBounds(s)!).filter(Boolean)) ?? vp
    const all = Box.expand(Box.union([content, vp])!, 40)
    const k = Math.min(W / all.w, H / all.h)
    world = { x: all.x - (W / k - all.w) / 2, y: all.y - (H / k - all.h) / 2, w: W / k, h: H / k, k }
    g.setTransform(2, 0, 0, 2, 0, 0)
    g.clearRect(0, 0, W, H)
    const css = getComputedStyle(ctx.app.root)
    g.fillStyle = css.getPropertyValue('--cf-text') || '#333'
    g.globalAlpha = 0.28
    for (const s of shapes) {
      const b = e.getShapePageBounds(s)
      if (!b) continue
      g.fillRect((b.x - world.x) * k, (b.y - world.y) * k, Math.max(1, b.w * k), Math.max(1, b.h * k))
    }
    g.globalAlpha = 1
    g.strokeStyle = css.getPropertyValue('--cf-accent') || '#40897e'
    g.lineWidth = 1.5
    g.strokeRect((vp.x - world.x) * k, (vp.y - world.y) * k, vp.w * k, vp.h * k)
  }

  const navigate = (ev: PointerEvent) => {
    const r = canvas.getBoundingClientRect()
    const p = { x: world.x + (ev.clientX - r.left) / world.k, y: world.y + (ev.clientY - r.top) / world.k }
    e.centerOnPoint(p)
  }
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture?.(ev.pointerId)
    navigate(ev)
    const move = (m: PointerEvent) => navigate(m)
    // A cancelled pointer (touch interrupted, capture lost) ends the drag too: otherwise hovering would keep steering the camera.
    const up = () => {
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointercancel', up)
      canvas.removeEventListener('lostpointercapture', up)
    }
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointercancel', up)
    canvas.addEventListener('lostpointercapture', up)
  })

  return {
    el,
    update() {
      setHidden(el, !ctx.panels.minimap || e.state.isFocusMode)
      if (!ctx.panels.minimap) return
      const c = e.camera
      const s = `${e.store.version}|${c.x}|${c.y}|${c.z}|${e.state.viewport.w}|${e.state.viewport.h}|${e.state.theme}`
      if (s === sig) return
      sig = s
      draw()
    },
  }
}

// ---------------------------------------------------------------------------------------------

/** First-run hint on an empty canvas: one next step, disappears forever after the first shape. */
export function createEmptyHint(ctx: UIContext): Component {
  const e = ctx.editor
  const key = 'canvasflow:hint-dismissed'
  let dismissed = false
  try {
    dismissed = localStorage.getItem(key) === '1'
  } catch {
    // ignore
  }
  // Shortcut keys are read from the registry (and re-read in `update`), so a rebind shows up.
  const keys: [HTMLElement, string][] = []
  const k = (id: string) => {
    const kb = h('kbd', { class: 'cfu-kbd' }, ctx.kbd(id))
    keys.push([kb, id])
    return kb
  }
  const el = h(
    'div',
    { class: 'cfu-empty-hint', 'aria-hidden': 'true' },
    h('div', { class: 'cfu-empty-title' }, 'Start drawing'),
    h('div', { class: 'cfu-empty-sub' }, 'Pick a tool, drop an image, or press ', k('tool.rectangle'), ' ', k('tool.draw'), ' ', k('tool.text'), ' · ', k('open-palette'), ' for everything'),
  )
  return {
    el,
    update() {
      for (const [kb, id] of keys) {
        const t = ctx.kbd(id)
        if (kb.textContent !== t) kb.textContent = t
      }
      if (!dismissed && !e.state.isEmpty) {
        dismissed = true
        try {
          localStorage.setItem(key, '1')
        } catch {
          // ignore
        }
      }
      setHidden(el, dismissed || !e.state.isEmpty || e.isReadonly || e.state.toolId !== 'select')
    },
  }
}
