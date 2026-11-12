import { createEditor } from '../../src/core/defaults'
import type { Editor, EditorOptions, Scheduler } from '../../src/core/editor/Editor'
import type { PointerType } from '../../src/core/editor/types'

export class ManualScheduler implements Scheduler {
  time = 0
  private frames: ((t: number) => void)[] = []
  private timers: { at: number; cb: () => void; id: number }[] = []
  private nextId = 1
  raf(cb: (t: number) => void) {
    this.frames.push(cb)
    return this.frames.length
  }
  caf() {
    // Frames are flushed explicitly; cancellation is a no-op in tests.
  }
  now() {
    return this.time
  }
  setTimeout(cb: () => void, ms: number) {
    const id = this.nextId++
    this.timers.push({ at: this.time + ms, cb, id })
    return id
  }
  clearTimeout(id: unknown) {
    this.timers = this.timers.filter((t) => t.id !== id)
  }
  advance(ms: number) {
    this.time += ms
    const due = this.timers.filter((t) => t.at <= this.time)
    this.timers = this.timers.filter((t) => t.at > this.time)
    due.forEach((t) => t.cb())
  }
  flushFrames(n = 1) {
    for (let i = 0; i < n; i++) {
      const f = this.frames
      this.frames = []
      this.time += 16
      f.forEach((cb) => cb(this.time))
    }
  }
}

export interface Mods {
  shift?: boolean
  alt?: boolean
  ctrl?: boolean
  meta?: boolean
  pointerType?: PointerType
  button?: number
  pointerId?: number
  pressure?: number
}

export class TestEditor {
  editor: Editor
  scheduler = new ManualScheduler()

  constructor(opts: EditorOptions = {}) {
    this.editor = createEditor({ scheduler: this.scheduler, ...opts })
    this.editor.setViewport(1000, 800)
  }

  private mods(m: Mods) {
    return { shiftKey: !!m.shift, altKey: !!m.alt, ctrlKey: !!m.ctrl, metaKey: !!m.meta }
  }

  pointerDown(x: number, y: number, m: Mods = {}) {
    this.scheduler.advance(1)
    this.editor.dispatch({ type: 'pointer', name: 'pointer_down', point: { x, y, z: m.pressure ?? 0.5 }, pointerId: m.pointerId ?? 1, button: m.button ?? 0, pointerType: m.pointerType ?? 'mouse', ...this.mods(m) })
    return this
  }

  pointerMove(x: number, y: number, m: Mods = {}) {
    this.scheduler.advance(1)
    this.editor.dispatch({ type: 'pointer', name: 'pointer_move', point: { x, y, z: m.pressure ?? 0.5 }, pointerId: m.pointerId ?? 1, button: m.button ?? 0, pointerType: m.pointerType ?? 'mouse', ...this.mods(m) })
    return this
  }

  pointerUp(x: number, y: number, m: Mods = {}) {
    this.scheduler.advance(1)
    this.editor.dispatch({ type: 'pointer', name: 'pointer_up', point: { x, y }, pointerId: m.pointerId ?? 1, button: m.button ?? 0, pointerType: m.pointerType ?? 'mouse', ...this.mods(m) })
    return this
  }

  click(x: number, y: number, m: Mods = {}) {
    this.pointerDown(x, y, m).pointerUp(x, y, m)
    this.scheduler.advance(600)
    return this
  }

  doubleClick(x: number, y: number, m: Mods = {}) {
    this.pointerDown(x, y, m).pointerUp(x, y, m)
    this.pointerDown(x, y, m).pointerUp(x, y, m)
    return this
  }

  drag(from: [number, number], to: [number, number], m: Mods = {}, steps = 5) {
    this.pointerDown(from[0], from[1], m)
    for (let i = 1; i <= steps; i++) {
      this.pointerMove(from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps, m)
    }
    this.pointerUp(to[0], to[1], m)
    this.scheduler.advance(600)
    return this
  }

  key(key: string, m: Mods & { code?: string } = {}) {
    const code = m.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key)
    const handled = this.editor.dispatch({ type: 'keyboard', name: 'key_down', key, code, ...this.mods(m) })
    this.editor.dispatch({ type: 'keyboard', name: 'key_up', key, code, ...this.mods(m) })
    return handled
  }

  keyDown(key: string, m: Mods = {}) {
    this.editor.dispatch({ type: 'keyboard', name: 'key_down', key, code: key, ...this.mods(m) })
    return this
  }

  keyUp(key: string, m: Mods = {}) {
    this.editor.dispatch({ type: 'keyboard', name: 'key_up', key, code: key, ...this.mods(m) })
    return this
  }

  rect(x: number, y: number, w = 100, h = 100, extra: Record<string, unknown> = {}) {
    return this.editor.createShape({ type: 'geo', x, y, props: { w, h, fill: 'solid', ...extra } })
  }
}
