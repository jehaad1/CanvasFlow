import type { BoxLike, SelectionHandle } from '../math/box'
import { Box } from '../math/box'
import { Mat } from '../math/mat'
import type { VecLike } from '../math/vec'
import { Vec } from '../math/vec'
import { approximately, normalizeAngle, PI } from '../math/utils'
import type { ShapeRecord } from '../store/records'
import type { Editor } from './Editor'

export interface TransformSnapshot {
  ids: string[]
  shapes: Map<string, ShapeRecord>
  /** Selection box in the selection's rotated space. */
  bounds: BoxLike
  rotation: number
  /** Page-space center of the selection box. */
  center: VecLike
  /** Children (as they were) of captured shapes that are not captured themselves; they follow a parent that only moves. */
  descendants?: Map<string, ShapeRecord>
  /** Fields each shape's gesture has written so far (filled while the gesture runs). */
  touched?: Map<string, Set<string>>
}

export function captureTransform(editor: Editor, ids: string[]): TransformSnapshot | null {
  const shapes = new Map<string, ShapeRecord>()
  for (const id of ids) {
    const s = editor.getShape(id)
    if (s) shapes.set(id, s)
  }
  if (!shapes.size) return null
  const rb = editor.getRotatedBounds([...shapes.values()])
  if (!rb) return null
  const descendants = new Map<string, ShapeRecord>()
  for (const s of shapes.values()) for (const d of editor.getDescendants(s.id)) if (!shapes.has(d.id)) descendants.set(d.id, d)
  return {
    ids: [...shapes.keys()],
    shapes,
    descendants,
    bounds: rb.box,
    rotation: rb.rotation,
    center: Vec.rot(Box.center(rb.box), rb.rotation),
  }
}

export function handleAffects(handle: SelectionHandle) {
  return {
    x: handle !== 'top' && handle !== 'bottom',
    y: handle !== 'left' && handle !== 'right',
  }
}

export interface ResizeParams {
  handle: SelectionHandle
  scaleX: number
  scaleY: number
  /** Scale origin in rotated space. */
  anchor: VecLike
  isUniform: boolean
  isCreating: boolean
  /** Anchor is the center (Alt). */
  fromCenter: boolean
}

/** Compute scale + anchor for dragging `handle` to `pagePoint`. */
export function computeResize(
  snap: TransformSnapshot,
  handle: SelectionHandle,
  originPage: VecLike,
  pagePoint: VecLike,
  opts: { uniform: boolean; fromCenter: boolean },
): { scaleX: number; scaleY: number; anchor: VecLike } {
  const B = snap.bounds
  const toRot = (p: VecLike) => Vec.rot(p, -snap.rotation)
  const H0 = Box.handlePoint(B, handle)
  const center = Box.center(B)
  const A = opts.fromCenter ? center : Box.handlePoint(B, Box.oppositeHandle(handle))
  let delta = Vec.sub(toRot(pagePoint), toRot(originPage))
  // A pointer that is not a number (a lost touch, a bad synthetic event) must not poison every shape with NaN.
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) delta = { x: 0, y: 0 }
  const H = Vec.add(H0, delta)
  const aff = handleAffects(handle)
  const flatX = Math.abs(H0.x - A.x) <= 1e-9
  const flatY = Math.abs(H0.y - A.y) <= 1e-9
  let sx = aff.x && !flatX ? (H.x - A.x) / (H0.x - A.x) : 1
  let sy = aff.y && !flatY ? (H.y - A.y) / (H0.y - A.y) : 1
  const anchor = { ...A }
  if (opts.uniform) {
    if (aff.x && aff.y) {
      // An axis with no extent cannot scale (its factor is always 1), so it must not dictate the size.
      const s = flatX !== flatY ? Math.abs(flatX ? sy : sx) : Math.max(Math.abs(sx), Math.abs(sy))
      sx = s * Math.sign(sx || 1)
      sy = s * Math.sign(sy || 1)
    } else if (aff.x) {
      sy = Math.abs(sx)
      anchor.y = center.y
    } else {
      sx = Math.abs(sy)
      anchor.x = center.x
    }
  }
  // Avoid degenerate zero-size results (the result stays at least 1 unit wide). An axis that is already
  // thinner than that cannot be scaled at all; forcing 1 / size on it would blow a flat selection up.
  const minW = B.w > 1 ? 1 / B.w : 1
  const minH = B.h > 1 ? 1 / B.h : 1
  if (opts.uniform) {
    // Both axes scale together, so the floor is the one that keeps the larger-floored axis alive too.
    const minU = B.w > 1 || B.h > 1 ? Math.max(B.w > 1 ? 1 / B.w : 0, B.h > 1 ? 1 / B.h : 0) : 1
    if (Math.abs(sx) < minU) sx = minU * Math.sign(sx || 1)
    if (Math.abs(sy) < minU) sy = minU * Math.sign(sy || 1)
  } else {
    if (aff.x && Math.abs(sx) < minW) sx = minW * Math.sign(sx || 1)
    if (aff.y && Math.abs(sy) < minH) sy = minH * Math.sign(sy || 1)
  }
  return { scaleX: sx, scaleY: sy, anchor }
}

/**
 * Gesture records are computed from the snapshot taken when the gesture began, but a collaborator may edit
 * the same shape meanwhile. Start from the live record and write only what the gesture itself changes:
 * position and rotation always, plus every field that has differed from the snapshot at any point of the
 * gesture (so dragging a size back to where it started still writes that size).
 */
function onLive(editor: Editor, snap: TransformSnapshot, base: ShapeRecord, next: ShapeRecord): ShapeRecord {
  const live = editor.getShape(base.id)
  const owned = (snap.touched ??= new Map()).get(base.id) ?? new Set<string>()
  snap.touched.set(base.id, owned)
  if (!live || live === base) {
    for (const k of Object.keys(next)) if (k !== 'props' && !Object.is((next as never)[k], (base as never)[k])) owned.add(k)
    if (next.props !== base.props) for (const k of Object.keys(next.props)) if (!Object.is(next.props[k], base.props[k])) owned.add(`props.${k}`)
    return next
  }
  const out: Record<string, unknown> = { ...live, x: next.x, y: next.y, rotation: next.rotation }
  const b = base as unknown as Record<string, unknown>
  const n = next as unknown as Record<string, unknown>
  for (const k of Object.keys(n)) {
    if (k === 'props' || k === 'x' || k === 'y' || k === 'rotation') continue
    if (!Object.is(n[k], b[k])) owned.add(k)
    if (owned.has(k)) out[k] = n[k]
  }
  if (next.props !== base.props) {
    const props: Record<string, unknown> = { ...live.props }
    for (const k of Object.keys(next.props)) {
      if (!Object.is(next.props[k], base.props[k])) owned.add(`props.${k}`)
      if (owned.has(`props.${k}`)) props[k] = next.props[k]
    }
    out.props = props
  }
  return out as unknown as ShapeRecord
}

/** Children of a shape that only moves with the selection go with it (they are positioned in page space). */
function carryChildren(editor: Editor, snap: TransformSnapshot, s: ShapeRecord, dx: number, dy: number, out: ShapeRecord[]) {
  if (!snap.descendants?.size) return
  for (const d of snap.descendants.values()) {
    // Only the nearest captured ancestor carries a child, so nothing moves twice.
    let p: string | undefined = d.parentId
    let owner: string | undefined
    while (p) {
      if (snap.shapes.has(p)) {
        owner = p
        break
      }
      p = snap.descendants.get(p)?.parentId
    }
    if (owner !== s.id) continue
    const live = editor.getShape(d.id)
    if (live) out.push({ ...live, x: d.x + dx, y: d.y + dy })
  }
}

/** Resize every shape of the snapshot. Returns updated records (not yet written). */
export function resizeShapes(editor: Editor, snap: TransformSnapshot, p: ResizeParams): ShapeRecord[] {
  const out: ShapeRecord[] = []
  const θ = snap.rotation
  const toRot = (v: VecLike) => Vec.rot(v, -θ)
  const fromRot = (v: VecLike) => Vec.rot(v, θ)
  const scaleAbout = (pt: VecLike) => fromRot(Vec.add(p.anchor, { x: (toRot(pt).x - p.anchor.x) * p.scaleX, y: (toRot(pt).y - p.anchor.y) * p.scaleY }))
  const aff = handleAffects(p.handle)
  const isMulti = snap.shapes.size > 1
  const flipped = p.scaleX < 0 !== p.scaleY < 0

  for (const s of snap.shapes.values()) {
    const util = editor.getShapeUtil(s)
    const lb = editor.getShapeGeometry(s).bodyBounds
    const T = editor.getShapePageTransform(s)
    const Δ = normalizeAngle(s.rotation - θ)
    const aligned = approximately(Δ, 0, 1e-4) || approximately(Δ, 2 * PI, 1e-4)
    const opposite = approximately(Δ, PI, 1e-4)
    const quarter = approximately(Δ, PI / 2, 1e-4) || approximately(Δ, (3 * PI) / 2, 1e-4)

    // Only move it with the selection.
    const moveOnly = () => {
      const c0 = Mat.applyToPoint(T, Box.center(lb))
      const c1 = scaleAbout(c0)
      out.push(onLive(editor, snap, s, { ...s, x: s.x + c1.x - c0.x, y: s.y + c1.y - c0.y }))
      carryChildren(editor, snap, s, c1.x - c0.x, c1.y - c0.y, out)
    }
    if (!util.canResize(s) || s.locked) {
      moveOnly()
      continue
    }

    let lsx: number
    let lsy: number
    let rotation = s.rotation
    if (aligned || opposite) {
      lsx = p.scaleX
      lsy = p.scaleY
    } else if (quarter) {
      lsx = p.scaleY
      lsy = p.scaleX
    } else {
      const c = Math.cos(Δ)
      const sn = Math.sin(Δ)
      lsx = Math.hypot(p.scaleX * c, p.scaleY * sn)
      lsy = Math.hypot(p.scaleX * sn, p.scaleY * c)
      // Flipping one axis mirrors the orientation; flipping both turns the shape half a turn.
      if (flipped) rotation = normalizeAngle(2 * θ - s.rotation)
      else if (p.scaleX < 0) rotation = normalizeAngle(s.rotation + PI)
    }

    let changes: ReturnType<typeof util.onResize>
    try {
      changes = util.onResize(s, {
        handle: p.handle,
        scaleX: lsx,
        scaleY: lsy,
        initialBounds: lb,
        isCreating: p.isCreating,
        isUniform: p.isUniform,
        isMulti,
      })
    } catch {
      // Props of the wrong kind (a file or a peer wrote them): the shape cannot be resized, but it must not stop the rest of the selection.
      moveOnly()
      continue
    }
    const next: ShapeRecord = {
      ...s,
      ...changes,
      props: { ...s.props, ...((changes as Partial<ShapeRecord>).props ?? {}) },
      rotation,
    }
    const nb = editor.getShapeGeometry(next).bodyBounds
    const R = Mat.rotate(rotation)

    let pos: VecLike
    if (aligned) {
      const fx = aff.x ? (p.fromCenter ? 0.5 : p.handle.includes('left') ? 1 : 0) : 0
      const fy = aff.y ? (p.fromCenter ? 0.5 : p.handle.includes('top') ? 1 : 0) : 0
      const fx1 = lsx < 0 ? 1 - fx : fx
      const fy1 = lsy < 0 ? 1 - fy : fy
      const P0 = Mat.applyToPoint(T, { x: lb.x + fx * lb.w, y: lb.y + fy * lb.h })
      const P1 = scaleAbout(P0)
      const L1 = Mat.applyToPoint(R, { x: nb.x + fx1 * nb.w, y: nb.y + fy1 * nb.h })
      pos = Vec.sub(P1, L1)
    } else {
      const C0 = Mat.applyToPoint(T, Box.center(lb))
      const C1 = scaleAbout(C0)
      pos = Vec.sub(C1, Mat.applyToPoint(R, Box.center(nb)))
    }
    out.push(onLive(editor, snap, s, { ...next, x: pos.x, y: pos.y }))
  }
  return out
}

/** Rotate shapes around the snapshot center by `delta` radians. */
export function rotateShapes(editor: Editor, snap: TransformSnapshot, delta: number, center = snap.center): ShapeRecord[] {
  if (!Number.isFinite(delta)) delta = 0
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) center = snap.center
  const out: ShapeRecord[] = []
  for (const s of snap.shapes.values()) {
    const util = editor.getShapeUtil(s)
    const lb = editor.getShapeGeometry(s).bodyBounds
    const T = editor.getShapePageTransform(s)
    const c0 = Mat.applyToPoint(T, Box.center(lb))
    const c1 = Vec.rotWith(c0, center, delta)
    if (!util.canRotate(s)) {
      out.push(onLive(editor, snap, s, { ...s, x: s.x + c1.x - c0.x, y: s.y + c1.y - c0.y }))
      carryChildren(editor, snap, s, c1.x - c0.x, c1.y - c0.y, out)
      continue
    }
    const rotation = normalizeAngle(s.rotation + delta)
    const pos = Vec.sub(c1, Mat.applyToPoint(Mat.rotate(rotation), Box.center(lb)))
    out.push(onLive(editor, snap, s, { ...s, rotation, x: pos.x, y: pos.y }))
  }
  return out
}
