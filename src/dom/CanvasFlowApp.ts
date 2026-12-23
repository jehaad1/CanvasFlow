import type { Editor, EditorOptions, ExportOptions, PersistenceController, StorageAdapter, Theme } from '../core/index'
import { createEditor, darkTheme, lightTheme, persistencePlugin, themeToCssVars } from '../core/index'
import { SvgRenderer } from './SvgRenderer'
import { Overlay } from './Overlay'
import type { OverlayLayer } from './Overlay'
import { InputManager } from './InputManager'
import { TextEditor } from './TextEditor'
import { createCanvasMeasurer } from './measure'
import { cssCursor, injectCanvasStyles } from './styles'
import {
  insertDataTransfer,
  insertImageFiles,
  insertText,
  openDocumentFile,
  pasteFromSystemClipboard,
  pickFiles,
  saveDocumentFile,
  writeContentToDataTransfer,
  writeSystemClipboard,
} from './external'
import type { PngOptions } from './export'
import { copyAsPng, copyAsSvg, downloadPng, downloadSvg, exportPng, exportSvg } from './export'
import { indexedDBAdapter, localStorageAdapter, safeLocalStorage } from './persistence'

export interface CanvasFlowOptions extends EditorOptions {
  /** Use an existing editor instead of creating one. */
  editor?: Editor
  /** Autosave key (IndexedDB by default). */
  persistenceKey?: string
  /**
   * Storage for autosave (defaults to IndexedDB, or localStorage where there is no IndexedDB). Session state (camera, page,
   * preferences) goes to localStorage when the browser allows it, else beside the document.
   */
  storage?: StorageAdapter
  /** Custom themes. */
  themes?: { light?: Theme; dark?: Theme }
  /** Follow the OS color scheme, now and when it changes, until the user picks a theme (default true). `false` starts light. A theme set in `initialState` wins at start. */
  followSystemTheme?: boolean
  /** Accessible name of the canvas (default `Canvas`). */
  label?: string
  /**
   * Layout direction. `auto` (the default) follows the page (`dir` on the container or any ancestor, and `<html dir>`);
   * `ltr` and `rtl` force it. It mirrors the interface and sets where text with no direction of its own (empty labels,
   * digits) flows; the canvas itself is never flipped, and each text still follows its own letters (or its own `dir` style).
   */
  dir?: 'auto' | 'ltr' | 'rtl'
}

export interface CanvasFlowApp {
  editor: Editor
  root: HTMLDivElement
  renderer: SvgRenderer
  overlay: Overlay
  /**
   * Autosave controller (when persistenceKey is set). If another tab saves the board while this one has unsaved edits, the app
   * shows a toast with "Keep mine" / "Use theirs" and calls `persistence.resolveConflict` for you.
   */
  persistence: PersistenceController | null
  /** Container for UI kits (toolbar, menus…), above the canvas. */
  uiLayer: HTMLDivElement
  addOverlayLayer(fn: OverlayLayer, order?: number): () => void
  /** The layout direction setting (`auto` follows the page). */
  readonly direction: 'auto' | 'ltr' | 'rtl'
  /** Change the layout direction at runtime. */
  setDirection(direction: 'auto' | 'ltr' | 'rtl'): void
  /** Request a repaint on the next frame. */
  invalidate(): void
  exportSvg(opts?: ExportOptions): string | null
  exportPng(opts?: PngOptions): Promise<Blob | null>
  downloadPng(opts?: PngOptions): Promise<boolean>
  downloadSvg(opts?: ExportOptions): boolean
  copyAsPng(opts?: PngOptions): Promise<boolean>
  copyAsSvg(opts?: ExportOptions): Promise<boolean>
  saveFile(): Promise<boolean>
  openFile(): Promise<boolean>
  insertImages(files?: File[]): Promise<string[]>
  insertText(text: string): Promise<string[]>
  paste(): Promise<string[]>
  focus(): void
  destroy(): void
}

const isApplePlatform = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)

/**
 * Mount a full CanvasFlow canvas into `container`. Framework-agnostic: works from plain JS, React,
 * Vue, Svelte, Solid, Angular, web components…
 */
export function createCanvasFlow(container: HTMLElement, options: CanvasFlowOptions = {}): CanvasFlowApp {
  const doc = container.ownerDocument
  const win = doc.defaultView ?? window
  // A canvas inside a shadow root is styled from that root; the page's own styles do not reach it.
  const rootNode = container.getRootNode?.() as (Node & { host?: Element }) | undefined
  injectCanvasStyles(doc, rootNode && rootNode !== doc && rootNode.host ? (rootNode as unknown as ShadowRoot) : undefined)

  const plugins = [...(options.plugins ?? [])]
  let persistence: PersistenceController | null = null
  let providedPersistence: ReturnType<typeof persistencePlugin> | null = null
  let conflictOffered = false
  if (options.persistenceKey) {
    const p = persistencePlugin({
      key: options.persistenceKey,
      storage: options.storage ?? (typeof indexedDB !== 'undefined' ? indexedDBAdapter() : localStorageAdapter()),
      sessionStorage: safeLocalStorage() ? localStorageAdapter() : undefined,
      onStatus: (s) => {
        // Another tab saved this board while this one had unsaved edits: both are kept until the user picks one.
        // An error and its recovery report 'conflict' again: the toast is still up, so it is offered once per conflict.
        if (s === 'saved' || s === 'idle') conflictOffered = false
        if (s !== 'conflict' || conflictOffered) return
        conflictOffered = true
        editor.emit('toast', {
          message: 'This board was changed in another tab',
          kind: 'warning',
          duration: Infinity,
          actions: [
            { label: 'Keep mine', run: () => { conflictOffered = false; void p.controller.resolveConflict('local') } },
            { label: 'Use theirs', run: () => { conflictOffered = false; void p.controller.resolveConflict('external') } },
          ],
        })
      },
    })
    persistence = p.controller
    // With an editor of its own the app passes the plugin to `createEditor`; a provided editor gets it through `editor.use` below.
    if (options.editor) providedPersistence = p
    else plugins.push(p)
  }
  const prefersDark = options.followSystemTheme !== false && win.matchMedia?.('(prefers-color-scheme: dark)').matches
  const reduceMotion = !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const editor =
    options.editor ??
    createEditor({
      isApple: isApplePlatform(),
      measurer: createCanvasMeasurer(doc),
      ...options,
      plugins,
      initialState: { theme: prefersDark ? 'dark' : 'light', reduceMotion, ...options.initialState },
    })
  // A provided editor was built without `initialState`: the OS preference for less motion still applies (it never turns it off).
  if (options.editor && reduceMotion && !editor.state.reduceMotion) editor.updateState({ reduceMotion: true })
  // A provided editor was built without this plugin: install it here, or `persistenceKey` would hand back a controller that never saves.
  let uninstallPersistence: (() => void) | null = null
  if (options.editor && providedPersistence) uninstallPersistence = editor.use(providedPersistence)

  const root = doc.createElement('div')
  root.className = 'cf-root'
  root.tabIndex = 0
  root.setAttribute('role', 'application')
  root.setAttribute('aria-roledescription', 'canvas')
  root.setAttribute('aria-label', options.label ?? 'Canvas')
  root.dataset.dropLabel = 'Drop images or .canvasflow files to add them'
  container.appendChild(root)

  const grid = doc.createElement('div')
  grid.className = 'cf-grid'
  root.appendChild(grid)

  const renderer = new SvgRenderer(editor, root)
  const overlay = new Overlay(editor, root)
  const textEditor = new TextEditor(editor, root)
  const uiLayer = doc.createElement('div')
  uiLayer.className = 'cf-ui-layer'
  uiLayer.dataset.cfUi = ''
  uiLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:10'
  root.appendChild(uiLayer)
  const live = doc.createElement('div')
  live.className = 'cf-live'
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  root.appendChild(live)

  const input = new InputManager(editor, root)

  // Never lose work on close / tab switch.
  const onHide = () => {
    if (doc.visibilityState === 'hidden') void persistence?.flush()
  }
  const onPageHide = () => persistence?.flushSync()
  doc.addEventListener('visibilitychange', onHide)
  win.addEventListener('pagehide', onPageHide)

  // ---------------------------------------------------------------------------------------------
  // Theme

  const themes = { light: options.themes?.light ?? lightTheme, dark: options.themes?.dark ?? darkTheme }
  let appliedTheme = ''
  const applyTheme = () => {
    const id = editor.state.theme
    if (id === appliedTheme) return
    appliedTheme = id
    const t = themes[id] ?? lightTheme
    for (const [k, v] of Object.entries(themeToCssVars(t))) root.style.setProperty(k, v)
    root.dataset.theme = id
  }

  // ---------------------------------------------------------------------------------------------
  // Direction: the setting is `auto` (follow the page), `ltr` or `rtl`; the editor always holds the resolved one.

  let dirSetting: 'auto' | 'ltr' | 'rtl' = options.dir ?? 'auto'
  const pageDirection = (): 'ltr' | 'rtl' => (win.getComputedStyle(root).direction === 'rtl' || root.closest('[dir]')?.getAttribute('dir') === 'rtl' ? 'rtl' : 'ltr')
  const applyDirection = () => {
    if (dirSetting === 'auto') root.removeAttribute('dir')
    else root.setAttribute('dir', dirSetting)
    editor.setDirection(dirSetting === 'auto' ? pageDirection() : dirSetting)
  }
  applyDirection()
  // A page that flips `dir` at runtime (a language switch) takes the canvas with it.
  const dirObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => dirSetting === 'auto' && applyDirection()) : null
  // `direction` is inherited through shadow hosts, so the walk goes up through them too (`parentElement` stops at the shadow root).
  for (let el: Element | null = container; el; el = el.parentElement ?? (el.getRootNode() as Partial<ShadowRoot>).host ?? null) dirObserver?.observe(el, { attributes: true, attributeFilter: ['dir'] })

  // ---------------------------------------------------------------------------------------------
  // Grid (CSS backgrounds: zero DOM per dot)

  let gridKey = ''
  let gridImage = ''
  const renderGrid = () => {
    const mode = editor.state.grid
    const cam = editor.camera
    const rawGrid = editor.getDocument().gridSize
    // The grid size is a document field and the zoom can come from storage: a zero, negative or NaN value would make the
    // loop below spin forever (every frame, in every client that opens the board).
    const size0 = typeof rawGrid === 'number' && Number.isFinite(rawGrid) && rawGrid > 0 ? Math.max(rawGrid, 0.01) : 20
    let size = size0 * cam.z
    if (!(size > 0) || !Number.isFinite(size)) size = size0
    while (size < 10) size *= 5
    const key = `${mode}|${cam.x}|${cam.y}|${cam.z}|${size0}`
    if (key === gridKey) return
    gridKey = key
    const image =
      mode === 'none'
        ? 'none'
        : mode === 'dots'
          ? `radial-gradient(circle at 0.5px 0.5px, var(--cf-grid) 1px, transparent 1.2px)`
          : ['right', 'bottom'].map((to) => `linear-gradient(to ${to}, var(--cf-grid) 1px, transparent 1px)`).join(', ')
    // The picture depends on the mode alone: a camera move only shifts and scales it.
    if (image !== gridImage) grid.style.backgroundImage = gridImage = image
    if (mode === 'none') return
    const ox = (cam.x * cam.z) % size
    const oy = (cam.y * cam.z) % size
    grid.style.backgroundSize = `${size}px ${size}px`
    grid.style.backgroundPosition = `${ox}px ${oy}px`
  }

  // ---------------------------------------------------------------------------------------------
  // Render loop: changes mark dirty, one paint per frame.

  let frame: number | null = null
  let destroyed = false
  /** Aborted at destroy: a file dialog still open then must not leave its node and listeners behind. */
  const lifetime = new AbortController()
  let lastCursor = ''
  let lastAnnouncement = ''
  const paint = () => {
    frame = null
    applyTheme()
    renderGrid()
    const more = renderer.render(true)
    overlay.render()
    textEditor.sync()
    const c = editor.state.cursor
    const css = cssCursor(c.type, c.rotation)
    if (css !== lastCursor) {
      lastCursor = css
      root.style.cursor = css
    }
    if (editor.state.announcement !== lastAnnouncement) {
      lastAnnouncement = editor.state.announcement
      live.textContent = lastAnnouncement
    }
    if (root.dataset.tool !== editor.state.toolId) root.dataset.tool = editor.state.toolId
    const readonly = String(editor.state.readonly)
    if (root.dataset.readonly !== readonly) root.dataset.readonly = readonly
    // Laser trails keep fading while visible, and shapes just outside the view are mounted over the next frames.
    if (more || editor.state.laser.length) invalidate()
  }
  const invalidate = () => {
    if (frame === null && !destroyed) frame = win.requestAnimationFrame(paint)
  }
  const offSub = editor.subscribe(invalidate)
  // Layers still mounted at destroy: their `subscribe` cleanups must run too (a peer-cursor layer listens to a live client).
  const layerRemovers = new Set<() => void>()

  // Fonts changing metrics (web fonts arriving) → re-measure text.
  const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts
  const onFonts = () => {
    if (destroyed) return
    editor.invalidateGeometry()
    renderer.invalidate()
    invalidate()
  }
  fonts?.ready?.then(onFonts).catch(() => {})
  fonts?.addEventListener?.('loadingdone', onFonts)

  // Size.
  const ro =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          input.updateRect()
          // Mounted before it was attached (or before the page set its direction)? The first size is when it can tell.
          if (dirSetting === 'auto') applyDirection()
        })
      : null
  ro?.observe(root)
  input.updateRect()

  // OS theme / motion preference changes.
  const mqDark = win.matchMedia?.('(prefers-color-scheme: dark)')
  const mqMotion = win.matchMedia?.('(prefers-reduced-motion: reduce)')
  let userPickedTheme = false
  const offTheme = editor.on('action', ({ id }) => {
    if (id === 'toggle-dark-mode') userPickedTheme = true
  })
  const onDark = (e: MediaQueryListEvent) => {
    if (!userPickedTheme && options.followSystemTheme !== false) editor.setTheme(e.matches ? 'dark' : 'light')
  }
  const onMotion = (e: MediaQueryListEvent) => editor.updateState({ reduceMotion: e.matches })
  mqDark?.addEventListener?.('change', onDark)
  mqMotion?.addEventListener?.('change', onMotion)

  // ---------------------------------------------------------------------------------------------
  // Clipboard (native events work without permission prompts)

  const ownsClipboard = (e: Event) => {
    // Inside a shadow root the document sees the host as the target: read the real one.
    const t = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))) return false
    const tree = root.getRootNode() as { activeElement?: Element | null; host?: Element }
    const active = tree.activeElement ?? doc.activeElement
    return root.contains(active) || ((!active || active === doc.body || active === tree.host) && input.isPointerInside)
  }
  const pointerPage = () => (input.isPointerInside ? editor.inputs.currentPage : undefined)
  const onCopy = (e: ClipboardEvent) => {
    if (!ownsClipboard(e) || editor.state.editingId) return
    const content = editor.copy()
    if (!content || !e.clipboardData) return
    e.preventDefault()
    writeContentToDataTransfer(e.clipboardData, content)
  }
  const onCut = (e: ClipboardEvent) => {
    if (!ownsClipboard(e) || editor.state.editingId || editor.isReadonly) return
    const content = editor.getContent(editor.getSelectedIds())
    if (!content || !e.clipboardData) return
    e.preventDefault()
    writeContentToDataTransfer(e.clipboardData, content)
    editor.cut()
  }
  const onPaste = (e: ClipboardEvent) => {
    if (!ownsClipboard(e) || editor.state.editingId || editor.isReadonly || !e.clipboardData) return
    e.preventDefault()
    void insertDataTransfer(editor, e.clipboardData, pointerPage()).catch(() => {})
  }
  doc.addEventListener('copy', onCopy)
  doc.addEventListener('cut', onCut)
  doc.addEventListener('paste', onPaste)
  const offCopyEvt = editor.on('copy', ({ content }) => void writeSystemClipboard(content))
  const offPasteReq = editor.on('request-paste', ({ point }) => void pasteFromSystemClipboard(editor, point ?? pointerPage()))
  const offImageReq = editor.on('request-image', async () => {
    const files = await pickFiles('image/*', true, doc, lifetime.signal)
    if (files.length && !destroyed) await insertImageFiles(editor, files)
  })

  // ---------------------------------------------------------------------------------------------
  // Drag & drop files anywhere on the canvas

  let dragDepth = 0
  const typesOf = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? [])
  const hasFiles = (e: DragEvent) => typesOf(e).some((t) => t === 'Files' || t === 'application/x-canvasflow-item')
  /**
   * Text, a link or a selection dragged in from another page: unanswered, the browser would navigate this tab to the dropped link
   * and leave the board. It becomes text on the board, like a paste. Text fields keep their own drag and drop.
   */
  const hasText = (e: DragEvent) => {
    const origin = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null
    if (origin?.closest?.('[data-cf-ui],.cf-text-editor') || origin?.isContentEditable || /^(INPUT|TEXTAREA)$/.test(origin?.tagName ?? '')) return false
    return typesOf(e).some((t) => t === 'text/plain' || t === 'text/uri-list' || t === 'text/html')
  }
  const onDragEnter = (e: DragEvent) => {
    if (editor.isReadonly) return
    if (hasFiles(e)) {
      e.preventDefault()
      dragDepth++
      root.dataset.draggingFile = 'true'
    } else if (hasText(e)) e.preventDefault()
  }
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e) && !hasText(e)) return
    // Read-only: say so, instead of letting the browser navigate away to the dropped file.
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = editor.isReadonly ? 'none' : 'copy'
  }
  const onDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (!dragDepth) delete root.dataset.draggingFile
  }
  const onDrop = (e: DragEvent) => {
    dragDepth = 0
    delete root.dataset.draggingFile
    if (!e.dataTransfer || editor.isReadonly) return
    // A drop that bubbles up from a text field (the shape being edited, a panel's input) is the field's: taking it here would cancel
    // the field's own insertion and put the text on the board as well.
    if (!hasFiles(e) && !hasText(e)) return
    e.preventDefault()
    const r = root.getBoundingClientRect()
    const point = editor.screenToPage({ x: e.clientX - r.left, y: e.clientY - r.top })
    void insertDataTransfer(editor, e.dataTransfer, point).catch(() => {})
  }
  root.addEventListener('dragenter', onDragEnter)
  root.addEventListener('dragover', onDragOver)
  root.addEventListener('dragleave', onDragLeave)
  root.addEventListener('drop', onDrop)

  paint()

  const app: CanvasFlowApp = {
    editor,
    root,
    renderer,
    overlay,
    uiLayer,
    persistence,
    addOverlayLayer: (fn, order) => {
      const off = overlay.addLayer(fn, order)
      const unsubscribe = fn.subscribe?.(invalidate)
      invalidate()
      let removed = false
      const remove = () => {
        if (removed) return
        removed = true
        layerRemovers.delete(remove)
        unsubscribe?.()
        off()
        invalidate()
      }
      layerRemovers.add(remove)
      return remove
    },
    get direction() {
      return dirSetting
    },
    setDirection: (direction) => {
      dirSetting = direction
      applyDirection()
      invalidate()
    },
    invalidate,
    exportSvg: (o) => exportSvg(editor, o),
    exportPng: (o) => exportPng(editor, o),
    downloadPng: (o) => downloadPng(editor, o),
    downloadSvg: (o) => downloadSvg(editor, o),
    copyAsPng: (o) => copyAsPng(editor, o),
    copyAsSvg: (o) => copyAsSvg(editor, o),
    saveFile: () => saveDocumentFile(editor),
    openFile: () => openDocumentFile(editor, doc, lifetime.signal),
    insertImages: async (files) => insertImageFiles(editor, files ?? (await pickFiles('image/*', true, doc, lifetime.signal))),
    insertText: (text) => insertText(editor, text),
    paste: () => pasteFromSystemClipboard(editor, pointerPage()),
    focus: () => root.focus({ preventScroll: true }),
    destroy: () => {
      if (destroyed) return
      destroyed = true
      lifetime.abort()
      if (frame !== null) win.cancelAnimationFrame(frame)
      for (const remove of Array.from(layerRemovers)) remove()
      offSub()
      offTheme()
      dirObserver?.disconnect()
      offCopyEvt()
      offPasteReq()
      offImageReq()
      fonts?.removeEventListener?.('loadingdone', onFonts)
      mqDark?.removeEventListener?.('change', onDark)
      mqMotion?.removeEventListener?.('change', onMotion)
      doc.removeEventListener('visibilitychange', onHide)
      win.removeEventListener('pagehide', onPageHide)
      doc.removeEventListener('copy', onCopy)
      doc.removeEventListener('cut', onCut)
      doc.removeEventListener('paste', onPaste)
      ro?.disconnect()
      input.dispose()
      textEditor.dispose()
      overlay.dispose()
      renderer.dispose()
      root.remove()
      uninstallPersistence?.()
      if (!options.editor) editor.dispose()
    },
  }
  return app
}
