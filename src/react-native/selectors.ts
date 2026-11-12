import type { Editor } from 'canvasflow'

/**
 * What the web bindings and React Native share, with no DOM host in sight. It lives beside the native view because that folder is
 * published as source: a file outside it would be missing from an app's node_modules. The web bindings import it from here.
 */

/** Shallow array/object/Set/Map/Date equality, for selectors that return a fresh collection. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  // These have no own keys to compare, so the generic path below would call any two of them equal.
  if (a instanceof Set || b instanceof Set) return a instanceof Set && b instanceof Set && a.size === b.size && Array.from(a).every((v) => b.has(v))
  if (a instanceof Map || b instanceof Map) return a instanceof Map && b instanceof Map && a.size === b.size && Array.from(a).every(([k, v]) => b.has(k) && Object.is(b.get(k), v))
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** The selectors behind every binding's convenience values (`selectedIds`, `tool`…): one list, so the frameworks agree. */
export const SELECTORS = {
  selectedIds: (e: Editor) => e.getSelectedIds(),
  tool: (e: Editor) => e.state.toolId,
  camera: (e: Editor) => e.camera,
  canUndo: (e: Editor) => e.canUndo,
  canRedo: (e: Editor) => e.canRedo,
  theme: (e: Editor) => e.state.theme,
  direction: (e: Editor) => e.state.direction,
} as const
