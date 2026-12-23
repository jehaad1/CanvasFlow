import type { ShapeRecord } from '../store/records'
import { Geometry, GroupGeometry, rectVertices, roundedRectVertices } from '../geometry/Geometry'
import { g, isSafeHref } from '../render/nodes'
import type { RenderNode } from '../render/nodes'
import type { RenderContext, ResizeInfo } from './ShapeUtil'
import { ShapeUtil } from './ShapeUtil'

// ---------------------------------------------------------------------------------------------
// Image

export interface ImageProps {
  assetId: string
  w: number
  h: number
  radius: number
  /** Optional link opened from the context menu. */
  url: string
}

export type ImageShape = ShapeRecord<ImageProps, 'image'>

export class ImageShapeUtil extends ShapeUtil<ImageShape> {
  static override type = 'image'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): ImageProps {
    return { assetId: '', w: 200, h: 150, radius: 0, url: '' }
  }

  override getRenderKey(shape: ImageShape) {
    const a = this.editor.getAsset(shape.props.assetId)
    return a ? `${a.id}:${a.props.src.length}:${a.props.src.slice(-16)}` : 'none'
  }

  getGeometry(shape: ImageShape) {
    // The picture is clipped to its rounded corners, so the corners are not part of the shape.
    return new Geometry(roundedRectVertices(shape.props.w, shape.props.h, shape.props.radius), { isClosed: true, isFilled: true })
  }

  render(shape: ImageShape): RenderNode {
    const { w, h, radius } = shape.props
    const asset = this.editor.getAsset(shape.props.assetId)
    const href = asset?.props.src ? (this.editor.assets?.resolve?.(asset.props.src) ?? asset.props.src) : ''
    // No source, or one that would run script: show the placeholder.
    if (!href || !isSafeHref(href)) {
      return g([
        { type: 'rect', x: 0, y: 0, w, h, r: radius, fill: 'grey/semi', stroke: 'grey', strokeWidth: 1, dash: [4, 4] },
        {
          type: 'text',
          x: 0,
          y: 0,
          w,
          h,
          lines: ['Image'],
          font: 'sans',
          fontSize: Math.max(10, Math.min(16, w / 10)),
          lineHeight: 1.2,
          align: 'middle',
          verticalAlign: 'middle',
          fill: 'grey',
        },
      ])
    }
    return { type: 'image', href, x: 0, y: 0, w, h, r: radius }
  }

  override isAspectRatioLocked() {
    return true
  }

  override getName(shape: ImageShape) {
    return this.editor.getAsset(shape.props.assetId)?.props.name || 'Image'
  }
}

// ---------------------------------------------------------------------------------------------
// Frame

export interface FrameProps {
  w: number
  h: number
  name: string
  /** Optional background color token ("none" = theme frame color). */
  background: string
}

export type FrameShape = ShapeRecord<FrameProps, 'frame'>

export const FRAME_LABEL_SIZE = 13
const FRAME_RADIUS = 4

export class FrameShapeUtil extends ShapeUtil<FrameShape> {
  static override type = 'frame'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): FrameProps {
    return { w: 320, h: 240, name: '', background: 'none' }
  }

  labelBox(shape: FrameShape) {
    // One line, whatever break characters a document smuggled into the name (CR, CRLF, LF).
    const name = (shape.props.name || 'Frame').replace(/\r\n?|\n/g, ' ')
    const layout = this.editor.measureText(name, { font: 'sans', fontSize: FRAME_LABEL_SIZE, lineHeight: 1.3 })
    const w = Math.min(shape.props.w, layout.w + 4)
    const dir = this.editor.resolveDirection('auto', name)
    // The name sits at the start corner: top-left in left-to-right text, top-right in right-to-left text.
    return { x: dir === 'rtl' ? shape.props.w - w : 0, y: -FRAME_LABEL_SIZE * 1.3 - 6, w, h: FRAME_LABEL_SIZE * 1.3 + 4, name, layout, dir }
  }

  getGeometry(shape: FrameShape) {
    const { w, h } = shape.props
    const label = this.labelBox(shape)
    return new GroupGeometry([
      new Geometry(roundedRectVertices(w, h, FRAME_RADIUS), { isClosed: true, isFilled: false }),
      new Geometry(rectVertices(label.w, label.h, label.x, label.y), { isClosed: true, isFilled: true, isLabel: true }),
    ])
  }

  render(shape: FrameShape, ctx: RenderContext): RenderNode {
    const { w, h, background } = shape.props
    const label = this.labelBox(shape)
    return g([
      {
        type: 'rect',
        x: 0,
        y: 0,
        w,
        h,
        r: FRAME_RADIUS,
        fill: background && background !== 'none' ? `${background}/semi` : 'frame-fill',
        stroke: 'frame-stroke',
        strokeWidth: 1,
        className: 'cf-frame-body',
      },
      ctx.isEditing
        ? null
        : {
            type: 'text',
            x: label.x,
            y: label.y,
            w: Math.max(label.w, 4),
            h: label.h,
            lines: [label.name],
            font: 'sans',
            fontSize: FRAME_LABEL_SIZE,
            lineHeight: 1.3,
            align: 'start',
            dir: label.dir,
            verticalAlign: 'middle',
            fill: 'frame-label',
            className: 'cf-frame-label',
          },
    ])
  }

  override isContainer() {
    return true
  }
  override canRotate() {
    return false
  }
  override isHollow() {
    return true
  }
  override hitInsideHollow() {
    return false
  }
  override canEditText() {
    return true
  }
  override getText(shape: FrameShape) {
    return shape.props.name
  }
  override setText(shape: FrameShape, text: string): Partial<FrameShape> {
    return { props: { ...shape.props, name: text.replace(/\r\n?|\n/g, ' ') } }
  }
  override getTextEditInfo(shape: FrameShape) {
    const l = this.labelBox(shape)
    return {
      box: { x: l.dir === 'rtl' ? shape.props.w - Math.max(120, l.w + 40) : l.x, y: l.y, w: Math.max(120, l.w + 40), h: l.h },
      style: { font: 'sans', fontSize: FRAME_LABEL_SIZE, lineHeight: 1.3 },
      align: 'start' as const,
      dir: 'auto' as const,
      verticalAlign: 'middle' as const,
      color: 'text',
      autoWidth: true,
      placeholder: 'Frame',
    }
  }
  override onResize(shape: FrameShape, info: ResizeInfo): Partial<FrameShape> {
    const min = info.isCreating ? 0.01 : 8
    return { props: { ...shape.props, w: Math.max(min, Math.abs(shape.props.w * info.scaleX)), h: Math.max(min, Math.abs(shape.props.h * info.scaleY)) } }
  }
  override getName(shape: FrameShape) {
    return shape.props.name || 'Frame'
  }
}

// ---------------------------------------------------------------------------------------------
// Embed (DOM hosts render an iframe; exports show a card)

export interface EmbedProps {
  url: string
  w: number
  h: number
}

export type EmbedShape = ShapeRecord<EmbedProps, 'embed'>

/** The page to frame for a link, or '' when it is not a web address (only http and https are ever embedded). */
export function toEmbedUrl(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return ''
    if (/(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get('v')) return `https://www.youtube.com/embed/${encodeURIComponent(u.searchParams.get('v')!)}`
    if (u.hostname === 'youtu.be') return `https://www.youtube.com/embed${u.pathname}`
    if (/(^|\.)vimeo\.com$/.test(u.hostname) && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname}`
    if (/(^|\.)figma\.com$/.test(u.hostname)) return `https://www.figma.com/embed?embed_host=canvasflow&url=${encodeURIComponent(url)}`
    return url
  } catch {
    return ''
  }
}

export class EmbedShapeUtil extends ShapeUtil<EmbedShape> {
  static override type = 'embed'
  /** @internal */
  static pureOutline = true

  getDefaultProps(): EmbedProps {
    return { url: '', w: 560, h: 315 }
  }

  getGeometry(shape: EmbedShape) {
    return new Geometry(rectVertices(shape.props.w, shape.props.h), { isClosed: true, isFilled: true })
  }

  render(shape: EmbedShape, ctx: RenderContext): RenderNode {
    const { w, h, url } = shape.props
    const card = g([
      { type: 'rect', x: 0, y: 0, w, h, r: 8, fill: 'grey/semi', stroke: 'grey', strokeWidth: 1 },
      {
        type: 'text',
        x: 12,
        y: 0,
        w: w - 24,
        h,
        lines: [url || 'Embed'],
        font: 'sans',
        fontSize: 14,
        lineHeight: 1.3,
        align: 'middle',
        verticalAlign: 'middle',
        fill: 'grey',
      },
    ])
    const src = toEmbedUrl(url)
    if (ctx.isExport || !src) return card
    return g([
      card,
      {
        type: 'html',
        x: 0,
        y: 0,
        w,
        h,
        key: src,
        interactive: true,
        mount: (container: unknown) => {
          const el = container as { ownerDocument: { createElement(t: string): Record<string, unknown> & { setAttribute(k: string, v: string): void; style: Record<string, string> } }; appendChild(n: unknown): void; removeChild(n: unknown): void }
          const doc = el.ownerDocument as typeof el.ownerDocument & { defaultView?: { location?: { origin?: string } } | null }
          // `allow-scripts` with `allow-same-origin` lets a page of OUR origin strip its own sandbox and act as the app,
          // so a link back into the app's own origin (a document would only need to name one) gets scripts without it.
          let sandbox = 'allow-scripts allow-same-origin allow-popups allow-presentation'
          try {
            if (new URL(src).origin === doc.defaultView?.location?.origin) sandbox = 'allow-scripts allow-popups allow-presentation'
          } catch {
            // Not a URL: the iframe will not load anything.
          }
          const iframe = doc.createElement('iframe')
          iframe.setAttribute('src', src)
          iframe.setAttribute('allow', 'autoplay; encrypted-media; fullscreen; picture-in-picture')
          iframe.setAttribute('referrerpolicy', 'no-referrer')
          iframe.setAttribute('sandbox', sandbox)
          iframe.style.width = '100%'
          iframe.style.height = '100%'
          iframe.style.border = '0'
          iframe.style.borderRadius = '8px'
          el.appendChild(iframe)
          return () => el.removeChild(iframe)
        },
      },
    ])
  }

  override getName(shape: EmbedShape) {
    return shape.props.url || 'Embed'
  }
}
