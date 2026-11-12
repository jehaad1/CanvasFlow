import type { Component, UIContext } from './context'
import type { MenuEntry } from './primitives'
import { buildMenu, focusedIn, h, iconButton, isSoftDisabled, openPopover, setHidden, setPressed, setSoftDisabled } from './primitives'
import { icon } from './icons'

/** Menu entry for a registered action (label, shortcut, enabled/checked state from the registry). */
export function actionItem(ctx: UIContext, id: string, iconName?: string, label?: string): MenuEntry | null {
  const def = ctx.editor.actions.get(id)
  if (!def) return null
  return {
    id,
    label: label ?? def.label,
    icon: iconName ?? def.icon,
    kbd: ctx.kbd(id),
    disabled: !ctx.editor.actions.isEnabled(id),
    checked: def.checked ? ctx.editor.actions.isChecked(id) : undefined,
    onSelect: () => ctx.run(id, 'menu'),
  }
}

/** Drops empty entries, then any separator that would lead, trail, double up or sit right under a heading. */
export const compactMenu = (entries: (MenuEntry | null | false | undefined)[]): MenuEntry[] => {
  const out: MenuEntry[] = []
  for (const en of entries) {
    if (!en) continue
    if (en === 'separator') {
      const last = out[out.length - 1]
      if (!last || last === 'separator' || (typeof last === 'object' && 'heading' in last)) continue
    }
    out.push(en)
  }
  while (out[out.length - 1] === 'separator') out.pop()
  return out
}

// ---------------------------------------------------------------------------------------------

export function createMainMenu(ctx: UIContext, extra?: (ctx: UIContext) => MenuEntry[]): Component {
  const e = ctx.editor
  const app = ctx.app
  const btn = iconButton({ icon: 'menu', label: 'Menu', class: 'cfu-menu-btn' })
  btn.setAttribute('aria-haspopup', 'menu')
  btn.setAttribute('aria-expanded', 'false')
  // A rejected export, copy or save must tell the person, not vanish as an unhandled rejection.
  const exportFailed = () => ctx.toaster.show({ message: 'Couldn’t complete that', kind: 'error' })
  const notify = (ok: boolean | Promise<boolean>, msg: string) =>
    Promise.resolve(ok)
      .then((r) => r && ctx.toaster.show({ message: msg, kind: 'success' }))
      .catch(exportFailed)
  btn.addEventListener('click', () => {
    let close = () => {}
    const ext = extra?.(ctx) ?? []
    const items = compactMenu([
      ...ext,
      ext.length ? 'separator' : null,
      { label: 'Open…', icon: 'folder', kbd: ctx.kbd('open-file'), disabled: e.isReadonly, onSelect: () => void app.openFile() },
      { label: 'Save to file…', icon: 'save', kbd: ctx.kbd('save-file'), onSelect: () => void notify(app.saveFile(), 'Saved') },
      {
        label: 'Export image',
        icon: 'download',
        submenu: () => [
          { label: 'PNG', onSelect: () => void app.downloadPng().catch(exportFailed) },
          { label: 'PNG (2×, transparent)', onSelect: () => void app.downloadPng({ pixelRatio: 2, background: false }).catch(exportFailed) },
          { label: 'SVG', onSelect: () => app.downloadSvg() },
          'separator',
          { label: 'Copy as PNG', icon: 'copy', onSelect: () => void notify(app.copyAsPng(), 'Copied as PNG') },
          { label: 'Copy as SVG', icon: 'copy', onSelect: () => void notify(app.copyAsSvg(), 'Copied as SVG') },
        ],
      },
      { label: 'Insert image…', icon: 'image', kbd: ctx.kbd('tool.image'), disabled: e.isReadonly, onSelect: () => void app.insertImages() },
      'separator',
      actionItem(ctx, 'undo', 'undo'),
      actionItem(ctx, 'redo', 'redo'),
      actionItem(ctx, 'select-all'),
      actionItem(ctx, 'clear-page', 'trash'),
      'separator',
      { heading: 'Preferences' },
      actionItem(ctx, 'toggle-dark-mode', 'moon'),
      actionItem(ctx, 'toggle-grid', 'grid'),
      actionItem(ctx, 'toggle-grid-snap', 'magnet'),
      actionItem(ctx, 'toggle-object-snap', 'magnet'),
      actionItem(ctx, 'toggle-pen-mode', 'pen'),
      actionItem(ctx, 'toggle-focus-mode', 'eye'),
      actionItem(ctx, 'toggle-readonly', 'lock'),
      // Registered only when the panel is mounted (see mountUI), so a disabled panel has no entry.
      actionItem(ctx, 'toggle-layers', 'layers', 'Layers'),
      actionItem(ctx, 'toggle-minimap', 'map'),
      {
        label: 'Layout direction',
        icon: 'dir-auto',
        submenu: () => [
          { label: 'Follow the page', checked: app.direction === 'auto', onSelect: () => app.setDirection('auto') },
          { label: 'Left to right', checked: app.direction === 'ltr', onSelect: () => app.setDirection('ltr') },
          { label: 'Right to left', checked: app.direction === 'rtl', onSelect: () => app.setDirection('rtl') },
        ],
      },
      {
        label: 'Mouse wheel',
        icon: 'search',
        submenu: () => [
          { label: 'Scroll pans (trackpad)', checked: e.state.wheelBehavior === 'pan', onSelect: () => e.updateState({ wheelBehavior: 'pan' }) },
          { label: 'Scroll zooms (mouse)', checked: e.state.wheelBehavior === 'zoom', onSelect: () => e.updateState({ wheelBehavior: 'zoom' }) },
        ],
      },
      'separator',
      { label: 'Command palette', icon: 'search', kbd: ctx.kbd('open-palette'), onSelect: () => ctx.openPalette() },
      { label: 'Keyboard shortcuts', icon: 'keyboard', kbd: ctx.kbd('show-shortcuts'), onSelect: () => ctx.openShortcuts() },
    ])
    close = openPopover(ctx.root, btn, buildMenu(items, () => close(), ctx.root), { placement: 'bottom', align: 'start', label: 'Menu' })
  })
  return { el: btn, update() {} }
}

// ---------------------------------------------------------------------------------------------

export function createPageMenu(ctx: UIContext): Component {
  const e = ctx.editor
  const label = h('span', { class: 'cfu-page-name' })
  const btn = h('button', { type: 'button', class: 'cfu-btn cfu-page-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-tip': 'Pages' }, label, h('span', { html: icon('chevron', 14) }))
  const open = () => {
    let close = () => {}
    // A list of pages, each a row with two sibling buttons (open the page, page options). Not a listbox: an
    // option may not contain a button, and the options button has to stay reachable.
    const list = h('div', { class: 'cfu-pages', role: 'list', 'aria-label': 'Pages' })
    const readonly = e.isReadonly
    // The rows are rebuilt after a duplicate or delete: put the keyboard back on the list instead of the page body.
    const focusList = () => (list.querySelector<HTMLElement>('.cfu-current .cfu-page-main') ?? list.querySelector<HTMLElement>('.cfu-page-main'))?.focus()
    const render = () => {
      // A rebuild (a duplicate, a collaborator's change) must not drop the keyboard onto the page body.
      const active = focusedIn(list) as HTMLElement | null
      const keepFocus = active && list.contains(active) && active.classList.contains('cfu-page-main') ? active.dataset.pageId : undefined
      list.innerHTML = ''
      const pages = e.getPages()
      pages.forEach((p, i) => {
        const current = p.id === e.currentPageId
        const name = h('span', { class: 'cfu-page-label' }, p.name)
        const main = h('button', { type: 'button', class: 'cfu-page-main', 'aria-current': current ? 'page' : undefined, 'data-page-id': p.id }, h('span', { html: icon('page', 16) }), name)
        const row = h('div', { class: `cfu-page-row${current ? ' cfu-current' : ''}`, role: 'listitem', draggable: readonly ? undefined : 'true' }, main)
        const rename = () => {
          if (readonly) return
          const input = h('input', { class: 'cfu-input', value: p.name, 'aria-label': 'Page name', 'data-cf-esc': '' }) as HTMLInputElement
          // The field takes the button's place (an input may not live inside a button).
          main.replaceWith(input)
          input.focus()
          input.select()
          let done = false
          const commit = (save: boolean) => {
            // Rebuilding the list blurs the field again: only the first outcome counts.
            if (done) return
            done = true
            if (save && input.value.trim()) e.renamePage(p.id, input.value)
            render()
            list.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(p.id)}"]`)?.focus()
          }
          input.addEventListener('keydown', (ev) => {
            ev.stopPropagation()
            // The Enter that picks an input-method candidate (Safari: isComposing false, keyCode 229) and the Escape that drops one are the IME's.
            if (ev.isComposing || ev.keyCode === 229) return
            if (ev.key === 'Enter') commit(true)
            if (ev.key === 'Escape') commit(false)
          })
          input.addEventListener('blur', () => commit(true))
        }
        // Enter and Space on the button are its native click.
        main.addEventListener('click', () => {
          e.setCurrentPage(p.id)
          close()
        })
        row.addEventListener('dblclick', (ev) => {
          if (!(ev.target as HTMLElement).closest('input')) rename()
        })
        main.addEventListener('keydown', (ev) => {
          const mains = Array.from(list.querySelectorAll<HTMLElement>('.cfu-page-main'))
          const at = mains.indexOf(main)
          if (ev.altKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
            // Alt+Arrow reorders (the drag has no keyboard twin otherwise); the row keeps focus through the rebuild.
            const to = at + (ev.key === 'ArrowDown' ? 1 : -1)
            if (!e.isReadonly && to >= 0 && to < mains.length) {
              e.movePage(p.id, to)
              render()
              e.announce(`Moved ${p.name} to position ${to + 1} of ${mains.length}`)
            }
          } else if (ev.key === 'F2') rename()
          else if (ev.key === 'ArrowDown') mains[at + 1]?.focus()
          else if (ev.key === 'ArrowUp') mains[at - 1]?.focus()
          else return
          ev.preventDefault()
        })
        // Drag to reorder.
        row.addEventListener('dragstart', (ev) => ev.dataTransfer?.setData('text/cf-page', p.id))
        row.addEventListener('dragover', (ev) => !readonly && ev.preventDefault())
        row.addEventListener('drop', (ev) => {
          const id = ev.dataTransfer?.getData('text/cf-page')
          if (!readonly && id && id !== p.id) {
            e.movePage(id, i)
            render()
          }
        })
        const more = iconButton({ icon: 'dots', label: `${p.name} options` })
        more.addEventListener('click', () => {
          let c2 = () => {}
          c2 = openPopover(
            ctx.root,
            more,
            buildMenu(
              [
                { label: 'Rename', icon: 'edit', kbd: 'F2', disabled: readonly, onSelect: () => rename() },
                { label: 'Duplicate', icon: 'duplicate', disabled: readonly, onSelect: () => (e.duplicatePage(p.id), render(), focusList()) },
                {
                  label: 'Delete',
                  icon: 'trash',
                  danger: true,
                  disabled: readonly || pages.length <= 1,
                  onSelect: () => {
                    e.deletePage(p.id)
                    render()
                    focusList()
                    ctx.toaster.show({ message: `Deleted “${p.name}”`, action: { label: 'Undo', run: () => (e.undo(), render()) } })
                  },
                },
              ],
              () => c2(),
              ctx.root,
            ),
            { placement: 'inline-end', align: 'start' },
          )
        })
        row.appendChild(more)
        list.appendChild(row)
      })
      if (keepFocus) list.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(keepFocus)}"]`)?.focus()
    }
    render()
    const add = h('button', { type: 'button', class: 'cfu-menu-item', disabled: readonly }, h('span', { class: 'cfu-menu-icon', html: icon('plus', 16) }), h('span', { class: 'cfu-menu-label' }, 'New page'))
    add.addEventListener('click', () => {
      e.createPage()
      render()
    })
    // Pages can change from elsewhere (a collaborator, an undo): rebuild the open list, once per frame at most.
    let frame: number | null = null
    const off = e.store.listen(({ diff }) => {
      const touches = (r: { typeName: string }) => r.typeName === 'page'
      if (frame !== null || !(Object.values(diff.added).some(touches) || Object.values(diff.removed).some(touches) || Object.values(diff.updated).some(([, to]) => touches(to)))) return
      frame = requestAnimationFrame(() => {
        frame = null
        // A rename in progress owns the row; its own commit rebuilds the list.
        if (!list.querySelector('input')) render()
      })
    })
    close = openPopover(ctx.root, btn, h('div', { class: 'cfu-menu cfu-pages-menu' }, list, h('div', { class: 'cfu-sep' }), add), {
      placement: 'bottom',
      align: 'start',
      label: 'Pages',
      onClose: () => {
        off()
        if (frame !== null) cancelAnimationFrame(frame)
        frame = null
      },
    })
    requestAnimationFrame(() => list.querySelector<HTMLElement>('.cfu-current .cfu-page-main')?.focus())
  }
  btn.addEventListener('click', open)
  return {
    el: btn,
    update() {
      const name = e.getCurrentPage().name
      if (label.textContent !== name) label.textContent = name
      setHidden(btn, e.getPages().length < 2 && e.state.isFocusMode)
    },
  }
}

// ---------------------------------------------------------------------------------------------

export function createZoomControls(ctx: UIContext): Component {
  const e = ctx.editor
  // Not `disabled`: a button that turns itself off after a press (the last undo) must keep keyboard focus.
  const undo = iconButton({ icon: 'undo', label: 'Undo', kbd: ctx.kbd('undo'), onClick: () => isSoftDisabled(undo) || ctx.run('undo', 'toolbar') })
  const redo = iconButton({ icon: 'redo', label: 'Redo', kbd: ctx.kbd('redo'), onClick: () => isSoftDisabled(redo) || ctx.run('redo', 'toolbar') })
  const out = iconButton({ icon: 'zoom-out', label: 'Zoom out', kbd: ctx.kbd('zoom-out'), onClick: () => ctx.run('zoom-out', 'toolbar') })
  const zin = iconButton({ icon: 'zoom-in', label: 'Zoom in', kbd: ctx.kbd('zoom-in'), onClick: () => ctx.run('zoom-in', 'toolbar') })
  const pct = h('button', { type: 'button', class: 'cfu-btn cfu-zoom-pct', 'data-tip': 'Zoom options', 'aria-haspopup': 'menu', 'aria-expanded': 'false' })
  pct.addEventListener('click', () => {
    let close = () => {}
    close = openPopover(
      ctx.root,
      pct,
      buildMenu(
        [
          actionItem(ctx, 'zoom-in', 'zoom-in'),
          actionItem(ctx, 'zoom-out', 'zoom-out'),
          actionItem(ctx, 'zoom-reset'),
          actionItem(ctx, 'zoom-to-fit', 'fit'),
          actionItem(ctx, 'zoom-to-selection'),
        ].filter(Boolean) as MenuEntry[],
        () => close(),
        ctx.root,
      ),
      { placement: 'top', align: 'start', label: 'Zoom options' },
    )
  })
  const el = h(
    'div',
    { class: 'cfu-bottom-left', 'data-cf-ui': '' },
    h('div', { class: 'cfu-panel cfu-zoom' }, out, pct, zin),
    h('div', { class: 'cfu-panel cfu-history' }, undo, redo),
  )
  return {
    el,
    update() {
      const z = `${Math.round(e.zoom * 100)}%`
      if (pct.textContent !== z) {
        pct.textContent = z
        pct.setAttribute('aria-label', `Zoom ${z}`)
      }
      setSoftDisabled(undo, !e.canUndo || e.isReadonly)
      setSoftDisabled(redo, !e.canRedo || e.isReadonly)
    },
  }
}

// ---------------------------------------------------------------------------------------------

export function createContextMenu(ctx: UIContext): () => void {
  const e = ctx.editor
  return e.on('contextmenu', ({ point }) => {
    let close = () => {}
    const sel = e.getSelectedShapes()
    const has = sel.length > 0
    const only = sel.length === 1 ? sel[0]! : null
    const entries = compactMenu(
      has
        ? [
            only && e.canEditShape(only) ? { label: only.type === 'frame' ? 'Rename' : 'Edit text', icon: 'edit', kbd: '↵', onSelect: () => e.startEditing(only.id) } : null,
            actionItem(ctx, 'cut', 'cut', 'Cut'),
            actionItem(ctx, 'copy', 'copy', 'Copy'),
            actionItem(ctx, 'paste', 'paste', 'Paste'),
            actionItem(ctx, 'duplicate', 'duplicate'),
            actionItem(ctx, 'delete', 'trash'),
            'separator',
            actionItem(ctx, 'copy-styles'),
            actionItem(ctx, 'paste-styles'),
            { label: 'Copy as PNG', icon: 'image', onSelect: () => void ctx.app.copyAsPng().then((ok) => ok && ctx.toaster.show({ message: 'Copied as PNG', kind: 'success' })).catch(() => ctx.toaster.show({ message: 'Couldn’t complete that', kind: 'error' })) },
            'separator',
            {
              label: 'Arrange',
              icon: 'layers',
              submenu: () => compactMenu([actionItem(ctx, 'bring-to-front', 'bring-front'), actionItem(ctx, 'bring-forward', 'bring-forward'), actionItem(ctx, 'send-backward', 'send-backward'), actionItem(ctx, 'send-to-back', 'send-back')]),
            },
            sel.length > 1
              ? {
                  label: 'Align',
                  icon: 'align-left',
                  submenu: () =>
                    compactMenu([
                      actionItem(ctx, 'align-left', 'align-left'),
                      actionItem(ctx, 'align-center-horizontal', 'align-center-h'),
                      actionItem(ctx, 'align-right', 'align-right'),
                      'separator',
                      actionItem(ctx, 'align-top', 'align-top'),
                      actionItem(ctx, 'align-center-vertical', 'align-center-v'),
                      actionItem(ctx, 'align-bottom', 'align-bottom'),
                      'separator',
                      actionItem(ctx, 'distribute-horizontal', 'distribute-h'),
                      actionItem(ctx, 'distribute-vertical', 'distribute-v'),
                      actionItem(ctx, 'stack-horizontal', 'stack-h'),
                      actionItem(ctx, 'stack-vertical', 'stack-v'),
                    ]),
                }
              : null,
            {
              label: 'Transform',
              icon: 'rotate-cw',
              submenu: () => compactMenu([actionItem(ctx, 'flip-horizontal', 'flip-h'), actionItem(ctx, 'flip-vertical', 'flip-v'), actionItem(ctx, 'rotate-cw', 'rotate-cw'), actionItem(ctx, 'rotate-ccw', 'rotate-ccw')]),
            },
            sel.length > 1 ? actionItem(ctx, 'group', 'group') : null,
            sel.some((s) => s.groupIds.length) ? actionItem(ctx, 'ungroup', 'ungroup') : null,
            actionItem(ctx, 'toggle-lock', sel.every((s) => s.locked) ? 'unlock' : 'lock', sel.every((s) => s.locked) ? 'Unlock' : 'Lock'),
            actionItem(ctx, 'zoom-to-selection'),
          ]
        : [
            actionItem(ctx, 'paste', 'paste', 'Paste'),
            actionItem(ctx, 'select-all'),
            'separator',
            actionItem(ctx, 'undo', 'undo'),
            actionItem(ctx, 'redo', 'redo'),
            'separator',
            actionItem(ctx, 'toggle-grid', 'grid'),
            actionItem(ctx, 'toggle-object-snap', 'magnet'),
            actionItem(ctx, 'zoom-to-fit', 'fit'),
            actionItem(ctx, 'toggle-dark-mode', 'moon'),
          ],
    )
    // Paste here: use the menu's position.
    const pastePoint = e.screenToPage(point)
    for (const en of entries) if (typeof en === 'object' && 'id' in en && en.id === 'paste') en.onSelect = () => e.emit('request-paste', { point: pastePoint })
    close = openPopover(ctx.root, point, buildMenu(entries, () => close(), ctx.root), { placement: 'bottom', align: 'start', label: 'Context menu', returnFocus: ctx.app.root })
  })
}

export function createHelpButton(ctx: UIContext): Component {
  const b = iconButton({ icon: 'keyboard', label: 'Keyboard shortcuts', kbd: '?', onClick: () => ctx.openShortcuts() })
  return { el: b, update() {} }
}

export function createPanelToggles(ctx: UIContext, opts: { layers?: boolean } = {}): Component {
  const layers = iconButton({ icon: 'layers', label: 'Layers', onClick: () => ctx.setPanel('layers', !ctx.panels.layers) })
  const el = h('div', { class: 'cfu-panel cfu-toggles' }, layers)
  // No layers panel mounted: no button for it.
  if (opts.layers === false) layers.hidden = true
  return {
    el,
    update() {
      setPressed(layers, ctx.panels.layers)
    },
  }
}
