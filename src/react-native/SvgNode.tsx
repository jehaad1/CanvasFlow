import { memo } from 'react'
import type { ReactElement } from 'react'
import { ClipPath, Defs, Ellipse, G, Image, Path, Pattern, Rect, Text as SvgText, TSpan } from 'react-native-svg'
import type { Paint, PatternFill, RenderNode, TextNode, Theme } from 'canvasflow'
import { clampPatternGap, isSafeHref, patternKind, textLayoutPositions, resolveColor } from 'canvasflow'

export interface NativePaintContext {
  theme: Theme
  font: (f: string) => string
  /** Collects pattern defs for the current tree. */
  patterns: Map<string, ReactElement>
  uid: () => string
}

/** A number for a native prop: documents are untrusted and react-native-svg fails (or draws nothing) on NaN and Infinity. */
const fin = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

const matrix = (m: { a: number; b: number; c: number; d: number; e: number; f: number }) => `matrix(${fin(m.a, 1)} ${fin(m.b)} ${fin(m.c)} ${fin(m.d, 1)} ${fin(m.e)} ${fin(m.f)})`

/** The `<Pattern>` for a pattern fill, built once per context (the id is part of the fill string, so equal fills share it). */
function patternDef(p: PatternFill, ctx: NativePaintContext): { id: string; def: ReactElement } {
  // Same rules as the DOM and string renderers: a plain positive gap (at most 512, else 8) and one of the three kinds, and the
  // id is keyed by what is drawn, so a document full of different junk values cannot grow the defs one pattern each.
  const gap = clampPatternGap(p.gap)
  const kind = patternKind(p.pattern)
  const color = resolveColor(ctx.theme, p.color)
  // Escape instead of strip: stripping would give `rgb(1,2,3)` and `rgb(12,3)` the same id.
  const id = `pat-${kind}-${gap}-${color.replace(/[^\w]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`
  let def = ctx.patterns.get(id)
  if (!def) {
    def = (
      <Pattern key={id} id={id} width={gap} height={gap} patternUnits="userSpaceOnUse" patternTransform={kind === 'dots' ? undefined : 'rotate(-45)'}>
        {kind === 'dots' ? (
          <Ellipse cx={gap / 2} cy={gap / 2} rx={1.3} ry={1.3} fill={color} />
        ) : kind === 'cross-hatch' ? (
          <Path d={`M0,0L0,${gap}M0,0L${gap},0`} stroke={color} strokeWidth={1.2} />
        ) : (
          <Path d={`M0,0L0,${gap}`} stroke={color} strokeWidth={1.4} />
        )}
      </Pattern>
    )
    ctx.patterns.set(id, def)
  }
  return { id, def }
}

function paint(p: Paint | undefined, ctx: NativePaintContext): string {
  if (p === undefined || p === null) return 'none'
  if (typeof p === 'string') return resolveColor(ctx.theme, p)
  return `url(#${patternDef(p, ctx).id})`
}

type Shaped = Extract<RenderNode, { type: 'path' | 'rect' | 'ellipse' }>

function stroke(n: Shaped, ctx: NativePaintContext) {
  const dash = Array.isArray(n.dash) ? n.dash.map((v) => fin(v)) : []
  return {
    fill: paint(n.fill, ctx),
    stroke: n.stroke && n.stroke !== 'none' ? resolveColor(ctx.theme, n.stroke) : undefined,
    strokeWidth: n.strokeWidth === undefined ? undefined : fin(n.strokeWidth, 1),
    strokeDasharray: dash.length ? dash : undefined,
    strokeLinecap: n.lineCap,
    strokeLinejoin: n.lineJoin,
    // react-native-svg has no blend modes: a multiply highlighter would cover what it marks, so it is drawn see-through instead.
    opacity: n.blend === 'multiply' ? Math.min(fin(n.opacity ?? 1, 1), 0.45) : n.opacity === undefined ? undefined : fin(n.opacity, 1),
    fillRule: n.fillRule,
  }
}

/**
 * Pattern fills reference a `<Pattern>` by id. It is declared right beside the shape that uses it: a list collected
 * while shapes render would be read by the parent before its memoized children had added to it, so a new hatched
 * shape would draw unfilled until something else re-rendered the canvas.
 */
function withPattern(n: Shaped, el: ReactElement, ctx: NativePaintContext, key: string): ReactElement {
  if (!n.fill || typeof n.fill === 'string') return el
  return (
    <G key={key}>
      <Defs>{patternDef(n.fill, ctx).def}</Defs>
      {el}
    </G>
  )
}

function text(n: TextNode, ctx: NativePaintContext, key: string) {
  const lines = Array.isArray(n.lines) ? n.lines : []
  const fontSize = fin(n.fontSize, 14)
  const { lineH, top, x, physical } = textLayoutPositions({ ...n, lines, fontSize })
  // react-native-svg has no `direction`, so the anchor is the physical side (the platform shapes right-to-left runs itself).
  const anchor = physical === 'center' ? 'middle' : physical === 'left' ? 'start' : 'end'
  return (
    <SvgText
      key={key}
      fontFamily={ctx.font(n.font)}
      fontSize={fontSize}
      fontWeight={n.fontWeight as never}
      textAnchor={anchor as 'start' | 'middle' | 'end'}
      fill={resolveColor(ctx.theme, n.fill)}
      opacity={n.opacity === undefined ? undefined : fin(n.opacity, 1)}
      stroke={n.halo ? resolveColor(ctx.theme, n.halo) : undefined}
      strokeWidth={n.halo ? fontSize * 0.28 : undefined}
      strokeLinejoin="round"
    >
      {lines.map((l, i) => (
        // Baseline from the line's middle (no dominant-baseline on all platforms).
        <TSpan key={i} x={fin(x)} y={fin(top + lineH * (i + 0.5) + fontSize * 0.34)}>
          {l || ' '}
        </TSpan>
      ))}
    </SvgText>
  )
}

export function renderNode(n: RenderNode | null | undefined, ctx: NativePaintContext, key = '0'): ReactElement | null {
  if (!n) return null
  switch (n.type) {
    case 'g': {
      let clipId: string | undefined
      let clip: ReactElement | null = null
      if (n.clip) {
        clipId = ctx.uid()
        clip = (
          <Defs key={`${key}-d`}>
            <ClipPath id={clipId}>
              <Path d={n.clip} />
            </ClipPath>
          </Defs>
        )
      }
      return (
        <G key={key} transform={n.transform ? matrix(n.transform) : undefined} opacity={n.opacity === undefined ? undefined : fin(n.opacity, 1)} clipPath={clipId ? `url(#${clipId})` : undefined}>
          {clip}
          {(Array.isArray(n.children) ? n.children : []).map((c, i) => renderNode(c, ctx, `${key}.${i}`))}
        </G>
      )
    }
    case 'path':
      return withPattern(n, <Path key={key} d={n.d} {...stroke(n, ctx)} />, ctx, key)
    case 'rect': {
      const r = fin(n.r)
      return withPattern(
        n,
        <Rect key={key} x={fin(n.x)} y={fin(n.y)} width={Math.max(0, fin(n.w))} height={Math.max(0, fin(n.h))} rx={r > 0 ? r : undefined} ry={r > 0 ? r : undefined} {...stroke(n, ctx)} />,
        ctx,
        key,
      )
    }
    case 'ellipse':
      return withPattern(n, <Ellipse key={key} cx={fin(n.cx)} cy={fin(n.cy)} rx={Math.max(0, fin(n.rx))} ry={Math.max(0, fin(n.ry))} {...stroke(n, ctx)} />, ctx, key)
    case 'text':
      return text(n, ctx, key)
    case 'image': {
      // The same gate as the SVG export: script-bearing schemes and non-image data URLs are never loaded.
      if (!isSafeHref(n.href)) return null
      const x = fin(n.x)
      const y = fin(n.y)
      const width = Math.max(0, fin(n.w))
      const height = Math.max(0, fin(n.h))
      const r = fin(n.r)
      const image = (clipPath?: string) => (
        <Image key={r > 0 ? undefined : key} href={{ uri: n.href }} x={x} y={y} width={width} height={height} preserveAspectRatio="none" opacity={n.opacity === undefined ? undefined : fin(n.opacity, 1)} clipPath={clipPath} />
      )
      if (!(r > 0)) return image()
      // Rounded corners: clip to a rounded rect, like the web renderer does.
      const clipId = ctx.uid()
      return (
        <G key={key}>
          <Defs>
            <ClipPath id={clipId}>
              <Rect x={x} y={y} width={width} height={height} rx={r} ry={r} />
            </ClipPath>
          </Defs>
          {image(`url(#${clipId})`)}
        </G>
      )
    }
    case 'html':
      // DOM-only content: hosts can overlay native views via `renderHtml`.
      return null
    default:
      // A node type this renderer does not know (a plugin or a newer document) is skipped, never a crash.
      return null
  }
}

export const NodeView = /* @__PURE__ */ memo(function NodeView({ node, ctx }: { node: RenderNode | null; ctx: NativePaintContext }) {
  return renderNode(node, ctx)
})
