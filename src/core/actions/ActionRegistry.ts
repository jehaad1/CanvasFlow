import type { Editor } from '../editor/Editor'
import type { KeyboardEventInfo } from '../editor/types'
import { formatShortcut, matchShortcut, parseShortcuts, shortcutSignature } from './shortcuts'
import type { ParsedShortcut } from './shortcuts'

export type ActionSource = 'kbd' | 'menu' | 'context-menu' | 'toolbar' | 'palette' | 'api'

export interface ActionDefinition {
  id: string
  label: string
  /** Comma-separated alternatives: "mod+z", "v,1". */
  kbd?: string
  group?: string
  /** Icon name for UI kits. */
  icon?: string
  /** Search keywords for the command palette. */
  keywords?: string[]
  /** Runs in read-only mode. */
  readonlyOk?: boolean
  /** Hidden from the command palette. */
  hidden?: boolean
  /** Let the key through to tools when the action is disabled. */
  enabled?(editor: Editor): boolean
  checked?(editor: Editor): boolean
  run(editor: Editor, source: ActionSource): void
}

interface Registered {
  def: ActionDefinition
  /** The object that was registered; `def` is a copy of it once a shortcut has been rebound. */
  source: ActionDefinition
  shortcuts: ParsedShortcut[]
}

/**
 * One declaration per action feeds keyboard handling, menus, toolbar tooltips, the command palette,
 * the shortcuts sheet, and a conflict check.
 */
export class ActionRegistry {
  private map = new Map<string, Registered>()
  private listeners = new Set<() => void>()

  constructor(private editor: Editor) {}

  register(def: ActionDefinition): () => void {
    this.map.set(def.id, { def, source: def, shortcuts: def.kbd ? parseShortcuts(def.kbd) : [] })
    this.emit()
    return () => {
      if (this.map.get(def.id)?.source === def) {
        this.map.delete(def.id)
        this.emit()
      }
    }
  }

  registerMany(defs: ActionDefinition[]) {
    const offs = defs.map((d) => this.register(d))
    return () => offs.forEach((o) => o())
  }

  /** Change an action's shortcut at runtime (user keybindings). */
  rebind(id: string, kbd: string | undefined) {
    const r = this.map.get(id)
    if (!r) return
    this.map.set(id, { def: { ...r.def, kbd }, source: r.source, shortcuts: kbd ? parseShortcuts(kbd) : [] })
    this.emit()
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit() {
    // A copy, and each listener on its own: one that throws (or adds listeners while it runs) must not starve the rest, or abort the
    // `register` / `rebind` call that has already changed the registry.
    for (const fn of Array.from(this.listeners)) {
      if (!this.listeners.has(fn)) continue
      try {
        fn()
      } catch (err) {
        console.error('[canvasflow] action registry listener threw', err)
      }
    }
  }

  get(id: string): ActionDefinition | undefined {
    return this.map.get(id)?.def
  }

  all(): ActionDefinition[] {
    return [...this.map.values()].map((r) => r.def)
  }

  isEnabled(id: string): boolean {
    const def = this.get(id)
    if (!def) return false
    if (this.editor.isReadonly && !def.readonlyOk) return false
    return def.enabled ? def.enabled(this.editor) : true
  }

  isChecked(id: string): boolean {
    return !!this.get(id)?.checked?.(this.editor)
  }

  run(id: string, source: ActionSource = 'api'): boolean {
    const def = this.get(id)
    if (!def || !this.isEnabled(id)) return false
    def.run(this.editor, source)
    this.editor.emit('action', { id, source })
    return true
  }

  shortcutText(id: string): string {
    return formatShortcut(this.get(id)?.kbd, this.editor.isApple)
  }

  /** Find and run the action bound to a key event. */
  handleKeyboard(e: KeyboardEventInfo): boolean {
    for (const { def, shortcuts } of this.map.values()) {
      if (!shortcuts.length) continue
      if (!shortcuts.some((s) => matchShortcut(s, e, this.editor.isApple))) continue
      if (!this.isEnabled(def.id)) continue
      // Holding a key must not re-fire most actions, but it still belongs to the action (not the tools).
      if (e.name === 'key_repeat' && !def.id.startsWith('nudge') && !def.id.startsWith('zoom') && def.id !== 'undo' && def.id !== 'redo') return true
      def.run(this.editor, 'kbd')
      this.editor.emit('action', { id: def.id, source: 'kbd' })
      return true
    }
    return false
  }

  /** Pairs of actions sharing a shortcut. */
  conflicts(isApple = this.editor.isApple): [string, string, string][] {
    const seen = new Map<string, string>()
    const out: [string, string, string][] = []
    for (const { def, shortcuts } of this.map.values()) {
      for (const s of shortcuts) {
        const sig = shortcutSignature(s, isApple)
        const prev = seen.get(sig)
        if (prev && prev !== def.id) out.push([prev, def.id, sig])
        else seen.set(sig, def.id)
      }
    }
    return out
  }
}
