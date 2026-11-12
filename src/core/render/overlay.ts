import type { Editor } from '../editor/Editor'
import type { SelectionHandle } from '../math/box'
import { Box } from '../math/box'
import { Mat } from '../math/mat'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import type { RenderNode } from './nodes'

export interface OverlayOptions {
  /** Bigger handles for touch. */
  coarse?: boolean
  /** Handle fill (usually the theme background). */
  handleFill?: string
  snapColor?: string
  laserColor?: string
}

const f = (n: number) => Math.round(n * 100) / 100

/**
 * Screen-space selection UI as render nodes (hover, selection outlines, oriented box, resize and
 * rotate handles, shape handles, brush, lasso, snap guides, laser). Renderer-agnostic: React
 * Native, Skia or canvas hosts draw this with their node renderer; the DOM host has a CSS-styled
 * equivalent.
 */
export function getOverlayNodes(editor: Editor, opts: OverlayOptions = {}): RenderNode[] {
  const e = editor
  const st = e.state
  const z = e.zoom
  const c = e.camera
  const cam = { a: z, b: 0, c: 0, d: z, e: c.x * z, f: c.y * z }
  const toScreen = (p: VecLike) => e.pageToScreen(p)
  const coarse = opts.coarse ?? st.isCoarsePointer
  const accent = 'accent'
  const fill = opts.handleFill ?? 'background'
  const out: RenderNode[] = []
  const path = st.toolPath

  const indicator = (id: string, width: number, opacity = 1) => {
    const s = e.getShape(id)
    if (!s) return
    const d = e.getShapeUtil(s).getIndicatorPath(s)
    if (!d) return
    // Bake the transform into the stroke width (non-scaling stroke).
    out.push({ type: 'g', transform: Mat.multiply(cam, e.getShapePageTransform(s)), children: [{ type: 'path', d, fill: 'none', stroke: accent, strokeWidth: width / z, opacity }] })
  }

  if (st.dropTargetId) indicator(st.dropTargetId, 2)
  if (st.bindingTargetId) indicator(st.bindingTargetId, 2.5)
  if (st.hoveredId && (path === 'select.idle' || path === 'select.pointing_canvas') && !e.isSelected(st.hoveredId)) indicator(st.hoveredId, 1.5, 0.55)

  const selected = e.getSelectedShapes()
  if (selected.length && st.toolId === 'select') {
    if (selected.length <= 300) for (const s of selected) indicator(s.id, 1.5)
    const rb = e.getSelectionRotatedBounds()
    const only = selected.length === 1 ? selected[0]! : null
    const hideBox = only && e.getShapeUtil(only).hideSelectionBounds(only)
    const locked = selected.every((s) => s.locked)
    const showHandles = ['select.idle', 'select.pointing_shape', 'select.pointing_selection', 'select.resizing', 'select.rotating', 'select.dragging_handle'].includes(path)
    if (rb && !hideBox && !st.editingId) {
      const corners = Box.corners(rb.box).map((p) => toScreen(Vec.rot(p, rb.rotation)))
      out.push({ type: 'path', d: `M${corners.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}Z`, fill: 'none', stroke: accent, strokeWidth: 1, dash: locked ? [4, 4] : undefined })
      if (showHandles && !locked && !e.isReadonly) {
        const size = coarse ? 13 : 9
        const handles = e.getVisibleResizeHandles()
        for (const h of ['top_left', 'top_right', 'bottom_right', 'bottom_left'] as SelectionHandle[]) {
          if (!handles.includes(h)) continue
          const p = toScreen(Vec.rot(Box.handlePoint(rb.box, h), rb.rotation))
          out.push({
            type: 'g',
            transform: Mat.compose(Mat.translate(p.x, p.y), Mat.rotate(rb.rotation)),
            children: [{ type: 'rect', x: -size / 2, y: -size / 2, w: size, h: size, r: coarse ? 4 : 2.5, fill, stroke: accent, strokeWidth: 1.5 }],
          })
        }
        if (e.showRotateHandle()) {
          const top = toScreen(Vec.rot(Box.handlePoint(rb.box, 'top'), rb.rotation))
          const rp = Vec.add(top, Vec.mul(Vec.rot({ x: 0, y: -1 }, rb.rotation), coarse ? 34 : 26))
          const r = coarse ? 7 : 5
          out.push({ type: 'ellipse', cx: rp.x, cy: rp.y, rx: r, ry: r, fill, stroke: accent, strokeWidth: 1.5 })
        }
      }
    }
    if (showHandles && only && !only.locked && !e.isReadonly && !st.editingId) {
      const hs = e.getSelectedShapeHandles()
      for (const h of hs?.handles ?? []) {
        const p = toScreen(h.page)
        const r = h.type === 'virtual' ? (coarse ? 6 : 4) : coarse ? 8 : 5
        out.push(
          h.type === 'virtual'
            ? { type: 'ellipse', cx: p.x, cy: p.y, rx: r, ry: r, fill: accent, opacity: 0.35 }
            : { type: 'ellipse', cx: p.x, cy: p.y, rx: r, ry: r, fill: h.type === 'bend' ? accent : fill, stroke: h.type === 'bend' ? fill : accent, strokeWidth: 1.5 },
        )
      }
    }
  }

  if (st.brush) {
    const a = toScreen(st.brush)
    out.push({ type: 'rect', x: a.x, y: a.y, w: st.brush.w * z, h: st.brush.h * z, fill: 'accent-soft', stroke: accent, strokeWidth: 1 })
  }
  if (st.lasso && st.lasso.length > 1) {
    const pts = st.lasso.map(toScreen)
    out.push({ type: 'path', d: `M${pts.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}Z`, fill: 'none', stroke: accent, strokeWidth: 1, dash: [4, 3] })
  }
  for (const line of st.snapLines) {
    const pts = line.points.map(toScreen)
    if (pts.length > 1) out.push({ type: 'path', d: `M${pts.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}`, fill: 'none', stroke: opts.snapColor ?? '#f0386b', strokeWidth: 1, dash: line.type === 'gap' ? [3, 3] : undefined })
  }
  if (st.laser.length > 1) {
    const now = e.scheduler.now()
    for (let i = 1; i < st.laser.length; i++) {
      const a = toScreen(st.laser[i - 1]!)
      const b = toScreen(st.laser[i]!)
      const op = Math.max(0, 1 - (now - st.laser[i]!.t) / 1100)
      if (op > 0.02) out.push({ type: 'path', d: `M${f(a.x)},${f(a.y)}L${f(b.x)},${f(b.y)}`, stroke: opts.laserColor ?? '#ff3b30', strokeWidth: 2 + 3 * op, opacity: op, lineCap: 'round', fill: 'none' })
    }
  }
  return out
}
