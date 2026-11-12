import type { Editor } from '../editor/Editor'
import type { BoxLike } from '../math/box'
import { Box } from '../math/box'
import { Mat } from '../math/mat'
import type { ShapeRecord } from '../store/records'
import type { Theme } from '../theme'
import { darkTheme, lightTheme, resolveColor, resolveFont } from '../theme'
import { createSvgPaintContext, esc, nodeToSvg } from './svg'

export interface ExportOptions {
  /** Shape ids (default: selection, else the whole page). */
  ids?: string[]
  /** Space around the shapes in page units (default 32). Negative values count as 0; a value that is not a finite number falls back to 32. */
  padding?: number
  /** Output size relative to page units: it scales the SVG's `width` and `height`, not its `viewBox` (default 1). Zero, negative or non-finite values fall back to 1. */
  scale?: number
  /** Paint the theme's background behind the shapes (default true). `false` leaves it transparent. */
  background?: boolean
  /** Colors to resolve theme tokens with: `'light'`, `'dark'` or a custom theme (default: the editor's current theme). */
  theme?: 'light' | 'dark' | Theme
  /** Embed font-face CSS (e.g. hand font) into the SVG. */
  fontCss?: string
}

export interface ExportResult {
  svg: string
  /** Width of the SVG in pixels (the padded bounds times `scale`, rounded up). */
  width: number
  /** Height of the SVG in pixels. */
  height: number
  /** The padded page-space box that was exported. */
  bounds: BoxLike
}

/** Shapes to export, in paint order, including frame children. */
export function getExportShapes(editor: Editor, ids?: string[]): ShapeRecord[] {
  const all = editor.getCurrentPageRenderingShapes()
  const chosen = ids?.length ? ids : editor.getSelectedIds().length ? editor.getSelectedIds() : all.map((s) => s.id)
  const set = new Set<string>()
  for (const id of chosen) {
    set.add(id)
    for (const d of editor.getDescendants(id)) set.add(d.id)
  }
  return all.filter((s) => set.has(s.id) && !editor.isShapeHidden(s))
}

/** Standalone SVG markup for shapes (no DOM required, works in Node and workers). Returns null when there is nothing to export. */
export function exportToSvgString(editor: Editor, opts: ExportOptions = {}): ExportResult | null {
  const shapes = getExportShapes(editor, opts.ids)
  if (!shapes.length) return null
  const theme = typeof opts.theme === 'object' ? opts.theme : (opts.theme ?? editor.state.theme) === 'dark' ? darkTheme : lightTheme
  const bounds = Box.union(shapes.map((s) => editor.getShapeVisualPageBounds(s)!))!
  // Negative padding would crop the shapes (or invert the box); NaN or Infinity would write an invalid viewBox.
  const pad = typeof opts.padding === 'number' && Number.isFinite(opts.padding) ? Math.max(0, opts.padding) : 32
  const scale = typeof opts.scale === 'number' && Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1
  const box = Box.expand(bounds, pad)
  const ctx = createSvgPaintContext(
    (c) => resolveColor(theme, c),
    (f) => resolveFont(f),
    `cfx${Math.random().toString(36).slice(2, 7)}`,
  )
  const ids = new Set(shapes.map((s) => s.id))
  const body: string[] = []
  const renderShape = (s: ShapeRecord): string => {
    const util = editor.getShapeUtil(s)
    const shape = util.onExport ? util.onExport(s) : s
    const node = editor.getRenderNode(shape, { isExport: true, isEditing: false })
    const inner = nodeToSvg(node, ctx)
    const T = editor.getShapePageTransform(shape)
    const opacity = typeof shape.opacity === 'number' && Number.isFinite(shape.opacity) ? shape.opacity : 1
    const op = opacity !== 1 ? ` opacity="${opacity}"` : ''
    let children = ''
    if (util.isContainer(shape)) {
      const kids = editor.getSortedChildren(shape.id).filter((c) => ids.has(c.id))
      if (kids.length) {
        const clipId = ctx.uid()
        const path = util.getIndicatorPath(shape) ?? ''
        ctx.defs.push(`<clipPath id="${clipId}"><path d="${esc(path)}" transform="${Mat.toCss(T)}"/></clipPath>`)
        children = `<g clip-path="url(#${clipId})">${kids.map(renderShape).join('')}</g>`
      }
    }
    return `<g transform="${Mat.toCss(T)}"${op} data-shape-type="${esc(shape.type)}">${inner}</g>${children}`
  }
  for (const s of shapes) {
    if (s.parentId !== s.pageId && ids.has(s.parentId)) continue
    body.push(renderShape(s))
  }
  const w = Math.ceil(box.w * scale)
  const h = Math.ceil(box.h * scale)
  const bg = opts.background !== false ? `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="${esc(theme.background)}"/>` : ''
  // The CSS is the caller's, but as character data it can neither close the element it sits in nor add markup. A character XML cannot carry
  // (a stray NUL out of a binary font file) would make the whole image unparseable, so those are dropped like in `esc`.
  const style = opts.fontCss ? `<style><![CDATA[${opts.fontCss.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/\]\]>/g, ']]]]><![CDATA[>')}]]></style>` : ''
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">` +
    `<defs>${style}${ctx.defs.join('')}</defs>${bg}${body.join('')}</svg>`
  return { svg, width: w, height: h, bounds: box }
}
