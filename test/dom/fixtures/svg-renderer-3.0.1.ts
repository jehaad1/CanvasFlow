// The renderer as released in 3.0.1: the reference the differential test compares the current one against. Do not change.
import type { Editor, HtmlNode, ShapeRecord } from '../../../src/core/index'
import { Box, Mat } from '../../../src/core/index'
import type { BuildContext } from '../../../src/dom/svg-dom'
import { buildNode, collectClipIds, isSafeUrl, PatternRegistry, svgEl } from '../../../src/dom/svg-dom'

interface ShapeEntry {
  el: SVGGElement
  record: ShapeRecord | null
  key: string
  /** Container for frame children. */
  children?: SVGGElement
  clipId?: string
  htmlKey?: string
  html?: HTMLDivElement
  htmlCleanup?: (() => void) | void
}

export interface SvgRendererOptions {
  /** Extra page-space margin kept mounted around the viewport. */
  cullMargin?: number
}

let rendererCount = 0

/**
 * Renders shapes as real SVG elements. Each shape is one `<g data-shape-id>`; only shapes whose
 * record changed are rebuilt, the camera is a single transform, and off-screen shapes are unmounted.
 */
export class SvgRenderer {
  readonly svg: SVGSVGElement
  readonly html: HTMLDivElement
  private defs: SVGDefsElement
  private camera: SVGGElement
  private shapesLayer: SVGGElement
  private patterns: PatternRegistry
  private entries = new Map<string, ShapeEntry>()
  private prefix: string
  private uidCounter = 0
  private htmlLayerInner: HTMLDivElement
  private lastCameraKey = ''
  private cullMargin: number

  constructor(
    private editor: Editor,
    container: HTMLElement,
    opts: SvgRendererOptions = {},
  ) {
    const doc = container.ownerDocument
    this.prefix = `cf${++rendererCount}`
    this.cullMargin = opts.cullMargin ?? 400
    this.svg = svgEl(doc, 'svg', { class: 'cf-canvas', role: 'presentation' })
    this.defs = svgEl(doc, 'defs')
    this.camera = svgEl(doc, 'g', { class: 'cf-camera' })
    this.shapesLayer = svgEl(doc, 'g', { class: 'cf-shapes' })
    this.camera.appendChild(this.shapesLayer)
    this.svg.append(this.defs, this.camera)
    this.patterns = new PatternRegistry(this.defs, this.prefix)
    this.html = doc.createElement('div')
    this.html.className = 'cf-html-layer'
    this.htmlLayerInner = doc.createElement('div')
    this.htmlLayerInner.className = 'cf-html-camera'
    this.html.appendChild(this.htmlLayerInner)
    container.append(this.svg, this.html)
  }

  private uid = () => `${this.prefix}-${++this.uidCounter}`

  private visibleShapes(): ShapeRecord[] {
    const e = this.editor
    const vp = Box.expand(e.getViewportPageBounds(), this.cullMargin / e.zoom)
    return e.getCurrentPageRenderingShapes().filter((s) => {
      if (e.isShapeHidden(s)) return false
      const b = e.getShapeVisualPageBounds(s)
      return !!b && Box.collides(b, vp)
    })
  }

  render() {
    const e = this.editor
    const cam = e.camera
    const key = `${cam.x},${cam.y},${cam.z}`
    if (key !== this.lastCameraKey) {
      this.lastCameraKey = key
      this.camera.setAttribute('transform', `scale(${cam.z}) translate(${cam.x} ${cam.y})`)
      this.htmlLayerInner.style.transform = `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)`
    }
    const visible = this.visibleShapes()
    const visibleIds = new Set(visible.map((s) => s.id))
    const editingId = e.state.editingId
    const erasing = new Set(e.state.erasingIds)
    // Labels with no direction of their own follow the document's, so a flip re-renders them though no record changed.
    const dir = e.state.direction

    // Build / update elements.
    for (const s of visible) {
      let entry = this.entries.get(s.id)
      const k = `${editingId === s.id ? 1 : 0}${erasing.has(s.id) ? 1 : 0}${dir}`
      if (!entry) {
        const el = svgEl(this.svg.ownerDocument, 'g', { class: 'cf-shape', 'data-shape-id': s.id, 'data-shape-type': s.type })
        entry = { el, record: null, key: '' }
        this.entries.set(s.id, entry)
      }
      if (entry.record !== s || entry.key !== k) {
        try {
          this.updateEntry(entry, s, editingId === s.id, erasing.has(s.id))
        } catch {
          // Shape code (a plugin, a spec) threw: that one shape stays blank, the rest of the page and the overlay still paint.
          // `record` is already this version, so it is retried only when the shape changes.
          entry.record = s
          while (entry.el.firstChild) entry.el.removeChild(entry.el.firstChild)
        }
      }
      entry.key = k
    }

    // Unmount shapes that left the viewport or were deleted.
    for (const [id, entry] of this.entries) {
      if (visibleIds.has(id)) continue
      this.disposeEntry(entry)
      this.entries.delete(id)
    }

    // Order: page children in order; frame children go in the frame's clip group.
    const pageId = e.currentPageId
    const order = (parentId: string): SVGElement[] => {
      const out: SVGElement[] = []
      for (const s of e.getSortedChildren(parentId)) {
        const entry = this.entries.get(s.id)
        if (!entry) continue
        out.push(entry.el)
        if (entry.children) {
          reconcile(entry.children, order(s.id))
          out.push(entry.children)
        }
      }
      return out
    }
    reconcile(this.shapesLayer, order(pageId))
  }

  private updateEntry(entry: ShapeEntry, s: ShapeRecord, isEditing: boolean, isErasing: boolean) {
    const e = this.editor
    const util = e.getShapeUtil(s)
    const prev = entry.record
    entry.record = s
    const el = entry.el
    el.setAttribute('transform', Mat.toCss(e.getShapePageTransform(s)))
    if (s.opacity !== 1) el.setAttribute('opacity', String(s.opacity))
    else el.removeAttribute('opacity')
    el.classList.toggle('cf-locked', s.locked)
    el.classList.toggle('cf-erasing', isErasing)
    el.setAttribute('aria-label', e.getShapeName(s.id))

    // Contents only change when the record (not just position) changes.
    const node = e.getRenderNode(s, { isEditing })
    const contentChanged = !prev || prev.props !== s.props || prev.type !== s.type || (entry as { node?: unknown }).node !== node
    if (contentChanged) {
      for (const id of collectClipIds(el)) this.defs.querySelector(`#${CSS.escape(id)}`)?.remove()
      while (el.firstChild) el.removeChild(el.firstChild)
      let htmlNode: HtmlNode | null = null
      const ctx: BuildContext = { doc: el.ownerDocument, patterns: this.patterns, uid: this.uid, defs: this.defs, onHtml: (n) => (htmlNode = n) }
      const built = buildNode(node, ctx)
      if (built) el.appendChild(built)
      ;(entry as { node?: unknown }).node = node
      this.updateHtml(entry, s, htmlNode, isEditing)
    } else if (entry.html) {
      this.positionHtml(entry, s)
      entry.html.classList.toggle('cf-interactive', isEditing)
    }

    // Frames: a clipped container for children.
    if (util.isContainer(s)) {
      if (!entry.children) {
        entry.clipId = this.uid()
        const cp = svgEl(el.ownerDocument, 'clipPath', { id: entry.clipId })
        cp.appendChild(svgEl(el.ownerDocument, 'path'))
        this.defs.appendChild(cp)
        entry.children = svgEl(el.ownerDocument, 'g', { class: 'cf-frame-children', 'clip-path': `url(#${entry.clipId})`, 'data-frame-id': s.id })
      }
      const cp = this.defs.querySelector(`#${CSS.escape(entry.clipId!)}`)
      const path = cp?.firstElementChild
      path?.setAttribute('d', util.getIndicatorPath(s) ?? '')
      path?.setAttribute('transform', Mat.toCss(e.getShapePageTransform(s)))
    }
  }

  private updateHtml(entry: ShapeEntry, s: ShapeRecord, node: HtmlNode | null, isEditing: boolean) {
    if (!node) {
      if (entry.html) {
        this.runCleanup(entry)
        entry.html.remove()
        entry.html = undefined
        entry.htmlKey = undefined
      }
      return
    }
    if (entry.html && entry.htmlKey === node.key) {
      entry.html.style.width = `${node.w}px`
      entry.html.style.height = `${node.h}px`
      this.positionHtml(entry, s, node)
      entry.html.classList.toggle('cf-interactive', isEditing)
      return
    }
    this.runCleanup(entry)
    entry.html?.remove()
    const div = this.svg.ownerDocument.createElement('div')
    div.className = 'cf-html-shape'
    div.dataset.shapeId = s.id
    div.style.width = `${node.w}px`
    div.style.height = `${node.h}px`
    ;(div as HTMLDivElement & { _cfOffset?: { x: number; y: number } })._cfOffset = { x: node.x, y: node.y }
    entry.html = div
    entry.htmlKey = node.key
    // Mount while detached and vet the URLs before the page sees them: a frame starts loading the moment it is attached.
    entry.htmlCleanup = node.mount(div)
    stripUnsafeUrls(div)
    this.htmlLayerInner.appendChild(div)
    this.positionHtml(entry, s, node)
    div.classList.toggle('cf-interactive', isEditing)
  }

  private positionHtml(entry: ShapeEntry, s: ShapeRecord, node?: HtmlNode) {
    const div = entry.html as (HTMLDivElement & { _cfOffset?: { x: number; y: number } }) | undefined
    if (!div) return
    if (node) div._cfOffset = { x: node.x, y: node.y }
    const off = div._cfOffset ?? { x: 0, y: 0 }
    const m = Mat.compose(this.editor.getShapePageTransform(s), Mat.translate(off.x, off.y))
    div.style.transform = `matrix(${m.a},${m.b},${m.c},${m.d},${m.e},${m.f})`
    div.style.opacity = String(s.opacity)
  }

  private disposeEntry(entry: ShapeEntry) {
    for (const id of collectClipIds(entry.el)) this.defs.querySelector(`#${CSS.escape(id)}`)?.remove()
    entry.el.remove()
    if (entry.children) entry.children.remove()
    if (entry.clipId) this.defs.querySelector(`#${CSS.escape(entry.clipId)}`)?.remove()
    this.runCleanup(entry)
    entry.html?.remove()
  }

  /** A shape's cleanup is plugin code: if it throws, the rest of the teardown must still happen. */
  private runCleanup(entry: ShapeEntry) {
    try {
      entry.htmlCleanup?.()
    } catch {
      // ignore
    }
    entry.htmlCleanup = undefined
  }

  /** Force every shape to rebuild (theme fonts loaded, measurer changed). */
  invalidate() {
    for (const entry of this.entries.values()) {
      entry.record = null
      ;(entry as { node?: unknown }).node = undefined
    }
  }

  getShapeElement(id: string): SVGGElement | undefined {
    return this.entries.get(id)?.el
  }

  dispose() {
    for (const entry of this.entries.values()) this.disposeEntry(entry)
    this.entries.clear()
    this.svg.remove()
    this.html.remove()
  }
}

/**
 * Shape code mounts its own DOM into the HTML layer (an embed's iframe), and its URLs come from the document. Drop any frame,
 * link or form that points somewhere other than the web: `javascript:` and `data:` URLs would run with this page's origin.
 */
function stripUnsafeUrls(root: HTMLElement) {
  for (const el of Array.from(root.querySelectorAll('iframe,frame,embed,object,a,form,script'))) {
    // Blank the attribute and leave the element, so the shape's own cleanup still finds what it mounted.
    const attr = el.tagName === 'OBJECT' ? 'data' : el.tagName === 'A' ? 'href' : el.tagName === 'FORM' ? 'action' : 'src'
    const url = el.getAttribute(attr)
    if (url !== null && !isSafeUrl(url)) el.removeAttribute(attr)
    if (el.tagName === 'SCRIPT') el.removeAttribute('src')
  }
}

/** Make `parent`'s children exactly `wanted`, moving as little as possible. */
export function reconcile(parent: Element, wanted: Element[]) {
  let cursor: ChildNode | null = parent.firstChild
  for (const el of wanted) {
    if (el === cursor) {
      cursor = cursor.nextSibling
      continue
    }
    parent.insertBefore(el, cursor)
  }
  while (cursor) {
    const next: ChildNode | null = cursor.nextSibling
    parent.removeChild(cursor)
    cursor = next
  }
}
