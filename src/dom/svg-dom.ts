import type { Paint, RenderNode, TextNode } from '../core/index'
import { clampPatternGap, colorToCss, fontToCss, Mat, patternDef, textLayoutPositions } from '../core/index'

export const SVG_NS = 'http://www.w3.org/2000/svg'

export function svgEl<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag)
  for (const k in attrs) el.setAttribute(k, String(attrs[k]))
  return el
}

/**
 * Whether a URL taken from a document may be handed to the browser. Frames, links and forms (`media` off) only get
 * relative paths, `http(s)` and `about:blank`. Image sources (`media` on) cannot run script, so they also accept app
 * schemes (`blob:`, `file:`, `asset:`…) and `data:image/`; `javascript:`, `vbscript:` and other data URLs are refused.
 */
export function isSafeUrl(url: string, media = false): boolean {
  if (typeof url !== 'string') return false
  // Browsers ignore tabs, newlines and spaces inside a scheme (`java\nscript:`), so do the same before judging it.
  const u = url.replace(/[\u0000-\u0020]/g, '')
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u)?.[1]?.toLowerCase()
  if (!scheme) return true
  if (scheme === 'http' || scheme === 'https') return true
  if (!media) return u.toLowerCase() === 'about:blank'
  if (scheme === 'javascript' || scheme === 'vbscript') return false
  return scheme !== 'data' || /^data:image\//i.test(u)
}

/** Lazily-created pattern fills (hachure, cross-hatch, dots) per color, shared by all shapes. */
export class PatternRegistry {
  private ids = new Map<string, string>()
  constructor(
    private defs: SVGDefsElement,
    private prefix: string,
  ) {}

  url(p: Extract<Paint, object>): string {
    // The gap is interpolated into markup: only ever a plain positive number. Keyed by what is drawn (the clamped gap and the
    // resolved color), so a document full of different junk values cannot grow the defs one pattern each.
    const gap = clampPatternGap(p.gap)
    const css = colorToCss(p.color)
    const key = `${p.pattern}-${css}-${gap}`
    let id = this.ids.get(key)
    if (!id) {
      id = `${this.prefix}-pat-${this.ids.size + 1}`
      this.ids.set(key, id)
      const tmp = this.defs.ownerDocument.createElementNS(SVG_NS, 'svg')
      tmp.innerHTML = patternDef(id, { ...p, gap }, css)
      const pat = tmp.firstElementChild
      if (pat) this.defs.appendChild(pat)
    }
    return `url(#${id})`
  }
}

export interface BuildContext {
  doc: Document
  patterns: PatternRegistry
  uid: () => string
  defs: SVGDefsElement
  /** html nodes are collected and mounted by the host in its HTML layer. */
  onHtml?: (node: Extract<RenderNode, { type: 'html' }>) => void
}

function paint(p: Paint | undefined, ctx: BuildContext): string {
  if (p === undefined || p === null) return 'none'
  if (typeof p === 'string') return colorToCss(p)
  return ctx.patterns.url(p)
}

function applyStroke(el: SVGElement, n: Extract<RenderNode, { type: 'path' | 'rect' | 'ellipse' }>, ctx: BuildContext) {
  const st = (el as SVGElement & { style: CSSStyleDeclaration }).style
  st.setProperty('fill', paint(n.fill, ctx))
  if (n.stroke && n.stroke !== 'none') {
    st.setProperty('stroke', colorToCss(n.stroke))
    el.setAttribute('stroke-width', String(n.strokeWidth ?? 1))
    if (n.dash) el.setAttribute('stroke-dasharray', n.dash.join(' '))
    if (n.lineCap) el.setAttribute('stroke-linecap', n.lineCap)
    if (n.lineJoin) el.setAttribute('stroke-linejoin', n.lineJoin)
  } else st.setProperty('stroke', 'none')
  if (n.opacity !== undefined && n.opacity !== 1) el.setAttribute('opacity', String(n.opacity))
  if (n.fillRule) el.setAttribute('fill-rule', n.fillRule)
  if (n.blend === 'multiply') st.setProperty('mix-blend-mode', 'multiply')
  if (n.className) el.setAttribute('class', n.className)
}

function buildText(n: TextNode, ctx: BuildContext): SVGTextElement {
  const { lineH, top, x, anchor, dir } = textLayoutPositions(n)
  const t = svgEl(ctx.doc, 'text', {
    'font-size': n.fontSize,
    'text-anchor': anchor,
    'dominant-baseline': 'central',
  })
  t.setAttribute('xml:space', 'preserve')
  const st = t.style
  st.setProperty('font-family', fontToCss(n.font))
  st.setProperty('fill', colorToCss(n.fill))
  st.setProperty('white-space', 'pre')
  // The optical size the text was measured at (a canvas at the unzoomed size): a variable font with an `opsz` axis (the macOS
  // system font) would otherwise be drawn tighter at the zoomed size in some browsers (Firefox) than it was laid out.
  st.setProperty('font-variation-settings', `'opsz' ${n.fontSize}`)
  t.setAttribute('direction', dir)
  if (n.fontWeight) t.setAttribute('font-weight', String(n.fontWeight))
  if (n.opacity !== undefined && n.opacity !== 1) t.setAttribute('opacity', String(n.opacity))
  if (n.halo) {
    st.setProperty('stroke', colorToCss(n.halo))
    t.setAttribute('stroke-width', String(n.fontSize * 0.28))
    t.setAttribute('stroke-linejoin', 'round')
    t.setAttribute('paint-order', 'stroke')
  }
  if (n.className) t.setAttribute('class', n.className)
  n.lines.forEach((line, i) => {
    const span = svgEl(ctx.doc, 'tspan', { x: Math.round(x * 100) / 100, y: Math.round((top + lineH * (i + 0.5)) * 100) / 100 })
    span.textContent = line || ' '
    t.appendChild(span)
  })
  return t
}

/** Turn a render node into real SVG elements. */
export function buildNode(n: RenderNode | null | undefined, ctx: BuildContext): SVGElement | null {
  if (!n) return null
  switch (n.type) {
    case 'g': {
      const g = svgEl(ctx.doc, 'g')
      if (n.transform) g.setAttribute('transform', Mat.toCss(n.transform))
      if (n.opacity !== undefined && n.opacity !== 1) g.setAttribute('opacity', String(n.opacity))
      if (n.className) g.setAttribute('class', n.className)
      if (n.clip) {
        const id = ctx.uid()
        const cp = svgEl(ctx.doc, 'clipPath', { id })
        cp.appendChild(svgEl(ctx.doc, 'path', { d: n.clip }))
        ctx.defs.appendChild(cp)
        g.setAttribute('clip-path', `url(#${id})`)
      }
      for (const c of n.children) {
        const el = buildNode(c, ctx)
        if (el) g.appendChild(el)
      }
      return g
    }
    case 'path': {
      const el = svgEl(ctx.doc, 'path', { d: n.d })
      applyStroke(el, n, ctx)
      return el
    }
    case 'rect': {
      const el = svgEl(ctx.doc, 'rect', { x: n.x, y: n.y, width: Math.max(0, n.w), height: Math.max(0, n.h) })
      if (n.r) el.setAttribute('rx', String(n.r))
      applyStroke(el, n, ctx)
      return el
    }
    case 'ellipse': {
      const el = svgEl(ctx.doc, 'ellipse', { cx: n.cx, cy: n.cy, rx: n.rx, ry: n.ry })
      applyStroke(el, n, ctx)
      return el
    }
    case 'text':
      return buildText(n, ctx)
    case 'image': {
      const el = svgEl(ctx.doc, 'image', { x: n.x, y: n.y, width: n.w, height: n.h, preserveAspectRatio: 'none' })
      el.setAttribute('href', typeof n.href === 'string' && isSafeUrl(n.href, true) ? n.href : '')
      el.setAttribute('decoding', 'async')
      if (n.opacity !== undefined) el.setAttribute('opacity', String(n.opacity))
      if (n.r) {
        const id = ctx.uid()
        const cp = svgEl(ctx.doc, 'clipPath', { id })
        cp.appendChild(svgEl(ctx.doc, 'rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: n.r }))
        ctx.defs.appendChild(cp)
        el.setAttribute('clip-path', `url(#${id})`)
      }
      return el
    }
    case 'html':
      ctx.onHtml?.(n)
      return null
  }
}

/** Every <clipPath> created for a node subtree (to clean up on rebuild). */
export function collectClipIds(el: Element): string[] {
  const out: string[] = []
  const walk = (e: Element) => {
    const c = e.getAttribute('clip-path')
    const m = c && /url\(#([^)]+)\)/.exec(c)
    if (m) out.push(m[1]!)
    for (const ch of Array.from(e.children)) walk(ch)
  }
  walk(el)
  return out
}
