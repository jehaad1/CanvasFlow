import type { CanvasFlowApp, CanvasFlowOptions } from './CanvasFlowApp'
import { createCanvasFlow } from './CanvasFlowApp'

type Extension = (app: CanvasFlowApp) => void | (() => void)

// SSR-safe: importing this module on a server must not touch DOM globals.
const ElementBase = (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) as typeof HTMLElement

/**
 * `<canvas-flow>` custom element: drop it into any framework or plain HTML.
 *
 * Attributes: `theme="light|dark"`, `readonly`, `persistence-key="my-doc"`, `grid="dots|lines|none"`. The layout direction follows the
 * element's own `dir` (or any ancestor's).
 * Properties: `.editor`, `.app`, `.options` (set before connecting), `.extensions` (UI kits, plugins).
 */
export class CanvasFlowElement extends ElementBase {
  static observedAttributes = ['theme', 'readonly', 'grid']
  app: CanvasFlowApp | null = null
  options: CanvasFlowOptions = {}
  private _extensions: Extension[] = []
  private cleanups: (() => void)[] = []

  /**
   * Extensions run with the app (mount the default UI, add a plugin) and their cleanups run when the element leaves the page.
   * Set them before the element connects, or after: an extension set on a connected element runs at once.
   */
  get extensions(): Extension[] {
    return this._extensions
  }
  set extensions(list: Extension[]) {
    this._extensions = list
    if (!this.app) return
    // A new list replaces the old one: framework wrappers re-assign the property on every render, so the first run must be undone.
    for (const c of this.cleanups.splice(0)) c()
    this.runExtensions(list)
  }

  private runExtensions(list: Extension[]) {
    if (!this.app) return
    for (const ext of list) {
      const c = ext(this.app)
      if (typeof c === 'function') this.cleanups.push(c)
    }
  }

  get editor() {
    return this.app?.editor ?? null
  }

  connectedCallback() {
    if (this.app) return
    if (!this.style.display) this.style.display = 'block'
    if (!this.style.position) this.style.position = 'relative'
    const key = this.getAttribute('persistence-key') ?? undefined
    this.app = createCanvasFlow(this, { persistenceKey: key, readonly: this.hasAttribute('readonly'), ...this.options })
    this.syncAttributes(null)
    this.runExtensions(this._extensions)
    this.dispatchEvent(new CustomEvent('canvasflow-ready', { detail: { app: this.app, editor: this.app.editor }, bubbles: true }))
  }

  disconnectedCallback() {
    // Moving the element (appendChild to another parent) disconnects and reconnects it in one task: keep the document then.
    queueMicrotask(() => {
      if (this.isConnected) return
      for (const c of this.cleanups.splice(0)) c()
      this.app?.destroy()
      this.app = null
    })
  }

  attributeChangedCallback(name: string) {
    this.syncAttributes(name)
  }

  /** `changed` is the attribute that just changed; on connect (`null`) only attributes that are present override `options`. */
  private syncAttributes(changed: string | null) {
    const e = this.app?.editor
    if (!e) return
    const theme = this.getAttribute('theme')
    if (theme === 'light' || theme === 'dark') e.setTheme(theme)
    if (changed === 'readonly' || this.hasAttribute('readonly')) e.setReadonly(this.hasAttribute('readonly'))
    const grid = this.getAttribute('grid')
    if (grid === 'dots' || grid === 'lines' || grid === 'none') e.updateState({ grid })
  }
}

export function defineCanvasFlowElement(tag = 'canvas-flow') {
  if (typeof customElements === 'undefined' || customElements.get(tag)) return
  customElements.define(tag, class extends CanvasFlowElement {})
}
