import type { Editor, MatLike, VecLike } from '../core/index'
import { esc, Mat } from '../core/index'
import type { CollabClient } from './CollabClient'

interface LayerContext {
  editor: Editor
  camera: MatLike
  toScreen: (p: VecLike) => VecLike
}

export interface PresenceLayerOptions {
  /**
   * How long a peer's cursor takes to catch up with a new position, in milliseconds (the time constant of the easing).
   * Positions arrive a few dozen times a second; easing between them makes the cursor glide instead of hop. 0 jumps.
   * Default 60.
   */
  smoothing?: number
}

/** An overlay layer: SVG markup in screen space, plus the redraw hook the host calls once. */
export type PresenceLayer = ((ctx: LayerContext) => string) & { subscribe: (invalidate: () => void) => () => void }

const f = (n: number) => Math.round(n * 10) / 10
/** Beyond this jump (screen px) the cursor teleports: the peer moved far, easing across the board would look wrong. */
const FAR = 900

/**
 * Overlay layer (screen-space SVG markup) showing collaborators' cursors with names, their selections
 * and laser trails. Plug into `app.addOverlayLayer(createPresenceLayer(client))`: the host redraws it whenever a peer
 * changes, and cursors glide between the positions the network delivers.
 */
export function createPresenceLayer(client: CollabClient, opts: PresenceLayerOptions = {}): PresenceLayer {
  const tau = Math.max(0, opts.smoothing ?? 60)
  /** Where each peer's cursor is drawn (page space), eased toward the last position received. */
  const shown = new Map<string, { x: number; y: number; at: number; pageId: string }>()
  let invalidate: (() => void) | null = null
  const layer = ((ctx: LayerContext): string => {
    const e = ctx.editor
    const out: string[] = []
    const now = Date.now()
    let again = false
    for (const id of shown.keys()) if (!client.peers.get(id)?.presence.cursor) shown.delete(id)
    for (const [id, peer] of client.peers) {
      const p = peer.presence
      if (p.pageId !== e.currentPageId) continue
      const color = esc(p.user.color)
      // Selection outlines.
      for (const sid of p.selectedIds.slice(0, 200)) {
        const s = e.getShape(sid)
        if (!s) continue
        const d = e.getShapeUtil(s).getIndicatorPath(s)
        if (!d) continue
        const m = Mat.multiply(ctx.camera, e.getShapePageTransform(s))
        out.push(`<path d="${esc(d)}" transform="${Mat.toCss(m)}" vector-effect="non-scaling-stroke" fill="none" stroke="${color}" stroke-width="2" opacity=".85"/>`)
      }
      // Laser (relative to the sender's clock).
      // A peer that just said hello has no usable clock yet (time is -Infinity until its next presence): no trail to fade.
      if (p.laser.length > 1 && Number.isFinite(p.time)) {
        const age = (t: number) => p.time - t + (now - peer.lastSeen)
        let d = ''
        for (let i = 1; i < p.laser.length; i++) {
          const a = ctx.toScreen(p.laser[i - 1]!)
          const b = ctx.toScreen(p.laser[i]!)
          const op = Math.min(1, Math.max(0, 1 - age(p.laser[i]!.t) / 1100))
          if (op > 0.02) d += `<path d="M${f(a.x)},${f(a.y)}L${f(b.x)},${f(b.y)}" stroke="${color}" stroke-width="${f(2 + 3 * op)}" opacity="${f(op)}" stroke-linecap="round" fill="none"/>`
        }
        if (d) again = true
        out.push(d)
      }
      // Cursor (fades when idle).
      if (p.cursor) {
        const target = p.cursor
        let pos = shown.get(id)
        const z = e.zoom
        if (!pos || pos.pageId !== p.pageId || tau === 0 || Math.hypot(target.x - pos.x, target.y - pos.y) * z > FAR) {
          pos = { x: target.x, y: target.y, at: now, pageId: p.pageId }
          shown.set(id, pos)
        } else {
          const k = 1 - Math.exp(-Math.max(0, now - pos.at) / tau)
          pos.x += (target.x - pos.x) * k
          pos.y += (target.y - pos.y) * k
          pos.at = now
          if (Math.hypot(target.x - pos.x, target.y - pos.y) * z > 0.25) again = true
          else {
            pos.x = target.x
            pos.y = target.y
          }
        }
        const c = ctx.toScreen(pos)
        const idle = now - peer.lastSeen > 6000
        const label = p.user.name.slice(0, 24)
        const name = esc(label)
        // Width from the raw text: escaping lengthens it (`&amp;`) and would widen the pill.
        const w = Math.max(28, label.length * 7 + 14)
        out.push(
          `<g transform="translate(${f(c.x)} ${f(c.y)})" opacity="${idle ? 0.35 : 1}" class="cf-peer-cursor"><path d="M0,0L0,15L4.2,11.2L7,17.5L9.6,16.4L6.9,10.3L12.4,10.3Z" fill="${color}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/><g transform="translate(12 18)"><rect width="${w}" height="20" rx="10" fill="${color}"/><text x="${w / 2}" y="10.5" text-anchor="middle" dominant-baseline="central" fill="#fff" style="font:600 11px ui-sans-serif,system-ui,sans-serif">${name}</text></g></g>`,
        )
      }
    }
    // Keep drawing while a cursor glides or a laser fades.
    if (again) invalidate?.()
    return out.join('')
  }) as PresenceLayer
  layer.subscribe = (fn) => {
    invalidate = fn
    const off = client.onChange(fn)
    return () => {
      off()
      if (invalidate === fn) invalidate = null
    }
  }
  return layer
}

/**
 * Avatar stack with live status; click an avatar to follow that person (click again to stop).
 * The element listens to the client and the editor until you call `dispose()` (do it when you remove the element).
 */
export function createPresenceAvatars(client: CollabClient, editor: Editor): HTMLElement & { dispose(): void } {
  const el = Object.assign(document.createElement('div'), { dispose: () => {} })
  el.className = 'cf-avatars'
  el.setAttribute('role', 'group')
  el.setAttribute('aria-label', 'People here')
  el.style.cssText = 'display:flex;align-items:center;gap:4px;padding:4px 6px;pointer-events:auto'
  const render = () => {
    el.innerHTML = ''
    const dot = document.createElement('span')
    const online = client.status === 'online'
    dot.title = online ? 'Connected' : client.status === 'connecting' ? 'Connecting…' : 'Offline: changes are kept and will sync'
    dot.setAttribute('aria-label', dot.title)
    dot.style.cssText = `width:8px;height:8px;border-radius:50%;margin-inline-end:4px;background:${online ? '#2f9e44' : client.status === 'connecting' ? '#f2b705' : '#adb5bd'}`
    el.appendChild(dot)
    const people = [{ id: client.clientId, user: client.user, me: true }, ...[...client.peers].map(([id, p]) => ({ id, user: p.presence.user, me: false }))]
    for (const p of people.slice(0, 6)) {
      const b = document.createElement('button')
      b.type = 'button'
      const following = editor.state.followingId === p.id
      b.title = p.me ? `${p.user.name} (you)` : following ? `Following ${p.user.name}, click to stop` : `Follow ${p.user.name}`
      b.setAttribute('aria-label', b.title)
      b.setAttribute('aria-pressed', String(following))
      b.textContent = (Array.from(p.user.name.trim())[0] ?? '?').toUpperCase()
      b.style.cssText = `width:28px;height:28px;border-radius:50%;border:2px solid ${following ? 'var(--cf-accent,#40897e)' : 'var(--cf-background,#fff)'};background:${p.user.color};color:#fff;font:600 12px ui-sans-serif,system-ui,sans-serif;cursor:${p.me ? 'default' : 'pointer'};margin-inline-start:-6px;padding:0`
      if (!p.me) b.addEventListener('click', () => client.follow(following ? null : p.id))
      el.appendChild(b)
    }
    if (people.length > 6) {
      const more = document.createElement('span')
      more.textContent = `+${people.length - 6}`
      more.style.cssText = 'font:600 12px ui-sans-serif,system-ui,sans-serif;margin-inline-start:4px;opacity:.7'
      el.appendChild(more)
    }
  }
  let sig = ''
  const update = () => {
    const s = `${client.status}|${editor.state.followingId}|${client.user.name}|${[...client.peers].map(([id, p]) => id + p.presence.user.name + p.presence.user.color).join(',')}`
    if (s !== sig) {
      sig = s
      render()
    }
  }
  const offClient = client.onChange(update)
  const offEditor = editor.on('state', ({ keys }) => keys.includes('followingId') && update())
  el.dispose = () => {
    offClient()
    offEditor()
    el.innerHTML = ''
  }
  render()
  return el
}
