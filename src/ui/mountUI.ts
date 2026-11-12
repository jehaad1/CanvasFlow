import type { ActionDefinition } from '../core/index'
import type { CanvasFlowApp } from '../dom/index'
import type { Component, UIContext, UIPanels } from './context'
import { createToolbar } from './Toolbar'
import type { ToolbarTool } from './Toolbar'
import { createStylePanel } from './StylePanel'
import { createContextMenu, createMainMenu, createPageMenu, createPanelToggles, createZoomControls, createHelpButton } from './Menus'
import { openCommandPalette, openShortcutsDialog } from './Palette'
import { createEmptyHint, createLayersPanel, createMinimap } from './Panels'
import { closeAllPopovers, closeTopDialog, closeTopPopover, focusedIn, handlesOwnEscape, h, iconButton, installTooltips, setHidden, setPressed, Toaster } from './primitives'
import type { MenuEntry } from './primitives'
import { UI_CSS } from './css'
import { injectStyles } from '../dom/index'

export interface UIOptions {
  /** Hide whole areas: each is shown unless set to `false`. */
  toolbar?: boolean
  stylePanel?: boolean
  menu?: boolean
  pages?: boolean
  zoom?: boolean
  layers?: boolean
  minimap?: boolean
  /** The hint shown on an empty canvas. */
  emptyHint?: boolean
  /** Replace the toolbar's tools. */
  tools?: ToolbarTool[]
  moreTools?: ToolbarTool[]
  /** Slots for app-specific UI (top-right is common for share / presence). */
  topRight?: HTMLElement[]
  /** Brand / navigation placed before the menu (logo, back to home…). */
  topLeft?: HTMLElement[]
  /** Extra entries at the top of the main menu (app commands). */
  menuItems?: (ctx: UIContext) => MenuEntry[]
  /** Panels open initially (all closed by default). The layers and minimap choices are remembered in localStorage (`canvasflow:panels`) and win over this. */
  panels?: Partial<UIPanels>
}

export interface CanvasFlowUI {
  ctx: UIContext
  toaster: Toaster
  /** Add a component (it gets `update()` calls). */
  add(component: Component, slot?: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right' | 'left' | 'right'): () => void
  destroy(): void
}

/** Mount the default UI on a CanvasFlow app. Every piece can be turned off or replaced. */
export function mountUI(app: CanvasFlowApp, options: UIOptions = {}): CanvasFlowUI {
  const editor = app.editor
  // A canvas inside a shadow root is styled from that root; the page's own styles do not reach it.
  const rootNode = app.root.getRootNode?.() as (Node & { host?: Element }) | undefined
  injectStyles(app.root.ownerDocument, UI_CSS, 'canvasflow-ui-css', rootNode && rootNode !== app.root.ownerDocument && rootNode.host ? (rootNode as unknown as ShadowRoot) : undefined)
  const root = h('div', { class: 'cfu-root', 'data-cf-ui': '' })
  app.uiLayer.appendChild(root)

  const slots = {
    'top-left': h('div', { class: 'cfu-slot cfu-top-left' }),
    'top-center': h('div', { class: 'cfu-slot cfu-top-center' }),
    'top-right': h('div', { class: 'cfu-slot cfu-top-right' }),
    left: h('div', { class: 'cfu-slot cfu-left' }),
    right: h('div', { class: 'cfu-slot cfu-right' }),
    'bottom-left': h('div', { class: 'cfu-slot cfu-bottom-left-slot' }),
    'bottom-center': h('div', { class: 'cfu-slot cfu-bottom-center' }),
    'bottom-right': h('div', { class: 'cfu-slot cfu-bottom-right' }),
  }
  for (const s of Object.values(slots)) root.appendChild(s)
  const toaster = new Toaster(root)

  let panels: UIPanels = { layers: false, minimap: false, styles: false, ...options.panels }
  try {
    const saved = JSON.parse(localStorage.getItem('canvasflow:panels') ?? '{}')
    // Stored data is untrusted: only real booleans for known panels.
    if (saved && typeof saved === 'object') {
      if (typeof saved.layers === 'boolean') panels.layers = saved.layers
      if (typeof saved.minimap === 'boolean') panels.minimap = saved.minimap
    }
    panels = { ...panels, styles: false }
  } catch {
    // ignore
  }

  const components: Component[] = []
  let frame: number | null = null
  let destroyed = false
  const refresh = () => {
    if (frame === null && !destroyed) frame = requestAnimationFrame(update)
  }
  const update = () => {
    frame = null
    const w = app.root.clientWidth
    root.classList.toggle('cfu-mobile', w < 640)
    root.classList.toggle('cfu-compact', w < 900)
    const held = focusedIn(root)
    root.classList.toggle('cfu-focus-mode', editor.state.isFocusMode)
    // Focus mode hides the panels with CSS: a control that held focus would leave the keyboard on the page body.
    if (editor.state.isFocusMode && held && root.contains(held) && held.closest('.cfu-left,.cfu-right,.cfu-top-center,.cfu-bottom-left-slot')) app.focus()
    root.classList.toggle('cfu-coarse', editor.state.isCoarsePointer)
    root.dataset.theme = editor.state.theme
    // The interface follows the document's resolved direction (it lives inside the app root, so `dir` is inherited).
    root.dataset.dir = editor.state.direction
    for (const c of components) c.update()
  }

  const ctx: UIContext = {
    app,
    editor,
    root,
    toaster,
    get panels() {
      return panels
    },
    setPanel(name, open) {
      panels = { ...panels, [name]: open }
      try {
        const { styles: _s, ...persist } = panels
        localStorage.setItem('canvasflow:panels', JSON.stringify(persist))
      } catch {
        // ignore
      }
      refresh()
    },
    openPalette: (q) => openCommandPalette(ctx, q),
    openShortcuts: () => openShortcutsDialog(ctx),
    kbd: (id) => editor.actions.shortcutText(id),
    run: (id, source = 'toolbar') => {
      editor.actions.run(id, source)
      // Return keyboard focus to the canvas after toolbar clicks (shortcuts keep working).
      const active = focusedIn(root) as HTMLElement | null
      if (source === 'toolbar' && active && root.contains(active) && !active.matches(':focus-visible')) app.focus()
    },
    refresh,
  } as UIContext

  // App-level actions (one registry → shortcuts, palette, help sheet).
  const uiActions: ActionDefinition[] = [
    { id: 'open-palette', label: 'Command palette', kbd: 'mod+k', group: 'view', icon: 'search', readonlyOk: true, hidden: true, run: () => ctx.openPalette() },
    { id: 'show-shortcuts', label: 'Keyboard shortcuts', kbd: '?,mod+/', group: 'view', icon: 'keyboard', readonlyOk: true, run: () => ctx.openShortcuts() },
    { id: 'save-file', label: 'Save to file', kbd: 'mod+s', group: 'edit', icon: 'save', readonlyOk: true, run: () => void app.saveFile().then((ok) => ok && toaster.show({ message: 'Saved', kind: 'success' })) },
    { id: 'open-file', label: 'Open file', kbd: 'mod+o', group: 'edit', icon: 'folder', run: () => void app.openFile() },
    { id: 'export-png', label: 'Export PNG', kbd: 'mod+shift+e', group: 'edit', icon: 'download', readonlyOk: true, run: () => void app.downloadPng().catch(() => toaster.show({ message: 'Couldn’t export the image', kind: 'error' })) },
    { id: 'toggle-direction', label: 'Right-to-left layout', group: 'view', icon: 'dir-rtl', readonlyOk: true, checked: () => editor.state.direction === 'rtl', run: () => app.setDirection(editor.state.direction === 'rtl' ? 'ltr' : 'rtl') },
    // A panel that is not mounted has no toggle: no shortcut, no palette row, no menu entry.
    ...(options.layers !== false
      ? [{ id: 'toggle-layers', label: 'Layers panel', kbd: 'alt+l', group: 'view', icon: 'layers', readonlyOk: true, checked: () => panels.layers, run: () => ctx.setPanel('layers', !panels.layers) } satisfies ActionDefinition]
      : []),
    ...(options.minimap !== false
      ? [{ id: 'toggle-minimap', label: 'Minimap', kbd: 'alt+m', group: 'view', icon: 'map', readonlyOk: true, checked: () => panels.minimap, run: () => ctx.setPanel('minimap', !panels.minimap) } satisfies ActionDefinition]
      : []),
  ]
  const offActions = editor.actions.registerMany(uiActions)

  const add = (c: Component, slot: keyof typeof slots = 'top-left') => {
    components.push(c)
    slots[slot].appendChild(c.el)
    c.update()
    return () => {
      const i = components.indexOf(c)
      if (i >= 0) components.splice(i, 1)
      c.el.remove()
      c.dispose?.()
    }
  }

  // Layout.
  if (options.menu !== false || options.pages !== false) {
    const bar = h('div', { class: 'cfu-panel cfu-topbar' })
    for (const el of options.topLeft ?? []) bar.appendChild(el)
    const parts: Component[] = []
    if (options.menu !== false) parts.push(createMainMenu(ctx, options.menuItems))
    if (options.pages !== false) parts.push(createPageMenu(ctx))
    for (const p of parts) bar.appendChild(p.el)
    add({ el: bar, update: () => parts.forEach((p) => p.update()) }, 'top-left')
  }
  if (options.toolbar !== false) add(createToolbar(ctx, options.tools, options.moreTools), 'top-center')
  if (options.stylePanel !== false) {
    add(createStylePanel(ctx), 'left')
    // Mobile: a button to show/hide the style sheet.
    const toggle = iconButton({ icon: 'fill-semi', label: 'Styles', class: 'cfu-style-toggle', onClick: () => ctx.setPanel('styles', !panels.styles) })
    add(
      {
        el: toggle,
        update() {
          setPressed(toggle, panels.styles)
          setHidden(toggle, !root.classList.contains('cfu-mobile') || editor.isReadonly || (!editor.getSelectedIds().length && !editor.toolShapeType()))
        },
      },
      'bottom-right',
    )
  }
  const right = h('div', { class: 'cfu-top-right-row' })
  for (const el of options.topRight ?? []) right.appendChild(el)
  const toggles = createPanelToggles(ctx, { layers: options.layers !== false })
  const help = createHelpButton(ctx)
  right.appendChild(toggles.el)
  toggles.el.appendChild(help.el)
  add({ el: right, update: () => (toggles.update(), help.update()) }, 'top-right')
  if (options.zoom !== false) add(createZoomControls(ctx), 'bottom-left')
  if (options.minimap !== false) add(createMinimap(ctx), 'bottom-right')
  if (options.layers !== false) add(createLayersPanel(ctx), 'right')
  if (options.emptyHint !== false) {
    const hint = createEmptyHint(ctx)
    components.push(hint)
    root.appendChild(hint.el)
  }

  const offContext = createContextMenu(ctx)
  const offTips = installTooltips(root)

  // Toasts from the editor, with Undo where it applies.
  const offToast = editor.on('toast', (t) =>
    toaster.show({ message: t.message, kind: t.kind, duration: t.duration, actions: t.actions, action: t.action ?? (t.undoable ? { label: 'Undo', run: () => editor.undo() } : undefined) }),
  )
  // A board from a newer build was loaded before this UI existed (the notice went to nobody).
  if (editor.isFromNewerVersion) editor.emit('toast', { message: 'This board was made with a newer version, so it is open for viewing only', kind: 'warning' })
  // Escape peels one UI layer at a time (innermost menu first, then the canvas gets it).
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && !handlesOwnEscape(ev) && (closeTopPopover(root) || closeTopDialog(root))) {
      ev.stopPropagation()
      ev.preventDefault()
    }
  }
  const win = app.root.ownerDocument.defaultView ?? window
  win.addEventListener('keydown', onKey, true)

  const offSub = editor.subscribe(refresh)
  // A rebound shortcut changes the text shown in the empty hint.
  const offBindings = editor.actions.onChange(refresh)
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(refresh) : null
  ro?.observe(app.root)
  update()

  return {
    ctx,
    toaster,
    add,
    destroy() {
      if (destroyed) return
      destroyed = true
      if (frame !== null) cancelAnimationFrame(frame)
      // Open menus hold document listeners: close them before the root goes away.
      closeAllPopovers(root)
      toaster.clear()
      offSub()
      offBindings()
      offToast()
      offContext()
      offTips()
      offActions()
      ro?.disconnect()
      win.removeEventListener('keydown', onKey, true)
      for (const c of components) c.dispose?.()
      root.remove()
    },
  }
}
