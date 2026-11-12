import type { Editor } from '../core/index'
import type { CanvasFlowApp } from '../dom/index'
import type { Toaster } from './primitives'

export interface UIPanels {
  layers: boolean
  minimap: boolean
  /** Mobile: style sheet expanded. */
  styles: boolean
}

export interface UIContext {
  app: CanvasFlowApp
  editor: Editor
  /** Root of the UI (inside the canvas UI layer). */
  root: HTMLElement
  toaster: Toaster
  panels: UIPanels
  setPanel(name: keyof UIPanels, open: boolean): void
  openPalette(query?: string): void
  openShortcuts(): void
  /** Shortcut text for an action id ("⌘D" / "Ctrl+D"). */
  kbd(actionId: string): string
  run(actionId: string, source?: 'toolbar' | 'menu' | 'context-menu' | 'palette'): void
  /** Schedule a UI refresh. */
  refresh(): void
}

export interface Component {
  el: HTMLElement
  update(): void
  dispose?(): void
}
