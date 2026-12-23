// The overlay as released in 3.0.1, kept as the reference its markup is compared with. Do not edit.
import type { Editor, MatLike, SelectionHandle, VecLike } from '../../../src/core/index'
import { Box, Mat, Vec, esc, radiansToDegrees } from '../../../src/core/index'

export interface OverlayContext {
  editor: Editor
  /** Page → screen matrix. */
  camera: MatLike
  toScreen: (p: VecLike) => VecLike
  coarse: boolean
}

/**
 * Extra overlay layers (collaborator cursors, custom guides…). Return SVG markup in screen space. A layer whose content
 * changes without the editor changing (a peer moved, an animation runs) sets `subscribe`: it receives a function that
 * schedules a redraw and returns its own cleanup.
 */
export type OverlayLayer = ((ctx: OverlayContext) => string) & { subscribe?: (invalidate: () => void) => () => void }

const f = (n: number) => Math.round(n * 100) / 100

/** A layer is someone else's code: when it throws it draws nothing, and the selection and handles still draw. */
const runLayer = (fn: OverlayLayer, ctx: OverlayContext): string => {
  try {
    return fn(ctx)
  } catch {
    return ''
  }
}

export class Overlay {
  readonly svg: SVGSVGElement
  private last = ''
  private layers: { order: number; fn: OverlayLayer }[] = []

  constructor(
    private editor: Editor,
    container: HTMLElement,
  ) {
    const doc = container.ownerDocument
    this.svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    this.svg.setAttribute('class', 'cf-overlay')
    this.svg.setAttribute('aria-hidden', 'true')
    container.appendChild(this.svg)
  }

  addLayer(fn: OverlayLayer, order = 0): () => void {
    const entry = { order, fn }
    this.layers.push(entry)
    this.layers.sort((a, b) => a.order - b.order)
    return () => {
      this.layers = this.layers.filter((l) => l !== entry)
    }
  }

  private indicator(shapeId: string, cls: string, cam: MatLike, extra = ''): string {
    const e = this.editor
    const s = e.getShape(shapeId)
    if (!s) return ''
    const d = e.getShapeUtil(s).getIndicatorPath(s)
    if (!d) return ''
    const m = Mat.multiply(cam, e.getShapePageTransform(s))
    return `<path class="${cls}" d="${esc(d)}" transform="${Mat.toCss(m)}" vector-effect="non-scaling-stroke"${extra}/>`
  }

  render() {
    const e = this.editor
    const st = e.state
    const z = e.zoom
    const c = e.camera
    const cam: MatLike = { a: z, b: 0, c: 0, d: z, e: c.x * z, f: c.y * z }
    const toScreen = (p: VecLike) => e.pageToScreen(p)
    const coarse = st.isCoarsePointer
    const path = st.toolPath
    const parts: string[] = []

    // Frame drop target & binding target.
    if (st.dropTargetId) parts.push(this.indicator(st.dropTargetId, 'cf-ind-drop', cam))
    if (st.bindingTargetId) parts.push(this.indicator(st.bindingTargetId, 'cf-ind-bind', cam))

    // Hover outline.
    const idle = path === 'select.idle' || path === 'select.pointing_canvas'
    if (st.hoveredId && idle && !e.isSelected(st.hoveredId) && !st.editingId) parts.push(this.indicator(st.hoveredId, 'cf-ind-hover', cam))

    // Remote/extra layers below the selection.
    const ctx: OverlayContext = { editor: e, camera: cam, toScreen, coarse }
    for (const l of this.layers) if (l.order < 0) parts.push(runLayer(l.fn, ctx))

    // Selection.
    const selected = e.getSelectedShapes()
    if (selected.length && st.toolId === 'select') {
      const many = selected.length > 300
      if (!many) for (const s of selected) parts.push(this.indicator(s.id, 'cf-ind-selected', cam))
      const rb = e.getSelectionRotatedBounds()
      const showHandlesPath =
        path === 'select.idle' || path === 'select.pointing_shape' || path === 'select.pointing_selection' || path === 'select.resizing' || path === 'select.rotating' || path === 'select.dragging_handle'
      const only = selected.length === 1 ? selected[0]! : null
      const onlyUtil = only ? e.getShapeUtil(only) : null
      const hideBox = only && onlyUtil!.hideSelectionBounds(only)
      const locked = selected.every((s) => s.locked)
      if (rb && !hideBox && (selected.length > 1 || !st.editingId)) {
        const corners = Box.corners(rb.box).map((p) => toScreen(Vec.rot(p, rb.rotation)))
        const box = `M${corners.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}Z`
        parts.push(`<path class="cf-sel-box${locked ? ' cf-locked' : ''}" d="${box}"/>`)
        if (showHandlesPath && !locked && !e.isReadonly) {
          const handles = e.getVisibleResizeHandles()
          const size = coarse ? 13 : 9
          const sw = rb.box.w * z
          const sh = rb.box.h * z
          const small = Math.min(sw, sh) < size * 3
          for (const h of ['top_left', 'top_right', 'bottom_right', 'bottom_left'] as SelectionHandle[]) {
            if (!handles.includes(h)) continue
            if (small && h !== 'bottom_right' && Math.min(sw, sh) < size * 1.5) continue
            const p = toScreen(Vec.rot(Box.handlePoint(rb.box, h), rb.rotation))
            parts.push(
              `<rect class="cf-handle" x="${f(p.x - size / 2)}" y="${f(p.y - size / 2)}" width="${size}" height="${size}" rx="${coarse ? 4 : 2.5}" transform="rotate(${f(radiansToDegrees(rb.rotation))} ${f(p.x)} ${f(p.y)})"/>`,
            )
          }
          // Edge handles on touch are visible pills (they're hard to find otherwise).
          if (coarse) {
            for (const h of ['top', 'right', 'bottom', 'left'] as SelectionHandle[]) {
              if (!handles.includes(h)) continue
              const len = h === 'top' || h === 'bottom' ? sw : sh
              if (len < size * 4) continue
              const p = toScreen(Vec.rot(Box.handlePoint(rb.box, h), rb.rotation))
              const horiz = h === 'top' || h === 'bottom'
              const w = horiz ? 22 : 7
              const hh = horiz ? 7 : 22
              parts.push(
                `<rect class="cf-handle" x="${f(p.x - w / 2)}" y="${f(p.y - hh / 2)}" width="${w}" height="${hh}" rx="3.5" transform="rotate(${f(radiansToDegrees(rb.rotation))} ${f(p.x)} ${f(p.y)})"/>`,
              )
            }
          }
          if (e.showRotateHandle()) {
            const top = toScreen(Vec.rot(Box.handlePoint(rb.box, 'top'), rb.rotation))
            const up = Vec.rot({ x: 0, y: -1 }, rb.rotation)
            const rp = Vec.add(top, Vec.mul(up, coarse ? 34 : 26))
            parts.push(`<circle class="cf-handle cf-rotate" cx="${f(rp.x)}" cy="${f(rp.y)}" r="${coarse ? 7 : 5}"/>`)
          }
        }
        // Live size / angle readouts.
        if (path === 'select.resizing' || path === 'select.rotating') {
          const bottom = toScreen(Vec.rot(Box.handlePoint(rb.box, 'bottom'), rb.rotation))
          const label = path === 'select.rotating' ? `${Math.round(((radiansToDegrees(rb.rotation) % 360) + 360) % 360)}°` : `${Math.round(rb.box.w)} × ${Math.round(rb.box.h)}`
          const w = label.length * 7 + 14
          parts.push(
            `<g class="cf-readout" transform="translate(${f(bottom.x)} ${f(bottom.y + 22)})"><rect x="${-w / 2}" y="-11" width="${w}" height="22" rx="11"/><text text-anchor="middle" dominant-baseline="central">${esc(label)}</text></g>`,
          )
        }
      }
      // Shape handles.
      if (showHandlesPath && only && !only.locked && !e.isReadonly && !st.editingId) {
        const hs = e.getSelectedShapeHandles()
        if (hs) {
          for (const h of hs.handles) {
            const p = toScreen(h.page)
            if (h.type === 'virtual') {
              // Hide virtual midpoints on very short segments.
              parts.push(`<circle class="cf-handle cf-virtual" cx="${f(p.x)}" cy="${f(p.y)}" r="${coarse ? 6 : 4}"/>`)
            } else if (h.type === 'bend') {
              parts.push(`<circle class="cf-handle cf-bend" cx="${f(p.x)}" cy="${f(p.y)}" r="${coarse ? 7 : 4.5}"/>`)
            } else {
              const bound = only.type === 'arrow' && e.getArrowBindings(only.id)[h.id as 'start' | 'end']
              parts.push(`<circle class="cf-handle cf-vertex${bound ? ' cf-bound' : ''}" cx="${f(p.x)}" cy="${f(p.y)}" r="${coarse ? 8 : 5}"/>`)
            }
          }
        }
      }
    }

    // Brush & lasso.
    if (st.brush) {
      const a = toScreen(st.brush)
      parts.push(`<rect class="cf-brush" x="${f(a.x)}" y="${f(a.y)}" width="${f(st.brush.w * z)}" height="${f(st.brush.h * z)}"/>`)
    }
    if (st.lasso && st.lasso.length > 1) {
      const pts = st.lasso.map(toScreen)
      parts.push(`<path class="cf-lasso" d="M${pts.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}Z"/>`)
    }

    // Snap guides.
    for (const line of st.snapLines) {
      const pts = line.points.map(toScreen)
      if (pts.length < 2) continue
      parts.push(`<path class="cf-snap${line.type === 'gap' ? ' cf-gap' : ''}" d="M${pts.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}"/>`)
      if (line.type === 'points') {
        for (const p of [pts[0]!, pts[pts.length - 1]!]) parts.push(`<path class="cf-snap-x" d="M${f(p.x - 3)},${f(p.y - 3)}L${f(p.x + 3)},${f(p.y + 3)}M${f(p.x + 3)},${f(p.y - 3)}L${f(p.x - 3)},${f(p.y + 3)}"/>`)
      }
    }

    // Laser trail.
    if (st.laser.length > 1) parts.push(laserPath(st.laser.map((p) => ({ ...toScreen(p), t: p.t })), e.scheduler.now(), 'cf-laser'))

    for (const l of this.layers) if (l.order >= 0) parts.push(runLayer(l.fn, ctx))

    const html = parts.join('')
    if (html !== this.last) {
      this.last = html
      this.svg.innerHTML = html
    }
  }

  dispose() {
    this.svg.remove()
  }
}

/** Fading laser trail as segments whose opacity follows age. */
export function laserPath(points: { x: number; y: number; t: number }[], now: number, cls: string, color?: string): string {
  if (!points.length) return ''
  let out = ''
  const life = 1100
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    const age = Math.min(1, (now - b.t) / life)
    const op = Math.max(0, 1 - age)
    if (op <= 0.02) continue
    const w = 2 + 3 * op
    out += `<path class="${cls}" d="M${f(a.x)},${f(a.y)}L${f(b.x)},${f(b.y)}" stroke-width="${f(w)}" opacity="${f(op)}"${color ? ` style="stroke:${esc(color)}"` : ''}/>`
  }
  const last = points[points.length - 1]!
  if (now - last.t < life) out += `<circle class="${cls}-dot" cx="${f(last.x)}" cy="${f(last.y)}" r="4"${color ? ` style="fill:${esc(color)}"` : ''}/>`
  return out
}
