import type { Editor, ExportOptions } from '../core/index'
import { exportToSvgString } from '../core/index'
import { downloadBlob, loadImage, readAsDataUrl, safeFileName } from './external'
import { isSafeUrl } from './svg-dom'

export interface PngOptions extends ExportOptions {
  /** Pixel density on top of `scale` (default: the device's, at most 2). Zero, negative or non-finite values fall back to the default. */
  pixelRatio?: number
  /** Cap the output at this many pixels (default 16M; at most 268M and 16384 px a side, the browser's canvas limits). A bigger image is shrunk to fit, keeping its aspect ratio. */
  maxPixels?: number
  /**
   * Embed the page's own web fonts into the picture (default true). A PNG is drawn from SVG markup, which cannot load a font, so
   * text would come out in a fallback face. The `@font-face` rules of the document's style sheets whose family the export uses are
   * read, their font files fetched (bounded: size, count and time) and embedded as `data:` URLs; a font that cannot be read (no CORS,
   * no network) stays a fallback. Ignored when `fontCss` is given: that is then the whole story. `false` skips the work.
   */
  inlineFonts?: boolean
}

export function exportSvg(editor: Editor, opts: ExportOptions = {}): string | null {
  return exportToSvgString(editor, opts)?.svg ?? null
}

/** Browsers refuse canvases past roughly this edge length or area (Chrome 16384 and 268M, Safari 4096 on old iOS). */
const MAX_SIDE = 16_384
const MAX_AREA = 268_435_456

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

/** Pixel size for the PNG: the requested density, shrunk (aspect kept) to fit `maxPixels` and the canvas limits. */
export function pngSize(width: number, height: number, pixelRatio: number | undefined, maxPixels?: number): { w: number; h: number } {
  const dpr = positive(pixelRatio) ? pixelRatio : Math.min(2, globalThis.devicePixelRatio || 1)
  const w = positive(width) ? width * dpr : 1
  const h = positive(height) ? height * dpr : 1
  const max = Math.min(positive(maxPixels) ? maxPixels : 16_000_000, MAX_AREA)
  const k = Math.min(1, Math.sqrt(max / (w * h)), MAX_SIDE / w, MAX_SIDE / h)
  const fit = (n: number) => Math.min(MAX_SIDE, Math.max(1, k < 1 ? Math.floor(n * k) : Math.round(n)))
  return { w: fit(w), h: fit(h) }
}

/** An image read for the export is capped like one added to the board. */
const EXPORT_IMAGE_BYTES_MAX = 25 * 1024 * 1024
/** All the pictures of one export together, and how long reading them may take. */
const EXPORT_IMAGES_TOTAL_MAX = 96 * 1024 * 1024
const EXPORT_IMAGES_TIMEOUT = 15_000
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')

/** What the finished pictures (or fonts) of one export leave for the others, and the bodies still coming in. */
interface Room {
  left: number
  open: Set<{ size: number }>
}

/**
 * The body of a response, given up on as soon as it passes `max` or what `room` has left: a server that does not name the length may
 * never stop sending. Only a finished body takes room, so one that is refused costs no other its place. What the unfinished ones hold
 * together is bounded by waiting, not by refusing: past the limit only the biggest reads on, until it is done or too big.
 */
async function readBody(res: Response, max: number, room: Room, signal?: AbortSignal): Promise<Blob | null> {
  const fits = (n: number) => n <= max && n <= room.left
  const declared = Number(res.headers?.get('content-length'))
  if (declared && !fits(declared)) return null
  const reader = res.body?.getReader?.()
  let blob: Blob
  if (!reader) blob = await res.blob()
  else {
    const me = { size: 0 }
    const parts: BlobPart[] = []
    const mustWait = () => {
      let held = 0
      let top: typeof me | undefined
      for (const b of room.open) {
        held += b.size
        if (!top || b.size > top.size) top = b
      }
      return held > EXPORT_IMAGES_TOTAL_MAX && top !== me && !signal?.aborted
    }
    room.open.add(me)
    try {
      for (;;) {
        while (mustWait()) await new Promise((r) => setTimeout(r, 10))
        const { done, value } = await reader.read()
        if (done) break
        parts.push(value as BlobPart)
        me.size += value.byteLength
        if (!fits(me.size)) {
          reader.cancel().catch(() => {})
          return null
        }
      }
    } finally {
      room.open.delete(me)
    }
    blob = new Blob(parts, { type: res.headers.get('content-type') ?? '' })
  }
  if (!fits(blob.size)) return null
  room.left -= blob.size
  return blob
}

/** A signal that aborts after `ms`, or when `end` is called because whatever is still loading is of no use any more. */
function deadline(ms: number) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : undefined
  const timer = setTimeout(() => ctl?.abort(), ms)
  const signal = ctl?.signal
  return {
    signal,
    passed: new Promise<void>((resolve) => signal?.addEventListener?.('abort', () => resolve())),
    end() {
      clearTimeout(timer)
      ctl?.abort()
    },
  }
}

export interface InlineImagesOptions {
  /** Give up on the pictures still loading after this long (default 15 000 ms); the ones read by then are kept. */
  timeoutMs?: number
  /** Stop embedding past this much in all (default 96 MB). */
  maxTotalBytes?: number
}

/**
 * A picture drawn from SVG markup cannot load anything: an image that lives at a URL (an uploaded asset, a `blob:` URL) would
 * come out as a blank box in the PNG. The ones that are not embedded already are read here and embedded as data URLs.
 * An image that cannot be read (no network, no CORS) stays as it was. The URLs come from the document, so a server can be slow,
 * endless or lie about its type: the wait is bounded (a picture still loading is left as it was), so is the size, and the data URL
 * is rebuilt from a checked type and base64 text only (a `Content-Type` can hold quotes and brackets that would end the attribute).
 */
export async function inlineImages(svg: string, options: InlineImagesOptions = {}): Promise<string> {
  const hrefs = new Set<string>()
  for (const m of svg.matchAll(/<image href="([^"]*)"/g)) if (m[1] && !/^data:/i.test(m[1]) && isSafeUrl(unesc(m[1]), true)) hrefs.add(m[1])
  if (!hrefs.size || typeof fetch !== 'function') return svg
  const read = new Map<string, string>()
  const room: Room = { left: options.maxTotalBytes ?? EXPORT_IMAGES_TOTAL_MAX, open: new Set() }
  const { signal, passed, end } = deadline(options.timeoutMs ?? EXPORT_IMAGES_TIMEOUT)
  try {
    await Promise.race([
      Promise.all(
        Array.from(hrefs, async (attr) => {
          try {
            const res = await fetch(unesc(attr), { signal })
            if (!res.ok) return
            const blob = await readBody(res, EXPORT_IMAGE_BYTES_MAX, room, signal)
            if (!blob) return
            // A server that does not name the type (a storage bucket) still sends an image: the browser sniffs the bytes.
            const named = blob.type.split(';')[0]!.trim().toLowerCase()
            const type = /^image\/[a-z0-9.+-]+$/.test(named) ? named : 'image/png'
            const url = await readAsDataUrl(new Blob([blob], { type }))
            const data = url.slice(url.indexOf(',') + 1)
            if (/^data:image\//i.test(url) && /^[A-Za-z0-9+/]*={0,2}$/.test(data)) read.set(attr, `data:${type};base64,${data}`)
          } catch {
            // Left as it was.
          }
        }),
      ),
      passed,
    ])
  } finally {
    end()
  }
  return svg.replace(/<image href="([^"]*)"/g, (whole, attr: string) => (read.has(attr) ? `<image href="${read.get(attr)}"` : whole))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Web fonts

export interface InlineFontsOptions {
  /** The document whose style sheets are read (default: the page). */
  doc?: Document
  /** Give up on the files still loading after this long (default 4000 ms); what was read by then is kept. */
  timeoutMs?: number
  /** A font file bigger than this is left out (default 3 MB). */
  maxFontBytes?: number
  /** Stop adding font files past this much in all (default 10 MB). */
  maxTotalBytes?: number
  /** At most this many `@font-face` rules are embedded (default 24). */
  maxFaces?: number
}

interface FaceDecl {
  get(name: string): string
  base: string
}

const FONT_MIME: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', truetype: 'font/ttf', opentype: 'font/otf' }
/** Smaller is better: the browser itself would take the first format it supports; this takes the one that is smallest to embed. */
const FONT_RANK = ['woff2', 'woff', 'truetype', 'opentype']
const FACE_DESCRIPTORS = ['font-style', 'font-weight', 'font-stretch', 'unicode-range', 'font-variation-settings', 'font-feature-settings', 'size-adjust', 'ascent-override', 'descent-override', 'line-gap-override']

const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/s, '$2').trim()
const cssValue = (s: string) => s.replace(/[{};<>\\]/g, '').trim()

/** The font families an SVG draws with (lower case). */
function familiesIn(svg: string): Set<string> {
  const out = new Set<string>()
  for (const m of svg.matchAll(/font-family="([^"]*)"/g)) for (const f of unesc(m[1]!).split(',')) if (f.trim()) out.add(unquote(f).toLowerCase())
  return out
}

/** Every code point of the text an SVG draws. */
function textIn(svg: string): Set<number> {
  const out = new Set<number>()
  for (const m of svg.matchAll(/>([^<>]+)</g)) for (const ch of unesc(m[1]!)) out.add(ch.codePointAt(0)!)
  return out
}

/** Whether a face's `unicode-range` covers any of the code points (no range: all of them). */
function coversText(range: string, points: Set<number>): boolean {
  if (!range.trim()) return true
  for (const part of range.split(',')) {
    const m = /^\s*u\+([0-9a-f?]+)(?:-([0-9a-f]+))?\s*$/i.exec(part)
    if (!m) continue
    const lo = parseInt(m[1]!.replace(/\?/g, '0'), 16)
    const hi = m[2] ? parseInt(m[2], 16) : m[1]!.includes('?') ? parseInt(m[1]!.replace(/\?/g, 'f'), 16) : lo
    for (const p of points) if (p >= lo && p <= hi) return true
  }
  return false
}

/** The `@font-face` rules of a document's style sheets, however nested; a sheet the page may not read is fetched when it is CORS-enabled. */
async function collectFaces(doc: Document, signal?: AbortSignal): Promise<FaceDecl[]> {
  const faces: FaceDecl[] = []
  const win = doc.defaultView
  const seen = new Set<unknown>()
  const walk = (rules: CSSRuleList, base: string) => {
    for (const rule of Array.from(rules)) {
      const r = rule as CSSRule & { style?: CSSStyleDeclaration; cssRules?: CSSRuleList; styleSheet?: CSSStyleSheet | null; media?: MediaList }
      if (r.type === 5 && r.style) {
        const style = r.style
        faces.push({ get: (n) => style.getPropertyValue(n), base })
      } else if (r.type === 3 && r.styleSheet) {
        sheet(r.styleSheet)
      } else if (r.cssRules) {
        // Rules for a medium that does not apply (print) are not the screen's.
        if (r.media && r.media.mediaText && win?.matchMedia && !win.matchMedia(r.media.mediaText).matches) continue
        walk(r.cssRules, base)
      }
    }
  }
  const pending: Promise<void>[] = []
  const sheet = (sh: CSSStyleSheet) => {
    if (seen.has(sh)) return
    seen.add(sh)
    const base = sh.href || doc.baseURI
    let rules: CSSRuleList | null = null
    try {
      rules = sh.cssRules
    } catch {
      // A cross-origin sheet without CORS: the page cannot read its rules, but a fetch can when the server allows it (a font host does).
    }
    if (rules) return walk(rules, base)
    if (sh.href && typeof fetch === 'function') pending.push(readRemoteSheet(sh.href, signal).then((list) => void faces.push(...list)))
  }
  for (const sh of Array.from(doc.styleSheets)) sheet(sh)
  await Promise.all(pending)
  return faces
}

/** `@font-face` blocks out of CSS text (a sheet whose rules cannot be read). */
async function readRemoteSheet(href: string, signal?: AbortSignal): Promise<FaceDecl[]> {
  try {
    const res = await fetch(href, { signal })
    if (!res.ok) return []
    const text = await res.text()
    if (text.length > 1_000_000) return []
    const out: FaceDecl[] = []
    for (const block of text.matchAll(/@font-face\s*\{((?:[^{}"']|"[^"]*"|'[^']*')*)\}/gi)) {
      const decls = new Map<string, string>()
      // A `;` inside a url(data:...;base64,...) or a quoted string does not end a declaration.
      for (const d of block[1]!.matchAll(/([a-z-]+)\s*:\s*((?:[^;"'()]|"[^"]*"|'[^']*'|\([^)]*\))*)/gi)) decls.set(d[1]!.toLowerCase(), d[2]!.trim())
      out.push({ get: (n) => decls.get(n) ?? '', base: href })
    }
    return out
  } catch {
    return []
  }
}

/** The usable sources of a `src` descriptor, best first. */
function sourcesOf(src: string, base: string): { url: string; format: string }[] {
  const out: { url: string; format: string; order: number }[] = []
  for (const m of src.matchAll(/url\(\s*("[^"]*"|'[^']*'|[^)]*?)\s*\)(?:\s*format\(\s*("[^"]*"|'[^']*'|[^)]*?)\s*\))?/gi)) {
    let url: string
    try {
      url = /^data:/i.test(unquote(m[1]!)) ? unquote(m[1]!) : new URL(unquote(m[1]!), base).href
    } catch {
      continue
    }
    if (!/^(https?|blob|data):/i.test(url)) continue
    let format = m[2] ? unquote(m[2]).toLowerCase() : ''
    if (!format) format = /\.woff2(\?|#|$)/i.test(url) ? 'woff2' : /\.woff(\?|#|$)/i.test(url) ? 'woff' : /\.ttf(\?|#|$)/i.test(url) ? 'truetype' : /\.otf(\?|#|$)/i.test(url) ? 'opentype' : ''
    format = format.replace(/-variations$/, '')
    // Old formats the engines no longer take inside an image are no use.
    if (format && !FONT_RANK.includes(format)) continue
    out.push({ url, format, order: out.length })
  }
  return out.sort((a, b) => (FONT_RANK.indexOf(a.format) + 1 || 9) - (FONT_RANK.indexOf(b.format) + 1 || 9) || a.order - b.order)
}

/**
 * A picture drawn from SVG markup cannot load a font either: text in a web font would come out in a fallback face. This reads
 * the document's `@font-face` rules for the families the SVG uses (and, by `unicode-range`, only the subsets its text needs),
 * fetches the font files and embeds them as `data:` URLs in a `<style>` element. Best effort and bounded: a file that cannot
 * be read (no CORS), is too big, or arrives too late is left out and its text keeps the fallback.
 */
export async function inlineFonts(svg: string, options: InlineFontsOptions = {}): Promise<string> {
  const doc = options.doc ?? (typeof document === 'undefined' ? undefined : document)
  if (!doc?.styleSheets?.length || !svg.includes('<defs>')) return svg
  const families = familiesIn(svg)
  if (!families.size) return svg
  const points = textIn(svg)
  const maxFont = options.maxFontBytes ?? 3 * 1024 * 1024
  const room: Room = { left: options.maxTotalBytes ?? 10 * 1024 * 1024, open: new Set() }
  const maxFaces = options.maxFaces ?? 24
  const { signal, passed, end } = deadline(options.timeoutMs ?? 4000)
  const done: { order: number; css: string }[] = []
  try {
    let wanted: FaceDecl[] = []
    const gather = collectFaces(doc, signal).then((all) => {
      wanted = all.filter((f) => families.has(unquote(f.get('font-family')).toLowerCase()) && coversText(f.get('unicode-range'), points)).slice(0, maxFaces)
    })
    await Promise.race([gather, passed])
    const files = new Map<string, Promise<string | null>>()
    const load = (url: string, format: string): Promise<string | null> => {
      let p = files.get(url)
      if (!p) {
        p = (async () => {
          try {
            const mime = FONT_MIME[format] ?? 'font/woff2'
            // A data URL out of a style sheet goes into markup: base64 text only, nothing that could end the rule or the CDATA.
            if (/^data:/i.test(url)) return url.length <= maxFont * 1.4 && /^data:[a-z0-9/+.-]*(;[a-z0-9=.-]+)*;base64,[A-Za-z0-9+/=]*$/i.test(url) ? url : null
            const res = await fetch(url, { signal })
            if (!res.ok) return null
            const blob = await readBody(res, maxFont, room, signal)
            if (!blob) return null
            const data = await readAsDataUrl(new Blob([blob], { type: mime }))
            return `data:${mime};base64,${data.slice(data.indexOf(',') + 1)}`
          } catch {
            return null
          }
        })()
        files.set(url, p)
      }
      return p
    }
    const work = wanted.map(async (face, order) => {
      for (const src of sourcesOf(face.get('src'), face.base).slice(0, 2)) {
        const data = await load(src.url, src.format)
        if (!data) continue
        const parts = [`font-family:"${cssValue(unquote(face.get('font-family'))).replace(/"/g, '')}"`, `src:url(${data})${src.format ? ` format("${src.format}")` : ''}`]
        for (const d of FACE_DESCRIPTORS) {
          const v = cssValue(face.get(d))
          if (v) parts.push(`${d}:${v}`)
        }
        done.push({ order, css: `@font-face{${parts.join(';')}}` })
        return
      }
    })
    await Promise.race([Promise.all(work), passed])
  } catch {
    // Best effort: what was read stays.
  } finally {
    end()
  }
  if (!done.length) return svg
  const css = done.sort((a, b) => a.order - b.order).map((d) => d.css).join('')
  return svg.replace('<defs>', () => `<defs><style><![CDATA[${css}]]></style>`)
}

export async function exportPng(editor: Editor, opts: PngOptions = {}): Promise<Blob | null> {
  const r = exportToSvgString(editor, opts)
  if (!r) return null
  r.svg = await inlineImages(r.svg)
  // A host that passes its own `fontCss` has said how fonts get there.
  if (opts.inlineFonts !== false && !opts.fontCss) r.svg = await inlineFonts(r.svg)
  const { w, h } = pngSize(r.width, r.height, opts.pixelRatio, opts.maxPixels)
  const url = URL.createObjectURL(new Blob([r.svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = await loadImage(url)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    // Without a 2D context (or past the browser's canvas limit) there is nothing to draw into: no image, not a blank one.
    if (!ctx || canvas.width !== w || canvas.height !== h) return null
    ctx.drawImage(img, 0, 0, w, h)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function downloadPng(editor: Editor, opts: PngOptions = {}) {
  const blob = await exportPng(editor, opts)
  if (!blob) return false
  downloadBlob(blob, `${safeFileName(editor.getDocument().name)}.png`)
  return true
}

export function downloadSvg(editor: Editor, opts: ExportOptions = {}) {
  const svg = exportSvg(editor, opts)
  if (!svg) return false
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${safeFileName(editor.getDocument().name)}.svg`)
  return true
}

/** Copy as PNG (falls back to SVG text where image clipboard isn't allowed). */
export async function copyAsPng(editor: Editor, opts: PngOptions = {}): Promise<boolean> {
  const CI = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
  const clipboard = globalThis.navigator?.clipboard as Clipboard | undefined
  if (CI && clipboard?.write) {
    try {
      // Pass a promise so Safari keeps the user gesture.
      await clipboard.write([new CI({ 'image/png': exportPng(editor, opts).then((b) => b ?? new Blob()) })])
      return true
    } catch {
      // fall through
    }
  }
  return copyAsSvg(editor, opts)
}

export async function copyAsSvg(editor: Editor, opts: ExportOptions = {}): Promise<boolean> {
  const svg = exportSvg(editor, opts)
  if (!svg) return false
  try {
    await globalThis.navigator.clipboard.writeText(svg)
    return true
  } catch {
    return false
  }
}
