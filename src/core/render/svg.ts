import type { Paint, RenderNode, TextNode } from './nodes'
import { isSafeHref } from './nodes'
import { Mat } from '../math/mat'
import type { MatLike } from '../math/mat'
import { detectDirection } from '../text'

export interface SvgPaintContext {
  /** Color value → CSS color (token resolution). */
  color: (c: string) => string
  /** Font value → CSS font-family. */
  font: (f: string) => string
  /** Register a pattern fill; returns the paint url. */
  pattern: (p: Extract<Paint, object>) => string
  /** Unique id generator for clip paths. */
  uid: () => string
  defs: string[]
}

/** Characters XML 1.0 cannot carry at all (one stray control character makes the whole file unparseable). */
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g

/** Escape text or an attribute value (double-quoted) for SVG/XML. */
export function esc(s: string): string {
  s = String(s)
  // Path data, colors and most labels need nothing: one look instead of five passes.
  return UNSAFE.test(s) ? s.replace(XML_INVALID, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : s
}

const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff&<>"]/

/** A number for an attribute: documents are untrusted, so a corrupt record can never put markup in one. */
function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** A corner radius for an attribute: SVG rejects a negative `rx` (the whole element disappears). */
function radius(v: unknown): number {
  return Math.max(0, num(v))
}

function paintValue(p: Paint | undefined, ctx: SvgPaintContext): string {
  if (p === undefined || p === null) return 'none'
  if (typeof p === 'string') return ctx.color(p)
  return ctx.pattern(p)
}

function strokeAttrs(n: { stroke?: string; strokeWidth?: number; dash?: number[]; lineCap?: string; lineJoin?: string; opacity?: number; fillRule?: string; blend?: string; fill?: Paint }, ctx: SvgPaintContext): string {
  let a = ` fill="${esc(paintValue(n.fill, ctx))}"`
  if (n.stroke && n.stroke !== 'none') {
    a += ` stroke="${esc(ctx.color(n.stroke))}" stroke-width="${num(n.strokeWidth, 1)}"`
    if (n.dash) a += ` stroke-dasharray="${n.dash.map((v) => num(v)).join(' ')}"`
    if (n.lineCap) a += ` stroke-linecap="${esc(n.lineCap)}"`
    if (n.lineJoin) a += ` stroke-linejoin="${esc(n.lineJoin)}"`
  }
  if (n.opacity !== undefined && num(n.opacity, 1) !== 1) a += ` opacity="${num(n.opacity, 1)}"`
  if (n.fillRule) a += ` fill-rule="${esc(n.fillRule)}"`
  if (n.blend === 'multiply') a += ` style="mix-blend-mode:multiply"`
  return a
}

export function textLayoutPositions(n: TextNode) {
  const lineH = n.fontSize * n.lineHeight
  const total = n.lines.length * lineH
  const top = n.verticalAlign === 'start' ? n.y : n.verticalAlign === 'end' ? n.y + n.h - total : n.y + (n.h - total) / 2
  const dir = n.dir === 'rtl' || (n.dir !== 'ltr' && detectDirection(n.lines.join(' ')) === 'rtl') ? 'rtl' : 'ltr'
  const physical = n.align === 'middle' ? 'center' : (n.align === 'start') === (dir === 'ltr') ? 'left' : 'right'
  const x = physical === 'left' ? n.x : physical === 'right' ? n.x + n.w : n.x + n.w / 2
  const anchor = physical === 'center' ? 'middle' : (physical === 'left') === (dir === 'ltr') ? 'start' : 'end'
  return { lineH, top, x, anchor, dir, physical }
}

function textToSvg(n: TextNode, ctx: SvgPaintContext): string {
  const { lineH, top, x, anchor, dir } = textLayoutPositions(n)
  const family = esc(ctx.font(n.font))
  // The optical size the text was measured at, whatever size the image is shown at (see the DOM renderer).
  let attrs = ` font-family="${family}" font-size="${num(n.fontSize)}" style="font-variation-settings:'opsz' ${num(n.fontSize)}" text-anchor="${anchor}" dominant-baseline="central" fill="${esc(ctx.color(n.fill))}"`
  // Always explicit: an SVG text inherits `direction` from the page around it, and a left-to-right label must not flip in a right-to-left page.
  attrs += ` direction="${dir}"`
  if (n.fontWeight) attrs += ` font-weight="${esc(String(n.fontWeight))}"`
  if (n.opacity !== undefined && num(n.opacity, 1) !== 1) attrs += ` opacity="${num(n.opacity, 1)}"`
  if (n.halo) attrs += ` stroke="${esc(ctx.color(n.halo))}" stroke-width="${num(n.fontSize) * 0.28}" stroke-linejoin="round" paint-order="stroke"`
  const spans = n.lines
    .map((l, i) => `<tspan x="${round(x)}" y="${round(top + lineH * (i + 0.5))}">${esc(l) || ' '}</tspan>`)
    .join('')
  return `<text xml:space="preserve"${attrs}>${spans}</text>`
}

// A corrupt record can hold NaN or Infinity; an attribute with those is invalid SVG, so they draw at 0.
const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0)

export function nodeToSvg(node: RenderNode | null | undefined, ctx: SvgPaintContext): string {
  if (!node) return ''
  switch (node.type) {
    case 'g': {
      let attrs = ''
      if (node.transform) attrs += ` transform="${Mat.toCss(node.transform)}"`
      if (node.opacity !== undefined && num(node.opacity, 1) !== 1) attrs += ` opacity="${num(node.opacity, 1)}"`
      let clip = ''
      if (node.clip) {
        const id = ctx.uid()
        ctx.defs.push(`<clipPath id="${id}"><path d="${esc(node.clip)}"/></clipPath>`)
        clip = ` clip-path="url(#${id})"`
      }
      return `<g${attrs}${clip}>${node.children.map((c) => nodeToSvg(c, ctx)).join('')}</g>`
    }
    case 'path':
      return `<path d="${esc(node.d)}"${strokeAttrs(node, ctx)}/>`
    case 'rect':
      return `<rect x="${round(node.x)}" y="${round(node.y)}" width="${round(Math.max(0, node.w))}" height="${round(Math.max(0, node.h))}"${radius(node.r) ? ` rx="${radius(node.r)}"` : ''}${strokeAttrs(node, ctx)}/>`
    case 'ellipse':
      return `<ellipse cx="${round(node.cx)}" cy="${round(node.cy)}" rx="${round(node.rx)}" ry="${round(node.ry)}"${strokeAttrs(node, ctx)}/>`
    case 'text':
      return textToSvg(node, ctx)
    case 'image': {
      if (!isSafeHref(node.href)) return ''
      let clip = ''
      if (node.r) {
        const id = ctx.uid()
        ctx.defs.push(`<clipPath id="${id}"><rect x="${round(node.x)}" y="${round(node.y)}" width="${round(Math.max(0, node.w))}" height="${round(Math.max(0, node.h))}" rx="${radius(node.r)}"/></clipPath>`)
        clip = ` clip-path="url(#${id})"`
      }
      return `<image href="${esc(node.href)}" x="${round(node.x)}" y="${round(node.y)}" width="${round(node.w)}" height="${round(node.h)}" preserveAspectRatio="none"${clip}${node.opacity !== undefined ? ` opacity="${num(node.opacity, 1)}"` : ''}/>`
    }
    case 'html':
      return ''
  }
}

/** The gap of a pattern fill as it is drawn: a plain positive number, 8 when it is missing or unusable, at most 512. */
export function clampPatternGap(gap: unknown): number {
  const n = Number(gap ?? 8)
  return Number.isFinite(n) && n > 0 ? Math.min(n, 512) : 8
}

/** The pattern kind as it is drawn: anything unknown is hachure (what every renderer falls back to). */
export function patternKind(pattern: unknown): 'hachure' | 'cross-hatch' | 'dots' {
  return pattern === 'dots' || pattern === 'cross-hatch' ? pattern : 'hachure'
}

/** Pattern definitions for hatch fills (shared between string export and the DOM renderer). */
export function patternDef(id: string, p: Extract<Paint, object>, color: string): string {
  const gap = Math.min(1000, Math.max(1, num(p.gap, 8)))
  const c = esc(color)
  if (p.pattern === 'dots')
    return `<pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse"><circle cx="${gap / 2}" cy="${gap / 2}" r="1.3" fill="${c}"/></pattern>`
  const lines =
    p.pattern === 'cross-hatch'
      ? `<path d="M0,0L0,${gap}M0,0L${gap},0" stroke="${c}" stroke-width="1.2"/>`
      : `<path d="M0,0L0,${gap}" stroke="${c}" stroke-width="1.4"/>`
  return `<pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">${lines}</pattern>`
}

export function createSvgPaintContext(color: (c: string) => string, font: (f: string) => string, prefix = 'cf'): SvgPaintContext {
  let n = 0
  const patterns = new Map<string, string>()
  const ctx: SvgPaintContext = {
    color,
    font,
    defs: [],
    uid: () => `${prefix}-${++n}`,
    pattern: (p) => {
      // Keyed by what is drawn (the clamped gap, the resolved color), so a document full of different junk values cannot
      // grow the defs one pattern each.
      const css = color(p.color)
      const key = `${patternKind(p.pattern)}:${css}:${clampPatternGap(p.gap)}`
      let id = patterns.get(key)
      if (!id) {
        id = `${prefix}-p${patterns.size + 1}`
        patterns.set(key, id)
        ctx.defs.push(patternDef(id, { ...p, gap: clampPatternGap(p.gap) }, css))
      }
      return `url(#${id})`
    },
  }
  return ctx
}

export function transformAttr(m: MatLike): string {
  return Mat.toCss(m)
}
