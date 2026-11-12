import { StateNode } from '../editor/StateNode'
import type { KeyboardEventInfo, PointerEventInfo } from '../editor/types'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'

// ---------------------------------------------------------------------------------------------
// Hand: drag to pan with a gentle glide on release.

class HandIdle extends StateNode {
  static override id = 'idle'
  override onEnter() {
    this.editor.setCursor('grab')
  }
  override onPointerDown(info: PointerEventInfo) {
    if (info.button !== 0) return
    this.parent!.transition('dragging')
  }
  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.editor.setTool('select')
      this.editor.markHandled()
    }
  }
}

class HandDragging extends StateNode {
  static override id = 'dragging'
  private samples: { p: VecLike; t: number }[] = []
  private glide: unknown = null

  override onEnter() {
    // A new press stops any glide still running.
    if (this.glide) this.editor.scheduler.caf(this.glide)
    this.glide = null
    this.editor.setCursor('grabbing')
    this.samples = [{ p: this.editor.inputs.currentScreen, t: this.editor.scheduler.now() }]
  }

  override onPointerMove() {
    const e = this.editor
    const d = Vec.sub(e.inputs.currentScreen, e.inputs.previousScreen)
    e.pan(d.x, d.y)
    this.samples.push({ p: e.inputs.currentScreen, t: e.scheduler.now() })
    if (this.samples.length > 6) this.samples.shift()
  }

  override onPointerUp() {
    const e = this.editor
    const first = this.samples[0]
    const last = this.samples[this.samples.length - 1]
    this.parent!.transition('idle')
    if (!first || !last || e.state.reduceMotion) return
    const dt = last.t - first.t
    if (dt <= 0 || e.scheduler.now() - last.t > 60) return
    let v = Vec.div(Vec.sub(last.p, first.p), dt)
    if (Vec.len(v) < 0.4) return
    let prev = e.scheduler.now()
    const step = () => {
      if (e.state.toolId !== 'hand') return
      const now = e.scheduler.now()
      // A frame that arrives late (a background tab pauses them) is one short step, not the whole pause at full speed.
      const elapsed = Math.min(now - prev, 64)
      prev = now
      e.pan(v.x * elapsed, v.y * elapsed)
      v = Vec.mul(v, Math.pow(0.92, elapsed / 16))
      if (Vec.len(v) > 0.02 && !e.inputs.isPointing) this.glide = e.scheduler.raf(step)
    }
    this.glide = e.scheduler.raf(step)
  }

  // Escape ends the pan. The editor drops its "pointing" flags after an Escape, so the release that would have left this
  // state never arrives: without this the hand keeps panning with every mouse move.
  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.parent!.transition('idle')
      this.editor.markHandled()
    }
  }

  override onCancel() {
    this.parent!.transition('idle')
  }
  override onInterrupt() {
    this.parent!.transition('idle')
  }
}

export class HandTool extends StateNode {
  static override id = 'hand'
  static override initial = 'idle'
  static override children = () => [HandIdle, HandDragging]
}

// ---------------------------------------------------------------------------------------------
// Eraser: scrub over shapes, release to delete (one undo step).

class EraserIdle extends StateNode {
  static override id = 'idle'
  override onEnter() {
    this.editor.setCursor('eraser')
  }
  override onPointerDown(info: PointerEventInfo) {
    if (info.button !== 0) return
    this.parent!.transition('erasing')
  }
  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.editor.setTool('select')
      this.editor.markHandled()
    }
  }
}

class Erasing extends StateNode {
  static override id = 'erasing'
  private ids = new Set<string>()

  override onEnter() {
    const e = this.editor
    this.ids = new Set()
    const hit = e.getShapeAtPoint(e.inputs.currentPage, { hitInside: true })
    if (hit) this.add([hit.id])
  }

  private add(ids: string[]) {
    const e = this.editor
    let changed = false
    // A shape that went away since it was marked (a peer deleted it, an undo) must not be marked again with the next batch.
    for (const id of this.ids) if (!e.getShape(id)) this.ids.delete(id)
    for (const id of ids) {
      const s = e.getShape(id)
      if (!s || s.locked) continue
      // Erasing one member of a group erases the group.
      const targets = s.groupIds.length ? e.getSelectionTargetIds(s) : [id]
      for (const t of targets) {
        if (e.getShape(t)?.locked) continue
        if (!this.ids.has(t)) {
          this.ids.add(t)
          changed = true
        }
      }
    }
    if (changed) e.updateState({ erasingIds: [...this.ids] })
  }

  override onPointerMove() {
    const e = this.editor
    const hits = e.getShapesAlongSegment(e.inputs.previousPage, e.inputs.currentPage)
    this.add(hits.map((h) => h.id))
  }

  override onPointerUp() {
    const e = this.editor
    // A shape a peer locked since it was marked is spared.
    const ids = [...this.ids].filter((id) => !e.getShape(id)?.locked)
    e.updateState({ erasingIds: [] })
    if (ids.length) e.batch(() => e.deleteShapes(ids), { label: 'erase' })
    this.parent!.transition('idle')
  }

  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.onCancel()
      this.editor.markHandled()
    }
  }

  override onCancel() {
    this.editor.updateState({ erasingIds: [] })
    this.parent!.transition('idle')
  }
  override onInterrupt() {
    this.onCancel()
  }
  // Switching tools mid-stroke leaves through here too: the shapes marked for erasing must not stay marked.
  override onExit() {
    if (this.editor.state.erasingIds.length) this.editor.updateState({ erasingIds: [] })
  }
}

export class EraserTool extends StateNode {
  static override id = 'eraser'
  static override initial = 'idle'
  static override children = () => [EraserIdle, Erasing]
}

// ---------------------------------------------------------------------------------------------
// Laser pointer: fading trail (also broadcast as presence by the collab layer).

class LaserIdle extends StateNode {
  static override id = 'idle'
  override onEnter() {
    this.editor.setCursor('laser')
  }
  override onPointerDown(info: PointerEventInfo) {
    if (info.button !== 0) return
    this.parent!.transition('lasering')
  }
  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.editor.setTool('select')
      this.editor.markHandled()
    }
  }
}

class Lasering extends StateNode {
  static override id = 'lasering'
  override onEnter() {
    this.editor.addLaserPoint(this.editor.inputs.currentPage)
  }
  override onPointerMove() {
    const e = this.editor
    const pts = e.inputs.coalesced.length ? e.inputs.coalesced : [e.inputs.currentPage]
    for (const p of pts) e.addLaserPoint(p)
  }
  override onPointerUp() {
    this.parent!.transition('idle')
  }
  // Escape ends the stroke (see HandDragging): the release never arrives once the editor has dropped its pointing flags.
  override onKeyDown(info: KeyboardEventInfo) {
    if (info.key === 'Escape') {
      this.parent!.transition('idle')
      this.editor.markHandled()
    }
  }
  override onCancel() {
    this.parent!.transition('idle')
  }
  override onInterrupt() {
    this.parent!.transition('idle')
  }
}

export class LaserTool extends StateNode {
  static override id = 'laser'
  static override initial = 'idle'
  static override children = () => [LaserIdle, Lasering]
}
