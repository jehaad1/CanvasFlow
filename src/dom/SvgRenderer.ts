import type { Editor, HtmlNode, RenderNode, ShapeRecord } from '../core/index'
import { Box, Mat } from '../core/index'
import type { BuildContext } from './svg-dom'
import { buildNode, isSafeUrl, PatternRegistry, svgEl } from './svg-dom'

interface ShapeEntry {
  el: SVGGElement
  record: ShapeRecord | null
  key: string
  /** The render pass that last saw the shape in view. */
  pass: number
  /** What was last written to the element. */
  node?: RenderNode | null
  label?: string
  /** Clip paths the content put in `<defs>`. */
  clips: Element[]
  /** Container for frame children, and the path that clips it. */
  children?: SVGGElement
  clip?: SVGPathElement
  htmlNode?: HtmlNode | null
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
  private htmlCamera: HTMLDivElement
  private cameraKey = ''
  private cullMargin: number
  /** The shapes of the last pass in paint order, and the state they were drawn with. */
  private drawn: ShapeRecord[] = []
  private drawnWith = ''
  private pass = 0
  /** Whether elements have to be put in order: something was mounted, unmounted or moved in the stack. */
  private restack = false
  /** Whether the margin still misses shapes (see `render`), and the zoom of the last pass. */
  private late = false
  private zoom = 0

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
    this.htmlCamera = doc.createElement('div')
    this.htmlCamera.className = 'cf-html-camera'
    this.html.appendChild(this.htmlCamera)
    container.append(this.svg, this.html)
  }

  private uid = () => `${this.prefix}-${++this.uidCounter}`

  /**
   * Bring the page up to date. With `lazy`, what can be seen is mounted now and the margin around it as time allows: hardly any of it
   * in a frame that zooms, where the browser lays out every mounted text again, and otherwise for 4 ms or an eighth of what is
   * mounted, so a crowded page is done in a few frames too. True comes back while some of it is still missing, and the next call
   * goes on.
   */
  render(lazy = false): boolean {
    const e = this.editor
    const cam = e.camera
    const zooms = cam.z !== this.zoom
    this.zoom = cam.z
    const key = `${cam.x},${cam.y},${cam.z}`
    if (key !== this.cameraKey) {
      this.cameraKey = key
      this.camera.setAttribute('transform', `scale(${cam.z}) translate(${cam.x} ${cam.y})`)
      this.htmlCamera.style.transform = `scale(${cam.z}) translate(${cam.x}px, ${cam.y}px)`
    }
    const { editingId, erasingIds, direction } = e.state
    const view = e.getViewportPageBounds()
    const visible = e.getDrawnShapes(Box.expand(view, this.cullMargin / cam.z))
    // Records are immutable, so the same records drawn with the same state are already on screen: a camera move ends here.
    const last = this.drawn
    const state = `${direction}|${editingId}|${erasingIds}`
    let same = visible.length === last.length
    this.restack ||= !same
    for (let i = 0; i < last.length && !this.restack; i++) {
      const s = visible[i]!
      const was = last[i]!
      if (s === was) continue
      same = false
      this.restack = s.id !== was.id || s.parentId !== was.parentId
    }
    if (same && !this.restack && !this.late && state === this.drawnWith) return false
    this.drawn = visible
    this.drawnWith = state

    const pass = ++this.pass
    const erasing = new Set(erasingIds)
    const seen = Box.expand(view, 64 / cam.z)
    const start = performance.now()
    let shown = 0
    let extra = 0
    this.late = false
    // Build / update elements.
    for (const s of visible) {
      let entry = this.entries.get(s.id)
      if (lazy && !entry && !Box.collides(e.getShapeVisualPageBounds(s)!, seen) && ++extra > 20 && (zooms || (extra * 8 > this.entries.size && performance.now() - start > 4))) {
        this.late = true
        continue
      }
      shown++
      // Labels with no direction of their own follow the document's, so a flip re-renders them though no record changed.
      const isEditing = editingId === s.id
      const isErasing = erasing.has(s.id)
      const k = direction + (isEditing ? 1 : 0) + (isErasing ? 1 : 0)
      if (!entry) {
        const el = svgEl(this.svg.ownerDocument, 'g', { class: 'cf-shape', 'data-shape-id': s.id, 'data-shape-type': s.type })
        entry = { el, record: null, key: '', pass, clips: [] }
        this.entries.set(s.id, entry)
        this.restack = true
      }
      entry.pass = pass
      if (entry.record !== s || entry.key !== k) {
        try {
          this.updateEntry(entry, s, isEditing, isErasing)
        } catch {
          // Shape code (a plugin, a spec) threw: that one shape stays blank, the rest of the page and the overlay still paint.
          // `record` is already this version, so it is retried only when the shape changes.
          entry.record = s
          entry.el.replaceChildren()
        }
      }
      entry.key = k
    }

    // Unmount shapes that left the viewport or were deleted.
    if (this.entries.size > shown) {
      for (const [id, entry] of this.entries) {
        if (entry.pass === pass) continue
        this.disposeEntry(entry)
        this.entries.delete(id)
      }
    }

    // Order: page children in order; frame children go in the frame's clip group. Paint order lists a frame before what is in it,
    // and what sits in something that is not mounted (or is no frame) is not placed.
    if (!this.restack) return this.late
    this.restack = false
    const lists = new Map<string, Element[]>([[e.currentPageId, []]])
    for (const s of visible) {
      const entry = this.entries.get(s.id)
      if (!entry) continue
      const list = lists.get(s.parentId)
      list?.push(entry.el)
      if (!entry.children) continue
      list?.push(entry.children)
      lists.set(s.id, [])
    }
    for (const [id, list] of lists) reconcile(this.entries.get(id)?.children ?? this.shapesLayer, list)
    return this.late
  }

  private updateEntry(entry: ShapeEntry, s: ShapeRecord, isEditing: boolean, isErasing: boolean) {
    const e = this.editor
    const util = e.getShapeUtil(s)
    const prev = entry.record
    entry.record = s
    const el = entry.el
    const moved = !prev || prev.x !== s.x || prev.y !== s.y || prev.rotation !== s.rotation
    const transform = moved || util.isContainer(s) ? Mat.toCss(e.getShapePageTransform(s)) : ''
    if (moved) el.setAttribute('transform', transform)
    if (!prev || prev.opacity !== s.opacity) {
      if (s.opacity !== 1) el.setAttribute('opacity', String(s.opacity))
      else el.removeAttribute('opacity')
    }
    el.classList.toggle('cf-locked', s.locked)
    el.classList.toggle('cf-erasing', isErasing)
    const label = e.getShapeName(s.id)
    if (entry.label !== label) el.setAttribute('aria-label', (entry.label = label))

    // Contents only change when the record (not just position) changes.
    const node = e.getRenderNode(s, { isEditing })
    const contentChanged = !prev || prev.props !== s.props || prev.type !== s.type || entry.node !== node
    if (contentChanged) {
      this.dropClips(entry)
      el.replaceChildren()
      let htmlNode: HtmlNode | null = null
      const ctx: BuildContext = { doc: el.ownerDocument, patterns: this.patterns, uid: this.uid, defs: this.defs, onHtml: (n) => (htmlNode = n) }
      const before = this.defs.lastElementChild
      try {
        const built = buildNode(node, ctx)
        if (built) el.appendChild(built)
      } finally {
        // The clip paths are what was added to `<defs>` besides the shared patterns.
        for (let d = before ? before.nextElementSibling : this.defs.firstElementChild; d; d = d.nextElementSibling) if (d.tagName === 'clipPath') entry.clips.push(d)
      }
      entry.node = node
      this.updateHtml(entry, s, htmlNode, isEditing)
    } else this.updateHtml(entry, s, entry.htmlNode, isEditing)

    // Frames: a clipped container for children.
    if (util.isContainer(s)) {
      if (!entry.children) {
        const id = this.uid()
        const cp = svgEl(el.ownerDocument, 'clipPath', { id })
        entry.clip = svgEl(el.ownerDocument, 'path')
        cp.appendChild(entry.clip)
        this.defs.appendChild(cp)
        entry.children = svgEl(el.ownerDocument, 'g', { class: 'cf-frame-children', 'clip-path': `url(#${id})`, 'data-frame-id': s.id })
        this.restack = true
      }
      entry.clip!.setAttribute('d', util.getIndicatorPath(s) ?? '')
      entry.clip!.setAttribute('transform', transform)
    }
  }

  private dropClips(entry: ShapeEntry) {
    for (const c of entry.clips.splice(0)) c.remove()
  }

  private updateHtml(entry: ShapeEntry, s: ShapeRecord, node: HtmlNode | null | undefined, isEditing: boolean) {
    const was = entry.htmlNode
    const fresh = !node || !was || was.key !== node.key
    if (fresh) this.dropHtml(entry)
    entry.htmlNode = node
    if (!node) return
    const div = (entry.html ??= this.svg.ownerDocument.createElement('div'))
    if (fresh) {
      div.className = 'cf-html-shape'
      div.dataset.shapeId = s.id
    }
    div.style.width = `${node.w}px`
    div.style.height = `${node.h}px`
    if (fresh) {
      // Mount while detached and vet the URLs before the page sees them: a frame starts loading the moment it is attached.
      entry.htmlCleanup = node.mount(div)
      stripUnsafeUrls(div)
      this.htmlCamera.appendChild(div)
    }
    div.style.transform = Mat.toCss(Mat.multiply(this.editor.getShapePageTransform(s), Mat.translate(node.x, node.y)))
    div.style.opacity = String(s.opacity)
    div.classList.toggle('cf-interactive', isEditing)
  }

  private disposeEntry(entry: ShapeEntry) {
    this.dropClips(entry)
    entry.el.remove()
    entry.children?.remove()
    entry.clip?.parentElement?.remove()
    this.dropHtml(entry)
  }

  private dropHtml(entry: ShapeEntry) {
    try {
      entry.htmlCleanup?.()
    } catch {
      // A shape's cleanup is plugin code: if it throws, the rest of the teardown must still happen.
    }
    entry.html?.remove()
    entry.html = entry.htmlCleanup = undefined
  }

  /** Force every shape to rebuild (theme fonts loaded, measurer changed). */
  invalidate() {
    this.drawnWith = ''
    for (const entry of this.entries.values()) {
      entry.record = null
      entry.node = undefined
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
