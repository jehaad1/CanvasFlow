// @vitest-environment happy-dom
/**
 * Seeded event fuzzing of the DOM host and the default UI.
 *
 * Every seed mounts a canvas + UI (plain, in a shadow root, read-only, RTL, dark, coarse pointer, with autosave), fires a random
 * sequence of REAL DOM events at random targets and checks the invariants below after every step. A violation prints the seed and
 * the steps that led to it: `FUZZ_SEED=<n> npx vitest run test/ui/fuzz-ui.test.ts` replays one seed.
 *   FUZZ_SEEDS=<count> (default 200), FUZZ_FROM=<first seed> (default 1), FUZZ_STEPS=<steps per seed> (default 28)
 *
 * Invariants: nothing reaches window `error` / `unhandledrejection` / console.error and no native dialog opens; ids are unique per
 * tree; every interactive element has an accessible name and every aria reference resolves; at most one root popover and one
 * dialog; no `aria-expanded` left on after its popover closed; Escape peels exactly one layer and ends idle; the text editor is
 * mounted exactly while the editor is editing; camera and shapes stay finite; and after destroy nothing is left behind (nodes,
 * listeners on document/window/body, observers, timers, storage writes) and a second destroy is a no-op.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow } from '../../src/dom'
import type { CanvasFlowApp } from '../../src/dom'
import { memoryStorage, parseShortcuts } from '../../src/core'
import type { StorageAdapter } from '../../src/core'
import { mountUI } from '../../src/ui'
import type { CanvasFlowUI } from '../../src/ui'

// ---------------------------------------------------------------------------------------------
// Seeded PRNG (mulberry32)

class Rng {
  private s: number
  constructor(seed: number) {
    this.s = seed >>> 0
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let t = this.s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  int(n: number): number {
    return Math.floor(this.next() * n)
  }
  range(a: number, b: number): number {
    return a + this.next() * (b - a)
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)] as T
  }
  weighted<T>(xs: readonly (readonly [number, T])[]): T {
    let total = 0
    for (const [w] of xs) total += w
    let r = this.next() * total
    for (const [w, v] of xs) if ((r -= w) < 0) return v
    return xs[xs.length - 1]![1]
  }
}

// ---------------------------------------------------------------------------------------------
// Environment shims (restored after the suite)

const VIEW_W = 1000
const VIEW_H = 700
let viewW = VIEW_W
const realImmediate = globalThis.setImmediate
const realTimeout = globalThis.setTimeout
const restore: (() => void)[] = []

interface Mq {
  matches: boolean
  listeners: Set<(e: { matches: boolean; media: string }) => void>
}
const mqs = new Map<string, Mq>()
let mqBalance = 0
const mq = (q: string): Mq => {
  let m = mqs.get(q)
  if (!m) mqs.set(q, (m = { matches: false, listeners: new Set() }))
  return m
}

const problems: string[] = []
const note = (msg: string) => {
  if (problems.length < 40) problems.push(msg)
}

beforeAll(() => {
  const patch = <T extends object, K extends keyof T>(obj: T, key: K, value: T[K]) => {
    const had = Object.prototype.hasOwnProperty.call(obj, key)
    const prev = obj[key]
    Object.defineProperty(obj, key, { value, configurable: true, writable: true })
    restore.push(() => (had ? Object.defineProperty(obj, key, { value: prev, configurable: true, writable: true }) : delete obj[key]))
  }
  patch(window, 'matchMedia', ((q: string) => {
    const m = mq(q)
    return {
      media: q,
      get matches() {
        return m.matches
      },
      onchange: null,
      addEventListener: (t: string, fn: never) => {
        if (t === 'change' && !m.listeners.has(fn)) (m.listeners.add(fn), mqBalance++)
      },
      removeEventListener: (t: string, fn: never) => {
        if (t === 'change' && m.listeners.delete(fn)) mqBalance--
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }
  }) as unknown as typeof window.matchMedia)
  // Real layout does not exist in happy-dom: give the canvas a size so popovers, hit-testing and the compact layouts are exercised.
  const rect = (el: Element) => {
    const isRoot = el.classList?.contains('cf-root')
    const w = isRoot ? viewW : 120
    const hh = isRoot ? VIEW_H : 36
    return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: hh, width: w, height: hh, toJSON: () => ({}) } as DOMRect
  }
  patch(Element.prototype, 'getBoundingClientRect', function (this: Element) {
    return rect(this)
  })
  for (const [name, fn] of [
    ['clientWidth', (el: Element) => (el.classList?.contains('cf-root') ? viewW : 120)],
    ['clientHeight', (el: Element) => (el.classList?.contains('cf-root') ? VIEW_H : 36)],
    ['offsetWidth', () => 180],
    ['offsetHeight', () => 140],
  ] as const) {
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name) ?? Object.getOwnPropertyDescriptor(Element.prototype, name)
    const target = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name) ? HTMLElement.prototype : Element.prototype
    Object.defineProperty(target, name, { configurable: true, get(this: Element) { return fn(this) } })
    restore.push(() => (orig ? Object.defineProperty(target, name, orig) : delete (target as unknown as Record<string, unknown>)[name]))
  }
  patch(URL, 'createObjectURL', (() => 'blob:fuzz') as typeof URL.createObjectURL)
  patch(URL, 'revokeObjectURL', (() => {}) as typeof URL.revokeObjectURL)
  for (const fn of ['alert', 'confirm', 'prompt'] as const) {
    patch(window, fn, ((...a: unknown[]) => {
      note(`native window.${fn}(${String(a[0])}) was called`)
      return fn === 'confirm' ? false : null
    }) as never)
  }
  patch(window, 'open', (() => {
    note('window.open was called')
    return null
  }) as never)
})
afterAll(() => {
  restore.splice(0).reverse().forEach((r) => r())
})

// ---------------------------------------------------------------------------------------------
// Fake payloads

const PNG_1PX = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const JUNK_TEXT = ['', ' ', 'hello', 'مرحبا بالعالم', 'a'.repeat(2000), '<script>window.__pwned=1</script>', '"><img src=x onerror=alert(1)>', 'https://www.youtube.com/watch?v=abc', 'https://example.com/x', '{"a":', '\u0000‮\ud800', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>1</script></svg>', 'javascript:alert(1)']

function fakeTransfer(rng: Rng): DataTransfer {
  const data = new Map<string, string>()
  const files: File[] = []
  const kinds = 1 + rng.int(3)
  for (let i = 0; i < kinds; i++) {
    switch (rng.int(9)) {
      case 0:
        files.push(new File([PNG_1PX], 'pic.png', { type: 'image/png' }))
        break
      case 1:
        files.push(new File(['not an image'], 'broken.png', { type: 'image/png' }))
        break
      case 2:
        files.push(new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], 'x.svg', { type: 'image/svg+xml' }))
        break
      case 3:
        files.push(new File(['PK'], 'notes.zip', { type: 'application/zip' }))
        break
      case 4:
        files.push(new File([rng.pick(['{}', '{"version":1,"shapes":"x"}', 'junk'])], 'board.canvasflow', { type: '' }))
        break
      case 5:
        data.set('text/plain', rng.pick(JUNK_TEXT))
        break
      case 6:
        data.set('text/html', rng.pick(['<b>x</b><script>alert(1)</script>', '<img src=x onerror=alert(1)>', '']))
        break
      case 7:
        data.set('application/x-canvasflow-item', rng.pick(['{"kind":"spec","id":"nope"}', '{"kind":"library","id":"__proto__"}', 'junk', '']))
        break
      default:
        data.set('application/x-canvasflow', rng.pick(['{"shapes":[{"type":"geo"}]}', 'junk', '{"version":99}']))
    }
  }
  const types = [...data.keys(), ...(files.length ? ['Files'] : [])]
  const dt = {
    types,
    files,
    items: [...files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f, getAsString: () => {} })), ...[...data].map(([t, v]) => ({ kind: 'string', type: t, getAsFile: () => null, getAsString: (cb: (s: string) => void) => cb(v) }))],
    dropEffect: 'none',
    effectAllowed: 'all',
    getData: (t: string) => data.get(t) ?? '',
    setData: (t: string, v: string) => void data.set(t, v),
    clearData: () => data.clear(),
    setDragImage: () => {},
  }
  return dt as unknown as DataTransfer
}

function withProp<T extends Event>(ev: T, key: string, value: unknown): T {
  Object.defineProperty(ev, key, { value, configurable: true })
  return ev
}

// ---------------------------------------------------------------------------------------------
// One fuzz run

interface Env {
  rng: Rng
  seed: number
  app: CanvasFlowApp
  ui: CanvasFlowUI
  editor: CanvasFlowApp['editor']
  host: HTMLElement
  scope: Document | ShadowRoot
  root: HTMLElement
  uiRoot: HTMLElement
  storage: (StorageAdapter & { data: Map<string, string> }) | null
  storageKey: string
  log: string[]
  downs: Map<string, { id: number; type: string; target: Element }>
  last: Map<string, { x: number; y: number }>
  readonly: boolean
  /** A slider / color pick whose undo step is held open until `change`, a press elsewhere, or Escape. */
  openSteps: Set<Element>
  /** A drop or paste was sent: its files are read asynchronously. */
  pendingIo: boolean
  /** Fields with an IME composition that never ended (a real browser always ends it, with the key that cancels it). */
  composing: Set<Element>
}

const q = <T extends Element = HTMLElement>(env: Env, sel: string): T[] => Array.from(env.host.querySelectorAll<T>(sel))
const activeEl = (env: Env): Element => env.scope.activeElement ?? document.activeElement ?? document.body

const KEY_CODES: Record<string, string> = { Escape: 'Escape', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ' ': 'Space', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' }
const codeOf = (key: string) => KEY_CODES[key] ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : '')

function keyEvent(type: 'keydown' | 'keyup', key: string, init: KeyboardEventInit & { keyCode?: number } = {}): KeyboardEvent {
  const { keyCode, ...rest } = init
  const ev = new KeyboardEvent(type, { key, code: codeOf(key), bubbles: true, cancelable: true, composed: true, ...rest })
  if (keyCode !== undefined) Object.defineProperty(ev, 'keyCode', { value: keyCode, configurable: true })
  return ev
}

const KEY_POOL = ['Escape', 'Escape', 'Tab', 'Enter', 'Backspace', 'Delete', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'a', 'b', 'c', 'd', 'e', 'g', 'h', 'l', 'n', 'o', 'p', 'r', 's', 't', 'v', 'x', 'z', '0', '1', '2', '3', '+', '-', '=', '[', ']', '/', '?', '.', ',', 'Shift', 'Control', 'Meta', 'Alt', 'F1', 'Dead', 'Unidentified']

function modsOf(rng: Rng, p = 0.25): KeyboardEventInit {
  return { shiftKey: rng.chance(p), altKey: rng.chance(p / 2), ctrlKey: rng.chance(p), metaKey: rng.chance(p) }
}

let shortcutPool: { key: string; mods: KeyboardEventInit }[] | null = null
function shortcutKeys(env: Env) {
  if (shortcutPool) return shortcutPool
  shortcutPool = []
  const apple = env.editor.isApple
  const names: Record<string, string> = { escape: 'Escape', delete: 'Delete', backspace: 'Backspace', enter: 'Enter', tab: 'Tab', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight' }
  for (const a of env.editor.actions.all()) {
    if (!a.kbd) continue
    for (const s of parseShortcuts(a.kbd)) {
      const base = names[s.key] ?? s.key
      shortcutPool.push({
        key: s.shift && base.length === 1 ? base.toUpperCase() : base,
        mods: { shiftKey: s.shift, altKey: s.alt, ctrlKey: s.ctrl || (s.mod && !apple), metaKey: s.meta || (s.mod && apple) },
      })
    }
  }
  return shortcutPool
}

function tabbables(env: Env): HTMLElement[] {
  hiddenEpoch++
  const list = Array.from(env.host.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]')).filter((el) => {
    const ti = el.getAttribute('tabindex')
    return !(el as HTMLButtonElement).disabled && (ti === null || Number(ti) >= 0) && !isHiddenFromUser(el) && (el as HTMLInputElement).type !== 'hidden'
  })
  // A modal dialog traps nothing by itself in the DOM; the browser would still walk the whole page, so keep to the host.
  return list
}

/** What the browser does after a key nobody cancelled: Tab moves focus, Enter / Space press a button, characters type into a field. */
function defaultAction(env: Env, down: KeyboardEvent, key: string, mods: KeyboardEventInit, active: HTMLElement) {
  if (down.defaultPrevented || down.isComposing || (down as { keyCode?: number }).keyCode === 229) return
  const isField = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !/^(range|checkbox|radio|color|button|submit|file)$/.test(active.type))
  if (key === 'Tab' && !mods.ctrlKey && !mods.altKey && !mods.metaKey) {
    const list = tabbables(env)
    if (!list.length) return
    const i = list.indexOf(active)
    const next = mods.shiftKey ? (i <= 0 ? list[list.length - 1] : list[i - 1]) : list[(i + 1) % list.length]
    next?.focus({ preventScroll: true })
  } else if (key === 'Enter' && (active instanceof HTMLButtonElement || active.getAttribute('role') === 'button') && !mods.ctrlKey) active.click()
  else if (key === ' ' && active instanceof HTMLButtonElement) active.click()
  else if (isField && key.length === 1 && !mods.ctrlKey && !mods.metaKey && !mods.altKey) {
    const f = active as HTMLInputElement
    f.value += key
    f.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: key }))
  } else if (isField && key === 'Backspace' && (active as HTMLInputElement).value) {
    const f = active as HTMLInputElement
    f.value = f.value.slice(0, -1)
    f.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }))
  }
}

function dispatchKey(env: Env, target: Element, key: string, mods: KeyboardEventInit, extra: KeyboardEventInit & { keyCode?: number } = {}) {
  const down = keyEvent('keydown', key, { ...mods, ...extra })
  target.dispatchEvent(down)
  const active = activeEl(env) as HTMLElement
  if (target === active || target === document.body) defaultAction(env, down, key, mods, active)
  if (env.rng.chance(0.8)) (activeEl(env).isConnected ? activeEl(env) : target).dispatchEvent(keyEvent('keyup', key, { ...mods, ...extra }))
}

function pointerEvent(type: string, x: number, y: number, o: { id: number; kind: string; button?: number; mods?: KeyboardEventInit; pressure?: number }): PointerEvent {
  const buttons = type === 'pointerdown' ? 1 << (o.button ?? 0) : 0
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    pointerId: o.id,
    pointerType: o.kind,
    isPrimary: true,
    button: o.button ?? 0,
    buttons,
    pressure: o.pressure ?? 0.5,
    ...o.mods,
  })
}

/** A point on screen that is likely to matter: the middle or a corner of a shape, a corner of the selection (its handles), or anywhere. */
function hotPoint(env: Env): { x: number; y: number } {
  const r = env.rng
  const ed = env.editor
  const pick = r.next()
  const boxes: { x: number; y: number; w: number; h: number }[] = []
  const sel = ed.getSelectionPageBounds()
  if (sel && pick < 0.3) boxes.push(sel)
  else for (const s of ed.getCurrentPageShapes().slice(0, 40)) {
    const b = ed.getShapePageBounds(s)
    if (b) boxes.push(b)
  }
  if (!boxes.length || pick > 0.85) return rpos(r)
  const b = r.pick(boxes)
  const fx = r.pick([0, 0.5, 0.5, 1, r.next()])
  const fy = r.pick([0, 0.5, 0.5, 1, r.next()])
  const sp = ed.pageToScreen({ x: b.x + b.w * fx + r.range(-6, 6), y: b.y + b.h * fy + r.range(-6, 6) })
  return Number.isFinite(sp.x) && Number.isFinite(sp.y) ? { x: sp.x, y: sp.y } : rpos(r)
}

const rpos = (rng: Rng) => ({ x: rng.chance(0.03) ? rng.pick([-5000, 1e6, 3000]) : rng.range(-30, VIEW_W + 30), y: rng.chance(0.03) ? rng.pick([-5000, 1e6, 3000]) : rng.range(-30, VIEW_H + 30) })

function canvasTargets(env: Env): Element[] {
  if (canvasBlocked(env)) return [env.uiRoot.querySelector('.cfu-backdrop')!]
  return [env.root, ...Array.from(env.root.querySelectorAll('svg, .cf-grid, [data-shape-id]')).slice(0, 30)]
}

function uiTargets(env: Env, sel: string): HTMLElement[] {
  hiddenEpoch++
  // A modal dialog covers everything else: pointers only reach it (and sometimes the backdrop's own area).
  const dlg = env.uiRoot.querySelector('.cfu-backdrop')
  const list = q(env, sel).filter((el) => !isHiddenFromUser(el))
  if (dlg && env.rng.chance(0.92)) return list.filter((el) => dlg.contains(el))
  return list
}

const INTERACTIVE = 'button, input, select, textarea, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=option], [tabindex]'

function randomUiTarget(env: Env): Element {
  const r = env.rng
  const pools = [INTERACTIVE, '.cfu-layer, .cfu-page-row, .cfu-palette-row, [role=option], [role=listitem]', '.cfu-popover, .cfu-dialog, .cfu-backdrop, .cfu-menu, .cfu-toast', '*']
  const list = uiTargets(env, r.weighted([[6, pools[0]!], [3, pools[1]!], [2, pools[2]!], [1, pools[3]!]]))
  return list.length ? r.pick(list) : env.root
}

/** Where the next event of a gesture goes: what a press removed (a dismissed backdrop) leaves the canvas underneath. */
/** A modal dialog covers the canvas: a pointer cannot reach it (now and then one slips through, like a tap on the backdrop). */
const canvasBlocked = (env: Env) => !!env.uiRoot.querySelector('.cfu-backdrop') && env.rng.chance(0.92)

const live = (env: Env, t: Element): Element => (t.isConnected ? t : env.root)

function focusIfFocusable(el: Element) {
  hiddenEpoch++
  const h = el as HTMLElement
  if (!isHiddenFromUser(el) && typeof h.focus === 'function' && h.matches?.('button, input, select, textarea, [tabindex]')) h.focus({ preventScroll: true })
}

// ---------------------------------------------------------------------------------------------
// Steps

type Step = (env: Env) => void | Promise<void>

const steps: [number, string, Step][] = [
  [
    8,
    'tap',
    (env) => {
      const r = env.rng
      const t = r.chance(0.3) ? r.pick(canvasTargets(env)) : randomUiTarget(env)
      const p = hotPoint(env)
      const kind = r.pick(['mouse', 'mouse', 'touch', 'pen'])
      const id = kind === 'mouse' ? 1 : r.int(3) + 2
      env.log.push(`tap ${kind}#${id} on ${desc(t)}`)
      t.dispatchEvent(pointerEvent('pointerdown', p.x, p.y, { id, kind }))
      focusIfFocusable(t)
      const up = live(env, t)
      up.dispatchEvent(pointerEvent('pointerup', p.x, p.y, { id, kind }))
      if (t.isConnected && up === t) t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, detail: 1 }))
    },
  ],
  [
    4,
    'click-only',
    (env) => {
      const t = randomUiTarget(env)
      env.log.push(`click ${desc(t)}`)
      t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
    },
  ],
  [
    10,
    'canvas-gesture',
    (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const t = r.pick(canvasTargets(env))
      const kind = r.weighted([[6, 'mouse'], [3, 'touch'], [2, 'pen']] as const)
      const id = kind === 'mouse' ? 1 : r.int(3) + 2
      const button = r.weighted([[10, 0], [1, 1], [2, 2], [1, 3], [1, 4]] as const)
      const mods = modsOf(r, 0.2)
      let p = hotPoint(env)
      env.log.push(`gesture ${kind}#${id} b${button} on ${desc(t)} from ${Math.round(p.x)},${Math.round(p.y)}`)
      t.dispatchEvent(pointerEvent('pointerdown', p.x, p.y, { id, kind, button, mods, pressure: r.next() }))
      const key = `${kind}#${id}`
      env.downs.set(key, { id, type: kind, target: t })
      const n = r.int(14)
      for (let i = 0; i < n; i++) {
        p = r.chance(0.7) ? { x: p.x + r.range(-60, 60), y: p.y + r.range(-60, 60) } : hotPoint(env)
        env.root.dispatchEvent(pointerEvent('pointermove', p.x, p.y, { id, kind, button, mods: r.chance(0.2) ? modsOf(r, 0.4) : mods, pressure: r.next() }))
        if (r.chance(0.1)) env.root.dispatchEvent(keyEvent('keydown', r.pick(['Shift', 'Alt', 'Escape', ' ', 'Enter']), modsOf(r)))
      }
      const end = r.weighted([[10, 'up'], [2, 'cancel'], [5, 'dangling'], [1, 'lostcapture']] as const)
      if (end === 'up') env.root.dispatchEvent(pointerEvent('pointerup', p.x, p.y, { id, kind, button, mods }))
      else if (end === 'cancel') env.root.dispatchEvent(pointerEvent('pointercancel', p.x, p.y, { id, kind, button }))
      else if (end === 'lostcapture') env.root.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: id, pointerType: kind, bubbles: true }))
      if (end !== 'dangling') env.downs.delete(key)
      else {
        env.log.push('  (left dangling)')
        env.last.set(key, p)
      }
    },
  ],
  [
    6,
    'continue-gesture',
    (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const open = [...env.downs.entries()]
      if (!open.length) return
      const [key, d] = r.pick(open)
      let p = env.last.get(key) ?? hotPoint(env)
      env.log.push(`continue ${key}`)
      for (let i = 0; i < 1 + r.int(8); i++) {
        p = r.chance(0.8) ? { x: p.x + r.range(-50, 50), y: p.y + r.range(-50, 50) } : hotPoint(env)
        env.root.dispatchEvent(pointerEvent('pointermove', p.x, p.y, { id: d.id, kind: d.type, mods: modsOf(r, 0.15) }))
      }
      env.last.set(key, p)
      const end = r.weighted([[3, 'stay'], [5, 'up'], [1, 'cancel']] as const)
      if (end === 'stay') return
      env.root.dispatchEvent(pointerEvent(end === 'up' ? 'pointerup' : 'pointercancel', p.x, p.y, { id: d.id, kind: d.type }))
      env.downs.delete(key)
      env.last.delete(key)
    },
  ],
  [
    3,
    'multi-touch',
    (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const ids = [11, 12, 13].slice(0, 2 + r.int(2))
      let pts = ids.map(() => rpos(r))
      env.log.push(`multi-touch ${ids.length} fingers`)
      for (const [i, id] of ids.entries()) env.root.dispatchEvent(pointerEvent('pointerdown', pts[i]!.x, pts[i]!.y, { id, kind: 'touch' }))
      for (let k = 0; k < 1 + r.int(6); k++) {
        pts = pts.map((p) => ({ x: p.x + r.range(-80, 80), y: p.y + r.range(-80, 80) }))
        for (const [i, id] of ids.entries()) env.root.dispatchEvent(pointerEvent('pointermove', pts[i]!.x, pts[i]!.y, { id, kind: 'touch' }))
      }
      const order = r.chance(0.5) ? ids : [...ids].reverse()
      for (const id of order) {
        const p = pts[ids.indexOf(id)]!
        env.root.dispatchEvent(pointerEvent(r.chance(0.2) ? 'pointercancel' : 'pointerup', p.x, p.y, { id, kind: 'touch' }))
      }
      if (r.chance(0.3)) {
        env.root.dispatchEvent(withProp(new Event('gesturestart', { bubbles: true, cancelable: true }), 'scale', 1))
        env.root.dispatchEvent(withProp(withProp(new Event('gesturechange', { bubbles: true, cancelable: true }), 'scale', r.range(0.01, 40)), 'clientX', 100))
        env.root.dispatchEvent(new Event('gestureend', { bubbles: true, cancelable: true }))
      }
    },
  ],
  [
    4,
    'wheel',
    (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const t = r.chance(0.7) ? r.pick(canvasTargets(env)) : randomUiTarget(env)
      const p = rpos(r)
      const big = r.chance(0.1)
      env.log.push(`wheel on ${desc(t)}`)
      t.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: p.x,
          clientY: p.y,
          deltaX: big ? r.pick([1e9, -1e9, 1e300]) : r.range(-300, 300),
          deltaY: big ? r.pick([1e9, -1e9, 1e300]) : r.range(-300, 300),
          deltaMode: r.int(3),
          ctrlKey: r.chance(0.4),
          metaKey: r.chance(0.2),
          shiftKey: r.chance(0.2),
        }),
      )
    },
  ],
  [
    12,
    'shortcut',
    (env) => {
      const r = env.rng
      const pool = shortcutKeys(env)
      const s = r.pick(pool)
      const t = activeEl(env)
      env.log.push(`shortcut ${s.key} ${JSON.stringify(s.mods)} on ${desc(t)}`)
      dispatchKey(env, r.chance(0.85) ? t : env.root, s.key, s.mods)
    },
  ],
  [
    8,
    'key',
    (env) => {
      const r = env.rng
      const key = r.pick(KEY_POOL)
      const t = r.chance(0.8) ? activeEl(env) : r.chance(0.5) ? env.root : randomUiTarget(env)
      const extra: KeyboardEventInit & { keyCode?: number } = {}
      if (r.chance(0.15)) extra.isComposing = true
      if (r.chance(0.1)) extra.keyCode = 229
      if (r.chance(0.1)) extra.repeat = true
      env.log.push(`key ${key} on ${desc(t)} ${JSON.stringify(extra)}`)
      dispatchKey(env, t, key, modsOf(r), extra)
    },
  ],
  [
    4,
    'ime',
    (env) => {
      const r = env.rng
      const fields = q<HTMLInputElement | HTMLTextAreaElement>(env, 'textarea, input[type=text], input[type=search], input:not([type])').filter((el) => !isHiddenFromUser(el))
      const t = fields.length && r.chance(0.8) ? r.pick(fields) : randomUiTarget(env)
      env.log.push(`ime on ${desc(t)}`)
      t.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true, data: '' }))
      for (let i = 0; i < r.int(4); i++) {
        t.dispatchEvent(keyEvent('keydown', 'Process', { keyCode: 229, isComposing: true } as KeyboardEventInit))
        t.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, composed: true, data: 'あ' }))
        if ('value' in t) (t as HTMLInputElement).value += 'あ'
        t.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, data: 'あ', inputType: 'insertCompositionText' }))
      }
      if (r.chance(0.2)) t.dispatchEvent(keyEvent('keydown', r.pick(['Enter', 'Escape']), { keyCode: 229 } as KeyboardEventInit))
      if (r.chance(0.85)) t.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: 'あ' }))
      else env.composing.add(t)
      if (r.chance(0.3)) t.dispatchEvent(keyEvent('keydown', r.pick(['Enter', 'Escape']), { isComposing: false, keyCode: 13 } as KeyboardEventInit))
    },
  ],
  [
    8,
    'input/change',
    (env) => {
      const r = env.rng
      const fields = uiTargets(env, 'input, select, textarea')
      const t = fields.length ? r.pick(fields) : randomUiTarget(env)
      env.log.push(`input ${desc(t)}`)
      if (t instanceof HTMLInputElement) {
        const type = t.type
        if (type === 'checkbox' || type === 'radio') t.checked = !t.checked
        else if (type === 'range' || type === 'number') t.value = r.pick([String(r.int(120)), '0', '-3', '1e999', '', 'abc', String(r.range(0, 1))])
        else if (type === 'color') t.value = r.pick(['#336699', '#ffffff', '#000000', '#12'])
        else if (type !== 'file') t.value = r.pick([...JUNK_TEXT, '#ff00aa', 'red', 'rgb(1,2,3)', 'zoom', 'rect', 'New name', String(r.int(1000))])
      } else if (t instanceof HTMLTextAreaElement) t.value = r.pick(JUNK_TEXT)
      else if (t instanceof HTMLSelectElement) {
        if (t.options.length) t.selectedIndex = r.int(t.options.length)
      }
      focusIfFocusable(t)
      const fire = r.weighted([[3, 'both'], [2, 'input'], [1, 'change']] as const)
      if (fire !== 'change') t.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: 'x', inputType: 'insertText' }))
      if (fire !== 'input') t.dispatchEvent(new Event('change', { bubbles: true, composed: true }))

    },
  ],
  [
    4,
    'focus/blur',
    (env) => {
      const r = env.rng
      const t = randomUiTarget(env) as HTMLElement
      env.log.push(`focus/blur ${desc(t)}`)
      const op = r.int(5)
      if (op === 0) t.blur?.()
      else if (op === 1) {
        t.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
        t.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
      } else if (op === 2) (activeEl(env) as HTMLElement).blur?.()
      else if (op === 3) window.dispatchEvent(new Event('blur'))
      else if (!isHiddenFromUser(t)) t.focus?.({ preventScroll: true })
    },
  ],
  [
    3,
    'contextmenu',
    (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const t = r.chance(0.7) ? r.pick(canvasTargets(env)) : randomUiTarget(env)
      const p = rpos(r)
      env.log.push(`contextmenu on ${desc(t)}`)
      t.dispatchEvent(pointerEvent('pointerdown', p.x, p.y, { id: 1, kind: 'mouse', button: 2 }))
      live(env, t).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, button: 2 }))
      live(env, t).dispatchEvent(pointerEvent('pointerup', p.x, p.y, { id: 1, kind: 'mouse', button: 2 }))
    },
  ],
  [
    6,
    'dblclick',
    (env) => {
      const r = env.rng
      const t = r.chance(0.7) ? r.pick(canvasTargets(env)) : randomUiTarget(env)
      const p = hotPoint(env)
      env.log.push(`dblclick on ${desc(t)}`)
      for (let i = 0; i < 2; i++) {
        live(env, t).dispatchEvent(pointerEvent('pointerdown', p.x, p.y, { id: 1, kind: 'mouse' }))
        live(env, t).dispatchEvent(pointerEvent('pointerup', p.x, p.y, { id: 1, kind: 'mouse' }))
      }
      live(env, t).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, detail: 2 }))
    },
  ],
  [
    5,
    'edit-text',
    async (env) => {
      if (canvasBlocked(env)) return
      const r = env.rng
      const shapes = env.editor.getCurrentPageShapes().filter((x) => env.editor.canEditShape(x))
      if (!shapes.length) return
      const shape = r.pick(shapes)
      const b = env.editor.getShapePageBounds(shape)
      if (!b) return
      const p = env.editor.pageToScreen({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
      env.log.push(`edit-text on ${shape.type}`)
      if (r.chance(0.7)) {
        for (let i = 0; i < 2; i++) {
          env.root.dispatchEvent(pointerEvent('pointerdown', p.x, p.y, { id: 1, kind: 'mouse' }))
          env.root.dispatchEvent(pointerEvent('pointerup', p.x, p.y, { id: 1, kind: 'mouse' }))
        }
        env.root.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, detail: 2 }))
      } else {
        // Enter starts an edit only for a user whose focus is on the canvas, not inside a menu or dialog.
        if (layerCount(env) > 0) return
        env.editor.setSelectedIds([shape.id])
        env.app.focus()
        dispatchKey(env, env.root, 'Enter', {})
      }
      await vi.advanceTimersByTimeAsync(40)
      const area = env.root.querySelector<HTMLTextAreaElement>('.cf-text-editor textarea')
      if (!area || (area.parentElement as HTMLElement).hidden) return
      for (let i = 0; i < 1 + r.int(4); i++) {
        const op = r.int(5)
        if (op === 0) {
          area.value = r.pick(JUNK_TEXT)
          area.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: 'x' }))
        } else if (op === 1) dispatchKey(env, area, r.pick(['Tab', 'Enter', 'Backspace', 'a', 'ArrowLeft']), modsOf(r, 0.2))
        else if (op === 2) {
          area.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }))
          area.value += 'い'
          area.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, isComposing: true, inputType: 'insertCompositionText', data: 'い' }))
          if (r.chance(0.7)) area.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: 'い' }))
          else env.composing.add(area)
        } else if (op === 3) area.dispatchEvent(withProp(new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true }), 'clipboardData', fakeTransfer(r)))
        else area.dispatchEvent(new Event('select', { bubbles: true }))
      }
      const end = r.weighted([[3, 'escape'], [2, 'mod-enter'], [2, 'blur'], [2, 'tap-away'], [2, 'stay'], [1, 'undo']] as const)
      if (end === 'escape') dispatchKey(env, area, 'Escape', {})
      else if (end === 'mod-enter') dispatchKey(env, area, 'Enter', { ctrlKey: true, metaKey: env.editor.isApple })
      else if (end === 'blur') area.blur()
      else if (end === 'tap-away') {
        env.root.dispatchEvent(pointerEvent('pointerdown', 900, 650, { id: 1, kind: 'mouse' }))
        env.root.dispatchEvent(pointerEvent('pointerup', 900, 650, { id: 1, kind: 'mouse' }))
      } else if (end === 'undo') dispatchKey(env, env.root, 'z', { ctrlKey: !env.editor.isApple, metaKey: env.editor.isApple })
    },
  ],
  [
    5,
    'drag',
    (env) => {
      const r = env.rng
      const t = r.chance(0.5) ? r.pick(canvasTargets(env)) : randomUiTarget(env)
      const p = rpos(r)
      const dt = fakeTransfer(r)
      env.log.push(`drag ${[...dt.types].join(',')} onto ${desc(t)}`)
      const mk = (type: string) => withProp(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y }), 'dataTransfer', dt)
      env.pendingIo = true
      if (r.chance(0.5)) randomUiTarget(env).dispatchEvent(mk('dragstart'))
      t.dispatchEvent(mk('dragenter'))
      t.dispatchEvent(mk('dragover'))
      if (r.chance(0.2)) t.dispatchEvent(mk('dragleave'))
      t.dispatchEvent(mk(r.chance(0.85) ? 'drop' : 'dragend'))
    },
  ],
  [
    4,
    'clipboard',
    (env) => {
      const r = env.rng
      const type = r.pick(['paste', 'copy', 'cut'])
      const t = r.chance(0.5) ? activeEl(env) : r.pick([document.body, env.root, randomUiTarget(env)])
      const dt = fakeTransfer(r)
      env.log.push(`${type} on ${desc(t)}`)
      env.pendingIo = true
      t.dispatchEvent(withProp(new ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true }), 'clipboardData', dt))
    },
  ],
  [
    4,
    'window-events',
    (env) => {
      const r = env.rng
      const op = r.int(6)
      env.log.push(`window event ${op}`)
      if (op === 0) {
        viewW = r.pick([360, 600, 820, 1000, 1400])
        window.dispatchEvent(new Event('resize'))
      } else if (op === 1) {
        const state = r.pick(['hidden', 'visible'])
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
        document.dispatchEvent(new Event('visibilitychange'))
      } else if (op === 2) window.dispatchEvent(new Event('pagehide'))
      else if (op === 3) window.dispatchEvent(new Event(r.pick(['blur', 'focus', 'online', 'offline'])))
      else if (op === 4) window.dispatchEvent(new Event('scroll'))
      else document.dispatchEvent(new Event('fullscreenchange'))
    },
  ],
  [
    2,
    'storage-event',
    (env) => {
      const r = env.rng
      const key = r.pick(['canvasflow:panels', `canvasflow:doc:${env.storageKey}`, `canvasflow:session:${env.storageKey}`, 'canvasflow:palette-recents', 'other'])
      const junk = r.pick(['{"layers":true,"minimap":"yes"}', '[]', 'null', '{"layers":false}', 'junk{', '1', JSON.stringify(['zoom-in', 5, null]), '{"version":99}', '{"records":"x"}'])
      env.log.push(`storage event ${key}`)
      let value = junk
      if (key === 'canvasflow:panels' || key === 'canvasflow:palette-recents') localStorage.setItem(key, value)
      else if (env.storage && key.startsWith('canvasflow:')) {
        // Another tab saved: sometimes the board as it is now (valid), sometimes garbage.
        const current = env.storage.data.get(key)
        value = current && r.chance(0.5) ? current : junk
        env.storage.data.set(key, value)
      }
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, oldValue: null, storageArea: localStorage }))
    },
  ],
  [
    3,
    'media-query',
    (env) => {
      const r = env.rng
      const key = r.pick(['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)', '(pointer: coarse)'])
      const m = mq(key)
      m.matches = !m.matches
      env.log.push(`matchMedia ${key} -> ${m.matches}`)
      for (const fn of [...m.listeners]) fn({ matches: m.matches, media: key })
    },
  ],
  [
    1,
    'host-toggle',
    (env) => {
      const r = env.rng
      const op = r.int(4)
      env.log.push(`host toggle ${op}`)
      if (op === 0) env.host.setAttribute('dir', r.pick(['rtl', 'ltr', 'auto', '']))
      else if (op === 1) env.app.setDirection(r.pick(['ltr', 'rtl', 'auto']))
      else if (op === 2) env.editor.setTheme(r.pick(['dark', 'light']))
      else env.editor.setReadonly(!env.editor.isReadonly)
    },
  ],
  [
    7,
    'open-ui',
    (env) => {
      const r = env.rng
      const labels = ['Menu', 'Layers', 'Minimap', 'Styles', 'Keyboard shortcuts', 'Undo', 'Redo', 'Zoom in', 'Zoom out', 'More tools']
      const pick = r.pick(['label', 'page', 'zoom', 'palette', 'class'])
      let t: Element | null = null
      if (pick === 'label') t = env.uiRoot.querySelector(`[aria-label="${r.pick(labels)}"]`)
      else if (pick === 'page') t = env.uiRoot.querySelector('.cfu-page-btn')
      else if (pick === 'zoom') t = env.uiRoot.querySelector('.cfu-zoom-pct')
      else if (pick === 'palette') {
        dispatchKey(env, activeEl(env), 'k', { ctrlKey: !env.editor.isApple, metaKey: env.editor.isApple })
        env.log.push('open palette via mod+k')
        return
      } else t = r.pick(q(env, '.cfu-more, .cfu-menu-btn, .cfu-page-btn, .cfu-zoom-pct, .cfu-style-toggle, .cfu-layer-toggle, .cfu-color-swatch, .cfu-help, [aria-haspopup]').concat([env.root]))
      if (!t) return
      env.log.push(`open-ui ${desc(t)}`)
      t.dispatchEvent(pointerEvent('pointerdown', 5, 5, { id: 1, kind: 'mouse' }))
      focusIfFocusable(t)
      live(env, t).dispatchEvent(pointerEvent('pointerup', 5, 5, { id: 1, kind: 'mouse' }))
      if (t.isConnected) t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1 }))
    },
  ],
  [
    5,
    'hover',
    async (env) => {
      const r = env.rng
      const a = randomUiTarget(env)
      const b = randomUiTarget(env)
      const kind = r.pick(['mouse', 'mouse', 'touch', 'pen'])
      env.log.push(`hover ${desc(a)} -> ${desc(b)}`)
      const over = (t: Element, type: string, related: Element | null) =>
        t.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', composed: true, pointerId: 1, pointerType: kind, clientX: 50, clientY: 50, relatedTarget: related }))
      over(a, 'pointerenter', null)
      over(a, 'pointerover', null)
      a.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true, pointerId: 1, pointerType: kind, clientX: 50, clientY: 50 }))
      await vi.advanceTimersByTimeAsync(r.pick([0, 100, 600, 700]))
      if (a.isConnected) {
        over(a, 'pointerout', b)
        over(a, 'pointerleave', b)
      }
      over(b, 'pointerover', a)
      await vi.advanceTimersByTimeAsync(r.pick([0, 100, 600]))
    },
  ],
  [
    2,
    'time',
    async (env) => {
      const ms = env.rng.pick([100, 600, 1500, 4000, 9000])
      env.log.push(`wait ${ms}ms`)
      await vi.advanceTimersByTimeAsync(ms)
    },
  ],
]

function desc(el: Element | null): string {
  if (!el) return 'null'
  const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''
  const label = el.getAttribute?.('aria-label')
  return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${label ? `[${label}]` : ''}`
}

// ---------------------------------------------------------------------------------------------
// Invariants

const REF_ATTRS = ['aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-activedescendant', 'aria-owns', 'aria-details', 'aria-errormessage']
const NEEDS_NAME_ROLES = new Set(['button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'switch', 'tab', 'slider', 'combobox', 'link', 'dialog', 'menu', 'listbox', 'application', 'region', 'textbox', 'searchbox', 'spinbutton', 'radio'])

const hiddenMemo = new WeakMap<Element, { v: boolean; at: number }>()
let hiddenEpoch = 0
function isHiddenFromUser(el: Element): boolean {
  const memo = hiddenMemo.get(el)
  if (memo && memo.at === hiddenEpoch) return memo.v
  const h = el as HTMLElement
  let v = !!h.hidden || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert') || h.style?.display === 'none' || h.style?.visibility === 'hidden'
  if (!v) {
    const parent = el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)
    v = parent ? isHiddenFromUser(parent) : false
  }
  hiddenMemo.set(el, { v, at: hiddenEpoch })
  return v
}

function textOfRefs(scope: Document | ShadowRoot, ids: string): string {
  return ids
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => scope.getElementById?.(id)?.textContent?.trim() ?? '')
    .join(' ')
    .trim()
}

function hasName(el: Element, scope: Document | ShadowRoot): boolean {
  const lb = el.getAttribute('aria-labelledby')
  if (lb && textOfRefs(scope, lb)) return true
  if (el.getAttribute('aria-label')?.trim()) return true
  if (el.getAttribute('title')?.trim()) return true
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    const id = el.getAttribute('id')
    if (id && scope.querySelector?.(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()) return true
    if (el.closest('label')?.textContent?.trim()) return true
    if ((el as HTMLInputElement).placeholder?.trim()) return true
    const t = (el as HTMLInputElement).type
    if ((t === 'button' || t === 'submit' || t === 'reset') && (el as HTMLInputElement).value) return true
    return false
  }
  if (el.textContent?.trim()) return true
  if (el.querySelector('[aria-label], img[alt]:not([alt=""])')) return true
  return false
}

const CANDIDATES = 'button, select, textarea, input, a[href], [role], [tabindex], [aria-controls], [aria-labelledby], [aria-describedby], [aria-activedescendant], [aria-owns], [aria-details], [aria-errormessage], [aria-expanded]'
/** Everything that can need a name or carry an aria reference (the page around the host is not ours). */
function elementsOf(env: Env): Element[] {
  return Array.from(env.host.querySelectorAll(CANDIDATES))
}

/** The textarea editor follows `editingId` one paint later; a lasting mismatch is the bug, so the caller re-checks after a pause. */
function editorMismatch(env: Env): string | null {
  const wrap = env.root.querySelector<HTMLElement>('.cf-text-editor')
  const area = wrap?.querySelector('textarea')
  const editingId = env.editor.state.editingId
  if (!wrap || !area) return null
  const mounted = !wrap.hidden
  if (editingId && !mounted) return `editingId=${editingId} but the textarea editor is not mounted`
  if (!editingId && mounted) return 'the textarea editor is mounted but editingId is null'
  if (editingId && mounted && !env.editor.getShape(editingId)) return 'editing a shape that does not exist'
  return null
}

function check(env: Env, where: string): string[] {
  hiddenEpoch++
  const out: string[] = []
  const bad = (m: string) => out.push(`${where}: ${m}`)
  const { editor, scope } = env
  const all = elementsOf(env)

  // Duplicate ids per tree (document and every shadow root).
  const trees: (Document | ShadowRoot)[] = [document]
  if (scope !== document) trees.push(scope)
  for (const tree of trees) {
    const seen = new Map<string, number>()
    for (const el of Array.from(tree.querySelectorAll('[id]'))) seen.set(el.id, (seen.get(el.id) ?? 0) + 1)
    for (const [id, n] of seen) if (n > 1) bad(`duplicate id "${id}" x${n}`)
  }

  // Accessible names and aria references.
  for (const el of all) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue
    const role = el.getAttribute('role')
    const tag = el.tagName.toLowerCase()
    const tabbable = el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1'
    const interactive = tag === 'button' || tag === 'select' || tag === 'textarea' || (tag === 'input' && (el as HTMLInputElement).type !== 'hidden') || (tag === 'a' && el.hasAttribute('href')) || (role && NEEDS_NAME_ROLES.has(role)) || tabbable
    if (interactive && !isHiddenFromUser(el) && !hasName(el, el.getRootNode() as Document | ShadowRoot)) bad(`unnamed ${desc(el)}${role ? ` role=${role}` : ''}`)
    for (const attr of REF_ATTRS) {
      const v = el.getAttribute(attr)
      if (v === null) continue
      const tree = el.getRootNode() as Document | ShadowRoot
      if (!tree.getElementById) continue
      const missing = v.split(/\s+/).filter(Boolean).filter((id) => !tree.getElementById(id))
      if (missing.length || !v.trim()) bad(`${attr}="${v}" on ${desc(el)} does not resolve (${missing.join(',') || 'empty'})`)
    }
  }

  // Layers: popovers, dialogs, inline renames.
  const popovers = q(env, '.cfu-popover')
  const dialogs = q(env, '.cfu-backdrop')
  const expanded = all.filter((el) => el.getAttribute('aria-expanded') === 'true' && el.getAttribute('role') !== 'combobox' && !el.classList.contains('cfu-layer'))
  const nested = expanded.filter((el) => el.closest('.cfu-popover')).length
  if (popovers.length - nested > 1) bad(`${popovers.length} popovers but ${nested} anchored inside another: more than one root popover`)
  if (!popovers.length && expanded.length) bad(`aria-expanded left on after every popover closed: ${expanded.map(desc).join(', ')}`)
  if (popovers.length && expanded.length > popovers.length) bad(`${expanded.length} elements claim aria-expanded for ${popovers.length} popovers`)
  const titles = dialogs.map((d) => d.querySelector('h2')?.textContent)
  if (new Set(titles).size !== titles.length) bad(`same dialog open twice: ${titles.join(' | ')}`)
  if (q(env, '.cfu-palette').length > 1) bad('two command palettes')
  if (q(env, '.cfu-tooltip').length > 1) bad('two tooltip elements')

  // History is only open for a gesture, a text edit, or a tool waiting for its next click.
  const e = editor.inputs
  const editingId = editor.state.editingId
  if (editor.history.isOpen && !env.openSteps.size && !e.isPointing && !e.isPanning && !e.isPinching && !editingId && !/placing/.test(editor.state.toolPath)) {
    bad(`history is open with no pointer down, no editing and tool path "${editor.state.toolPath}"`)
  }

  // Untrusted data stays data: nothing a drop, paste or document carried became live markup.
  const live = env.host.querySelectorAll('script, [onerror], [onload], [onclick], [onfocus], [onmouseover], [href^="javascript:" i], [src^="javascript:" i], [xlink\\:href^="javascript:" i]')
  if (live.length) bad(`live markup from untrusted data: ${Array.from(live).slice(0, 3).map(desc).join(', ')}`)
  if ((window as unknown as { __pwned?: unknown }).__pwned) bad('injected script ran')

  // Numbers stay finite.
  const cam = editor.camera
  if (![cam.x, cam.y, cam.z].every(Number.isFinite) || cam.z <= 0) bad(`camera is not finite/positive: ${JSON.stringify(cam)}`)
  for (const s of editor.getCurrentPageShapes()) {
    if (![s.x, s.y, s.rotation].every((n) => Number.isFinite(n))) bad(`shape ${s.id} (${s.type}) has a non-finite transform`)
    for (const k of ['w', 'h'] as const) {
      const v = (s.props as Record<string, unknown>)[k]
      if (typeof v === 'number' && !Number.isFinite(v)) bad(`shape ${s.id} (${s.type}) has non-finite ${k}`)
    }
  }
  for (const id of editor.getSelectedIds()) if (!editor.getShape(id)) bad(`selection holds a missing shape ${id}`)
  return out
}

/** Everything one Escape can peel: popovers, dialogs, inline renames. */
const layerCount = (env: Env) => (hiddenEpoch++, q(env, '.cfu-popover').length + q(env, '.cfu-backdrop').length + q(env, '.cfu-pages input, .cfu-layer-input').filter((i) => !isHiddenFromUser(i)).length)
const layerNames = (env: Env) => [...q(env, '.cfu-popover').map((p) => `popover(${p.getAttribute('aria-label') ?? p.firstElementChild?.getAttribute('aria-label') ?? p.className})`), ...q(env, '.cfu-backdrop').map((d) => `dialog(${d.querySelector('h2')?.textContent})`), ...q(env, '.cfu-pages input, .cfu-layer-input').filter((i) => !isHiddenFromUser(i)).map((i) => `rename(${i.className})`)].join(' + ')
const snapshot = (env: Env) => JSON.stringify([env.editor.getSelectedIds(), env.editor.state.toolPath, env.editor.state.editingId, env.editor.inputs.isPointing, env.editor.history.isOpen])

async function settle(env: Env, ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await new Promise((r) => realImmediate(r))
}

async function escapeCheck(env: Env, label: string): Promise<string[]> {
  const out: string[] = []
  const pressEscape = () => {
    // Keys with nothing focused go to the canvas only while the pointer is over it: a user in that state hovers it first.
    if (activeEl(env) === document.body || activeEl(env) === (env.scope as ShadowRoot).host) env.root.dispatchEvent(new PointerEvent('pointerenter', { pointerId: 1, pointerType: 'mouse' }))
    const t = activeEl(env)
    t.dispatchEvent(keyEvent('keydown', 'Escape'))
    ;(activeEl(env).isConnected ? activeEl(env) : document.body).dispatchEvent(keyEvent('keyup', 'Escape'))
  }
  // A drop or paste still reading its files lands whenever it lands (and selects what it added): let it finish first, so the
  // editor state compared around one Escape is not moved by anything but that Escape.
  // Escape during a composition cancels it and the browser ends it: end the ones the fuzzer abandoned.
  for (const t of env.composing) t.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: '' }))
  env.composing.clear()
  const wasPending = env.pendingIo
  env.pendingIo = false
  for (let i = 0, last = '', same = 0; i < 40 && same < (wasPending ? 3 : 1); i++) {
    await settle(env, 250)
    if (wasPending) await new Promise((r) => realTimeout(r, 3))
    const now = snapshot(env)
    same = now === last ? same + 1 : 0
    last = now
  }
  let presses = 0
  for (; presses < 16; presses++) {
    const before = layerCount(env)
    const was = layerNames(env)
    const state = snapshot(env)
    if (process.env.FUZZ_TRACE) env.log.push(`  [escape press, layers: ${was || 'none'}, active: ${desc(activeEl(env))}, ${state}]`)
    pressEscape()
    await settle(env, 30)
    const after = layerCount(env)
    if (before > 0) {
      if (after !== before - 1) out.push(`${label}: Escape with ${before} layers open left ${after} (should peel exactly one) [${was}] -> [${layerNames(env)}]; focus was on ${desc(activeEl(env))}`)
      else if (snapshot(env) !== state) out.push(`${label}: Escape that closed a layer also changed the editor (${state} -> ${snapshot(env)}) [${was}] -> [${layerNames(env)}]; focus was on ${desc(activeEl(env))}`)
      if (out.length) return out
    }
    const ed = env.editor
    const idle = layerCount(env) === 0 && !ed.state.editingId && !ed.inputs.isPointing && !ed.inputs.isPanning && !ed.inputs.isPinching && ed.state.toolPath === 'select.idle' && !ed.history.isOpen && ed.getSelectedIds().length === 0
    if (idle) return out
  }
  const ed = env.editor
  out.push(`${label}: ${presses} Escapes did not end idle: layers=${layerCount(env)} editing=${ed.state.editingId} pointing=${ed.inputs.isPointing} panning=${ed.inputs.isPanning} pinching=${ed.inputs.isPinching} tool=${ed.state.toolPath} historyOpen=${ed.history.isOpen} selected=${ed.getSelectedIds().length}; focus on ${desc(activeEl(env))}`)
  return out
}

// ---------------------------------------------------------------------------------------------
// Listener / observer / timer accounting

interface Listener {
  target: object
  type: string
  fn: unknown
  capture: boolean
}

function trackListeners() {
  const live: Listener[] = []
  const targets: [string, EventTarget][] = [['document', document], ['window', window], ['body', document.body]]
  const spies: { restore(): void }[] = []
  const captureOf = (o: unknown) => (typeof o === 'boolean' ? o : !!(o as AddEventListenerOptions | undefined)?.capture)
  for (const [, target] of targets) {
    const add = target.addEventListener
    const remove = target.removeEventListener
    const own = (k: string) => Object.prototype.hasOwnProperty.call(target, k)
    const hadAdd = own('addEventListener')
    const hadRemove = own('removeEventListener')
    target.addEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
      if (fn && !(typeof opts === 'object' && opts?.once) && !live.some((l) => l.target === target && l.type === type && l.fn === fn && l.capture === captureOf(opts))) live.push({ target, type, fn, capture: captureOf(opts) })
      return add.call(target, type, fn, opts)
    } as typeof target.addEventListener
    target.removeEventListener = function (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
      const i = live.findIndex((l) => l.target === target && l.type === type && l.fn === fn && l.capture === captureOf(opts))
      if (i >= 0) live.splice(i, 1)
      return remove.call(target, type, fn, opts)
    } as typeof target.removeEventListener
    spies.push({
      restore() {
        if (hadAdd) target.addEventListener = add
        else delete (target as unknown as Record<string, unknown>).addEventListener
        if (hadRemove) target.removeEventListener = remove
        else delete (target as unknown as Record<string, unknown>).removeEventListener
      },
    })
  }
  return {
    live,
    stop: () => spies.forEach((s) => s.restore()),
  }
}

function trackObservers() {
  const live = new Set<object>()
  const restoreFns: (() => void)[] = []
  for (const name of ['ResizeObserver', 'MutationObserver'] as const) {
    const Orig = (globalThis as unknown as Record<string, new (cb: never) => { observe(...a: unknown[]): void; disconnect(): void }>)[name]
    if (!Orig) continue
    class Tracked extends Orig {
      override observe(...a: unknown[]) {
        live.add(this)
        super.observe(...a)
      }
      override disconnect() {
        live.delete(this)
        super.disconnect()
      }
    }
    ;(globalThis as unknown as Record<string, unknown>)[name] = Tracked
    ;(window as unknown as Record<string, unknown>)[name] = Tracked
    restoreFns.push(() => {
      ;(globalThis as unknown as Record<string, unknown>)[name] = Orig
      ;(window as unknown as Record<string, unknown>)[name] = Orig
    })
  }
  return { live, stop: () => restoreFns.forEach((r) => r()) }
}

// ---------------------------------------------------------------------------------------------
// The runner

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 200)
const FROM = Number(process.env.FUZZ_FROM ?? 1)
const STEPS = Number(process.env.FUZZ_STEPS ?? 28)
const ONE = process.env.FUZZ_SEED ? Number(process.env.FUZZ_SEED) : null

const leftoverSelector = '.cf-root, .cf-ui-layer, .cf-text-editor, .cf-live, [class*="cfu-"], [data-cf-ui], input[type=file]'

async function runSeed(seed: number): Promise<string[]> {
  const rng = new Rng(seed * 7919 + 13)
  const out: string[] = []
  problems.length = 0
  mqs.clear()
  mqBalance = 0
  shortcutPool = null
  localStorage.clear()
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })

  const flags = {
    shadow: rng.chance(0.25),
    readonly: rng.chance(0.15),
    rtl: rng.chance(0.25),
    dark: rng.chance(0.25),
    coarse: rng.chance(0.2),
    persist: rng.chance(0.3),
    layers: rng.chance(0.5),
    minimap: rng.chance(0.3),
    reduceMotion: rng.chance(0.1),
  }
  viewW = rng.pick([360, 600, 820, 1000, 1000, 1400])
  mq('(prefers-color-scheme: dark)').matches = flags.dark
  mq('(pointer: coarse)').matches = flags.coarse
  mq('(prefers-reduced-motion: reduce)').matches = flags.reduceMotion

  // Ids and element ids come from Math.random: seeding it makes a seed replay exactly.
  const mathRng = new Rng(seed * 104729 + 7)
  const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => mathRng.next())
  const errors: string[] = []
  const onError = (e: Event) => {
    errors.push(`window error: ${(e as ErrorEvent).message ?? e.type}`)
    e.preventDefault?.()
  }
  const onRejection = (e: Event) => {
    errors.push(`unhandledrejection: ${String((e as PromiseRejectionEvent).reason)}`)
    e.preventDefault?.()
  }
  const onNodeRejection = (reason: unknown) => errors.push(`unhandledRejection: ${String((reason as Error)?.stack ?? reason)}`)
  const onNodeException = (err: unknown) => errors.push(`uncaughtException: ${String((err as Error)?.stack ?? err)}`)
  // The style panel closes a held slider/color step on a press outside it and on Escape: mirror that in the model.
  const onDocDown = (e: Event) => {
    const t = e.composedPath()[0] as HTMLInputElement | undefined
    for (const owner of [...env.openSteps]) if (owner !== t) env.openSteps.delete(owner)
  }
  const onDocKey = (e: Event) => (e as KeyboardEvent).key === 'Escape' && env.openSteps.clear()
  const onDocInput = (e: Event) => {
    const t = e.composedPath()[0]
    if (t instanceof HTMLInputElement && (t.type === 'range' || t.type === 'color')) {
      if (e.type === 'input') env.openSteps.add(t)
      else env.openSteps.delete(t)
    }
  }
  document.addEventListener('input', onDocInput, true)
  document.addEventListener('change', onDocInput, true)
  document.addEventListener('pointerdown', onDocDown, true)
  document.addEventListener('keydown', onDocKey, true)
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  process.on('unhandledRejection', onNodeRejection)
  process.on('uncaughtException', onNodeException)
  const consoleErr = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => /Iframe page loading is disabled/.test(String(a[0])) || void errors.push(`console.error: ${a.map((x) => String((x as Error)?.stack ?? x)).join(' ').slice(0, 400)}`))
  const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  // The clock starts at a fixed time (not set afterwards): fake frames fall on 16 ms boundaries counted from the start, and a
  // clock moved behind its start makes that phase depend on the wall clock, with frames up to 32 ms apart.
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date', 'performance'] })
  const listeners = trackListeners()
  const observers = trackObservers()

  let outer: HTMLElement | null = null
  let host: HTMLElement
  let scope: Document | ShadowRoot = document
  if (flags.shadow) {
    outer = document.createElement('div')
    document.body.appendChild(outer)
    scope = outer.attachShadow({ mode: 'open' })
    host = document.createElement('div')
    scope.appendChild(host)
  } else {
    host = document.createElement('div')
    document.body.appendChild(host)
  }
  host.style.cssText = `width:${viewW}px;height:${VIEW_H}px`
  if (flags.rtl) host.setAttribute('dir', 'rtl')

  let storage: Env['storage'] = null
  const storageKey = `fuzz-${seed}`
  if (flags.persist) {
    const mem = memoryStorage()
    // Cross-tab hook: the `storage` event stands in for another tab's write.
    storage = Object.assign(mem, {
      subscribe(key: string, cb: () => void) {
        const on = (e: Event) => (e as StorageEvent).key?.includes(key) && cb()
        window.addEventListener('storage', on)
        return () => window.removeEventListener('storage', on)
      },
    })
  }
  const app = createCanvasFlow(host, {
    ...(flags.persist ? { persistenceKey: storageKey, storage: storage! } : {}),
    initialState: flags.readonly ? { readonly: true } : {},
    ...(rng.chance(0.2) ? { dir: rng.pick(['ltr', 'rtl', 'auto'] as const) } : {}),
  })
  const ui = mountUI(app, { panels: { layers: flags.layers, minimap: flags.minimap }, layers: rng.chance(0.9), minimap: rng.chance(0.9) })
  const uiRoot = app.root.querySelector<HTMLElement>('.cfu-root')!
  const editor = app.editor
  // Fixture: a few shapes, sometimes a second page, so there is something to select, edit and list.
  for (let i = 0; i < 3 + rng.int(9); i++) {
    editor.createShape({ type: rng.pick(['geo', 'geo', 'geo', 'text', 'text', 'note', 'arrow', 'line', 'frame', 'draw', 'highlight']), x: rng.range(0, VIEW_W - 100), y: rng.range(0, VIEW_H - 100), props: {} } as never, { select: false })
  }
  if (rng.chance(0.4)) {
    const first = editor.currentPageId
    editor.createPage('Second page')
    if (rng.chance(0.5)) editor.setCurrentPage(first)
  }
  editor.setSelectedIds([])

  const env: Env = { rng, seed, app, ui, editor, host, scope, root: app.root, uiRoot, storage, storageKey, log: [`flags ${JSON.stringify(flags)} viewW=${viewW}`], downs: new Map(), last: new Map(), readonly: flags.readonly, openSteps: new Set(), pendingIo: false, composing: new Set() }
  if (process.env.FUZZ_TRACE) {
    const orig = editor.stopEditing.bind(editor)
    editor.stopEditing = (() => {
      env.log.push('  stopEditing from: ' + String(new Error().stack).split('\n').slice(2, 8).map((l) => l.trim().replace(/\(.*\/(src|test)\//, '(')).join(' < '))
      return orig()
    }) as never
  }
  let step = 0
  const report = (msgs: string[]) => {
    for (const m of msgs) out.push(m)
  }
  const harvest = async (where: string) => {
    if (editorMismatch(env)) await settle(env, 120)
    const mismatch = editorMismatch(env)
    if (mismatch) out.push(`${where}: ${mismatch}`)
    for (const e of errors.splice(0)) out.push(`${where}: ${e}`)
    for (const p of problems.splice(0)) out.push(`${where}: ${p}`)
    report(check(env, where))
  }

  try {
    await settle(env, 50)
    await harvest('after mount')
    const doStep = async () => {
      const [, name, fn] = rng.weighted(steps.map((s) => [s[0], s] as const))
      env.log.push(`#${step} [${name}]`)
      await fn(env)
      await settle(env, rng.weighted([[8, 40], [3, 60], [2, 300], [1, 700]] as const))
    }
    for (step = 0; step < STEPS && !out.length; step++) {
      await doStep()
      if (process.env.FUZZ_TRACE) env.log.push(`  -> pointing=${editor.inputs.isPointing} panning=${editor.inputs.isPanning} pinching=${editor.inputs.isPinching} tool=${editor.state.toolPath} pen=${editor.state.isPenMode} editing=${editor.state.editingId} sel=${editor.getSelectedIds().length} type=${editor.state.editingId ? editor.getShape(editor.state.editingId)?.type : '-'} wrapHidden=${env.root.querySelector<HTMLElement>('.cf-text-editor')?.hidden} timers=${vi.getTimerCount()} active=${desc(activeEl(env))} renames=${q(env, ".cfu-layer-input, .cfu-pages input").length}`)
      await harvest(`step ${step}`)
      if (!out.length && rng.chance(0.08)) {
        report(await escapeCheck(env, `escape check after step ${step}`))
        await harvest(`after escape check ${step}`)
      }
    }
    if (!out.length) {
      // Let go of everything the model still holds down, then Escape must end idle.
      for (const d of env.downs.values()) env.root.dispatchEvent(pointerEvent('pointerup', 10, 10, { id: d.id, kind: d.type }))
      await settle(env, 50)
      report(await escapeCheck(env, 'final escape check'))
      await harvest('final')
    }

    // ---- teardown
    if (!out.length) {
      if (rng.chance(0.5)) {
        // Sometimes leave things open at destroy time.
        uiRoot.querySelector<HTMLElement>('[aria-label="Menu"]')?.click()
        await settle(env, 30)
      }
      if (rng.chance(0.5)) {
        ui.destroy()
        app.destroy()
      } else {
        app.destroy()
        ui.destroy()
      }
      const afterDestroyWrites = storage ? JSON.stringify([...storage.data]) : ''
      await vi.advanceTimersByTimeAsync(5000)
      await new Promise((r) => realImmediate(r))
      for (const e of errors.splice(0)) out.push(`after destroy: ${e}`)
      for (const p of problems.splice(0)) out.push(`after destroy: ${p}`)
      if (vi.getTimerCount() !== 0) out.push(`after destroy: ${vi.getTimerCount()} timers still pending after flushing`)
      if (storage && JSON.stringify([...storage.data]) !== afterDestroyWrites) out.push('after destroy: storage was written after destroy()')
      const left = Array.from(document.querySelectorAll(leftoverSelector)).filter((el) => el.closest('style') === null)
      const leftShadow = scope !== document ? Array.from(scope.querySelectorAll(leftoverSelector)) : []
      if (left.length || leftShadow.length) out.push(`after destroy: leftover nodes ${[...left, ...leftShadow].map(desc).join(', ')}`)
      if (listeners.live.length) out.push(`after destroy: listeners not removed: ${listeners.live.map((l) => `${l.type}${l.capture ? '(capture)' : ''}`).join(', ')}`)
      if (observers.live.size) out.push(`after destroy: ${observers.live.size} observers still observing`)
      if (mqBalance !== 0) out.push(`after destroy: ${mqBalance} matchMedia listeners not removed`)
      // Second destroy: no-op.
      const html = document.body.innerHTML
      const timers = vi.getTimerCount()
      const added = listeners.live.length
      const addSpy = vi.spyOn(window, 'addEventListener')
      ui.destroy()
      app.destroy()
      await vi.advanceTimersByTimeAsync(100)
      if (addSpy.mock.calls.length) out.push('second destroy added listeners')
      addSpy.mockRestore()
      if (document.body.innerHTML !== html) out.push('second destroy changed the DOM')
      if (vi.getTimerCount() !== timers) out.push('second destroy scheduled timers')
      if (listeners.live.length !== added) out.push('second destroy changed listeners')
      for (const e of errors.splice(0)) out.push(`second destroy: ${e}`)
    }
  } catch (err) {
    out.push(`threw: ${(err as Error)?.stack ?? err}`)
  } finally {
    try {
      ui.destroy()
      app.destroy()
    } catch {
      // already reported
    }
    listeners.stop()
    observers.stop()
    consoleErr.mockRestore()
    randomSpy.mockRestore()
    consoleWarn.mockRestore()
    document.removeEventListener('input', onDocInput, true)
    document.removeEventListener('change', onDocInput, true)
    document.removeEventListener('pointerdown', onDocDown, true)
    document.removeEventListener('keydown', onDocKey, true)
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
    process.off('unhandledRejection', onNodeRejection)
    process.off('uncaughtException', onNodeException)
    vi.clearAllTimers()
    vi.useRealTimers()
    outer?.remove()
    host.remove()
    document.body.innerHTML = ''
    document.head.querySelectorAll('style').forEach((s) => s.remove())
  }
  if (out.length) out.push(`--- seed ${seed}; last steps:\n  ${env.log.slice(-Number(process.env.FUZZ_TAIL ?? 14)).join('\n  ')}`)
  return out
}

describe('fuzz: DOM host + default UI', () => {
  it(
    'keeps every invariant under random event sequences',
    async () => {
      const seeds = ONE !== null ? [ONE] : Array.from({ length: SEEDS }, (_, i) => FROM + i)
      const failures: string[] = []
      for (const seed of seeds) {
        const out = await runSeed(seed)
        if (out.length) {
          failures.push(out.join('\n'))
          if (failures.length >= 3) break
        }
      }
      expect(failures.join('\n\n')).toBe('')
    },
    600_000,
  )
})
