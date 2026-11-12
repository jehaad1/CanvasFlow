import type { KeyboardEventInfo } from '../editor/types'

export interface ParsedShortcut {
  key: string
  mod: boolean
  shift: boolean
  alt: boolean
  ctrl: boolean
  meta: boolean
}

const ALIASES: Record<string, string> = {
  esc: 'escape',
  del: 'delete',
  return: 'enter',
  space: ' ',
  plus: '+',
  minus: '-',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  comma: ',',
  period: '.',
}

/** "mod+shift+z" → parsed. Several alternatives may be given separated by commas: "v,1". */
export function parseShortcuts(kbd: string): ParsedShortcut[] {
  return kbd
    .split(/,(?!$)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(parseShortcut)
}

export function parseShortcut(s: string): ParsedShortcut {
  const parts = s.toLowerCase().split('+')
  // "mod++" means mod and the plus key.
  let key = parts.pop() ?? ''
  if (key === '' && s.endsWith('+')) {
    key = '+'
    parts.pop()
  }
  key = ALIASES[key] ?? key
  return {
    key,
    mod: parts.includes('mod'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt') || parts.includes('option'),
    ctrl: parts.includes('ctrl') || parts.includes('control'),
    meta: parts.includes('meta') || parts.includes('cmd'),
  }
}

const isLetterOrDigit = (k: string) => /^[a-z0-9]$/.test(k)

const SYMBOL_CODES: Record<string, string> = {
  ']': 'BracketRight',
  '[': 'BracketLeft',
  '/': 'Slash',
  '=': 'Equal',
  '-': 'Minus',
  '.': 'Period',
  ',': 'Comma',
  "'": 'Quote',
  ';': 'Semicolon',
  '\\': 'Backslash',
  '`': 'Backquote',
}

/** Does a key event match? Letters/digits also match by physical code so Alt/Shift layouts work. */
export function matchShortcut(p: ParsedShortcut, e: Pick<KeyboardEventInfo, 'key' | 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>, isApple: boolean): boolean {
  const wantMeta = p.meta || (p.mod && isApple)
  const wantCtrl = p.ctrl || (p.mod && !isApple)
  if (e.metaKey !== wantMeta) return false
  if (e.ctrlKey !== wantCtrl) return false
  if (e.altKey !== p.alt) return false
  const key = (e.key ?? '').toLowerCase()
  if (isLetterOrDigit(p.key)) {
    if (e.shiftKey !== p.shift) return false
    if (key === p.key) return true
    // The typed character wins: on Dvorak the physical R key types "p", which must not trigger "r".
    // Only layouts that type no Latin letter or digit (Arabic, Cyrillic, Option characters) use the physical key.
    if (isLetterOrDigit(key)) return false
    const code = /^[a-z]$/.test(p.key) ? `Key${p.key.toUpperCase()}` : `Digit${p.key}`
    return e.code === code
  }
  // Symbols: shift is part of producing them ("?" = shift+/), so only enforce it when explicit.
  if (p.shift && !e.shiftKey) return false
  if (!p.shift && e.shiftKey && !/^[^a-z0-9]$/.test(p.key) && p.key.length > 1) return false
  if (key === p.key) return true
  if (p.key === '=' && key === '+') return true
  if (p.key === '+' && key === '=') return true
  // Physical key fallback (Alt/Shift layouts) needs an exact Shift match.
  const code = SYMBOL_CODES[p.key]
  if (code && e.code === code && e.shiftKey === p.shift) return true
  return false
}

const APPLE_SYMBOLS: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥', ctrl: '⌃', meta: '⌘' }
const KEY_NAMES: Record<string, string> = {
  escape: 'Esc',
  delete: 'Del',
  backspace: '⌫',
  enter: '↵',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  ' ': 'Space',
  tab: 'Tab',
}

/** Display string for the first alternative: "⌘⇧Z" on Apple, "Ctrl+Shift+Z" elsewhere. */
export function formatShortcut(kbd: string | undefined, isApple: boolean): string {
  if (!kbd) return ''
  const p = parseShortcuts(kbd)[0]
  if (!p) return ''
  const key = KEY_NAMES[p.key] ?? (p.key.length === 1 ? p.key.toUpperCase() : p.key[0]!.toUpperCase() + p.key.slice(1))
  // Apple order is ⌃⌥⇧⌘; elsewhere Ctrl comes first ("Ctrl+Shift+Z").
  const mods: string[] = []
  if (!isApple && p.mod) mods.push('mod')
  if (p.ctrl) mods.push('ctrl')
  if (p.alt) mods.push('alt')
  if (p.shift) mods.push('shift')
  if (p.meta) mods.push(isApple ? 'mod' : 'meta')
  if (isApple && p.mod) mods.push('mod')
  if (isApple) return mods.map((m) => APPLE_SYMBOLS[m]).join('') + key
  return [...mods.map((m) => (m === 'mod' ? 'Ctrl' : m[0]!.toUpperCase() + m.slice(1))), key].join('+')
}

/** Canonical form for conflict detection. */
export function shortcutSignature(p: ParsedShortcut, isApple: boolean): string {
  const meta = p.meta || (p.mod && isApple)
  const ctrl = p.ctrl || (p.mod && !isApple)
  return `${ctrl ? 'c' : ''}${meta ? 'm' : ''}${p.alt ? 'a' : ''}${p.shift ? 's' : ''}:${p.key}`
}
