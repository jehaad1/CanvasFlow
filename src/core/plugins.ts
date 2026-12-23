import type { Editor } from './editor/Editor'
import type { CanvasFlowContent } from './editor/content'
import { isCanvasFlowContent } from './editor/content'
import type { VecLike } from './math/vec'
import { Box } from './math/box'
import type { MatLike } from './math/mat'
import { Mat } from './math/mat'
import type { RenderNode } from './render/nodes'
import type { ShapeSpec, ShapeSpecPath } from './shapes/SpecShape'
import { specAssetId, validateShapeSpec } from './shapes/SpecShape'
import { flattenPath, parsePath, serializePath, transformPath } from './geometry/svgPath'
import { ellipsePath } from './geometry/path'
import { createBoxTool } from './tools/CreationTools'
import type { StateNodeConstructor } from './editor/StateNode'
import { Emitter } from './utils/emitter'

/** A reusable piece of content (template, sticker set, diagram kit). */
export interface LibraryItem {
  id: string
  name: string
  content: CanvasFlowContent
  tags?: string[]
}

/**
 * A marketplace plugin. Pure data: shapes are SVG-path specs, library items are document content,
 * so installing something from a stranger can never run code.
 */
export interface PluginManifest {
  /** Reverse-DNS-ish id: "acme.network-icons". */
  id: string
  name: string
  /** Semver. */
  version: string
  author?: string
  description?: string
  /** Toolbar/catalog icon (single path in a 24×24 box). */
  icon?: string
  shapes?: ShapeSpec[]
  library?: LibraryItem[]
}

export interface ManifestValidation {
  ok: boolean
  errors: string[]
}

/** 2-80 characters in total (the first plus 1-79 more), the same rule shape spec ids follow. */
const ID = /^[a-z0-9][a-z0-9._-]{1,79}$/i
const SEMVER = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/

export function validatePluginManifest(m: unknown, limits = { maxShapes: 500, maxLibrary: 200, maxBytes: 5_000_000 }): ManifestValidation {
  const errors: string[] = []
  const x = m as PluginManifest
  if (!x || typeof x !== 'object') return { ok: false, errors: ['manifest must be an object'] }
  // Size first: never walk an enormous document.
  try {
    if (JSON.stringify(x).length > limits.maxBytes) return { ok: false, errors: [`manifest exceeds ${Math.round(limits.maxBytes / 1e6)} MB`] }
  } catch {
    return { ok: false, errors: ['manifest must be JSON-serializable'] }
  }
  if (typeof x.id !== 'string' || !ID.test(x.id)) errors.push('id must be 2-80 chars: letters, digits, . _ -')
  if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 80) errors.push('name must be 1-80 chars')
  if (typeof x.version !== 'string' || !SEMVER.test(x.version)) errors.push('version must be semver (1.2.3)')
  if (x.author !== undefined && (typeof x.author !== 'string' || x.author.length > 200)) errors.push('author max 200 chars')
  if (x.description !== undefined && (typeof x.description !== 'string' || x.description.length > 2000)) errors.push('description max 2000 chars')
  if (x.icon !== undefined) {
    try {
      if (typeof x.icon !== 'string') throw new Error('must be an SVG path string')
      parsePath(x.icon)
    } catch (e) {
      errors.push(`icon: ${(e as Error).message}`)
    }
  }
  if (x.shapes !== undefined && (!Array.isArray(x.shapes) || x.shapes.length > limits.maxShapes)) errors.push(`shapes must be an array (max ${limits.maxShapes})`)
  const ids = new Set<string>()
  if (Array.isArray(x.shapes)) {
    for (const [i, s] of x.shapes.slice(0, limits.maxShapes).entries()) {
      const r = validateShapeSpec(s)
      if (!r.ok) errors.push(...r.errors.map((e) => `shapes[${i}]: ${e}`))
      else if (ids.has(s.id)) errors.push(`shapes[${i}]: duplicate id ${s.id}`)
      else ids.add(s.id)
    }
  }
  if (x.library !== undefined && (!Array.isArray(x.library) || x.library.length > limits.maxLibrary)) errors.push(`library must be an array (max ${limits.maxLibrary})`)
  const itemIds = new Set<string>()
  if (Array.isArray(x.library)) {
    for (const [i, it] of x.library.slice(0, limits.maxLibrary).entries()) {
      if (typeof it?.id !== 'string' || !ID.test(it.id)) errors.push(`library[${i}].id invalid`)
      else if (itemIds.has(it.id)) errors.push(`library[${i}]: duplicate id ${it.id}`)
      else itemIds.add(it.id)
      if (typeof it?.name !== 'string' || !it.name.trim()) errors.push(`library[${i}].name required`)
      if (!isCanvasFlowContent(it?.content)) errors.push(`library[${i}].content must be CanvasFlow content`)
      else errors.push(...validateLibraryAssets(it.content.assets).map((e) => `library[${i}]: ${e}`))
    }
  }
  return { ok: !errors.length, errors }
}

/** Asset sources must be https or a data image; embedded shape specs get the same checks as plugin shapes. */
function validateLibraryAssets(assets: unknown): string[] {
  if (assets === undefined) return []
  if (!Array.isArray(assets)) return ['assets must be an array']
  const errors: string[] = []
  for (const a of assets as (CanvasFlowContent['assets'][number] | null)[]) {
    if (!a || typeof a !== 'object' || !a.props || typeof a.props !== 'object') {
      errors.push('asset malformed')
      continue
    }
    const src = a.props.src
    if (src && (typeof src !== 'string' || !/^(https:|data:image\/(png|jpe?g|gif|webp|svg\+xml);)/i.test(src))) errors.push('asset sources must be https or data:image')
    if (a.type === 'shape') {
      const r = validateShapeSpec(a.props.data)
      if (!r.ok) errors.push(...r.errors.map((e) => `asset spec: ${e}`))
    }
  }
  return errors
}

// ---------------------------------------------------------------------------------------------
// Catalog: everything installed (shapes, library items), with change events for UIs.

export interface CatalogEntry {
  pluginId: string
  spec: ShapeSpec
}

export class Catalog {
  readonly plugins = new Map<string, PluginManifest>()
  readonly shapes = new Map<string, CatalogEntry>()
  readonly library = new Map<string, LibraryItem & { pluginId: string }>()
  private emitter = new Emitter<{ change: undefined }>()

  onChange(fn: () => void) {
    return this.emitter.on('change', fn)
  }

  add(m: PluginManifest) {
    this.remove(m.id, false)
    this.plugins.set(m.id, m)
    for (const s of m.shapes ?? []) this.shapes.set(s.id, { pluginId: m.id, spec: s })
    for (const it of m.library ?? []) this.library.set(`${m.id}/${it.id}`, { ...it, pluginId: m.id })
    this.emitter.emit('change', undefined)
  }

  /**
   * Shapes are keyed by spec id, so two plugins can provide the same one; the most recently installed
   * wins. Removing a plugin therefore hands each shape it owned to the next newest plugin still
   * installed that provides it, and only drops the id when nobody does. (Library keys carry the plugin
   * id, so they cannot collide.)
   */
  remove(pluginId: string, emit = true) {
    const m = this.plugins.get(pluginId)
    if (!m) return
    this.plugins.delete(pluginId)
    for (const [k, e] of this.shapes) {
      if (e.pluginId !== pluginId) continue
      this.shapes.delete(k)
      const next = this.provider(k)
      if (next) this.shapes.set(k, next)
    }
    for (const [k, e] of this.library) if (e.pluginId === pluginId) this.library.delete(k)
    if (emit) this.emitter.emit('change', undefined)
  }

  /** Newest installed plugin that still provides this spec id. */
  providerOf(specId: string): string | undefined {
    return this.provider(specId)?.pluginId
  }

  private provider(specId: string): CatalogEntry | undefined {
    let found: CatalogEntry | undefined
    for (const p of this.plugins.values()) {
      const spec = p.shapes?.find((s) => s.id === specId)
      if (spec) found = { pluginId: p.id, spec }
    }
    return found
  }

  search(q: string): CatalogEntry[] {
    const t = q.trim().toLowerCase()
    return [...this.shapes.values()].filter((e) => !t || e.spec.name.toLowerCase().includes(t) || e.spec.tags?.some((x) => x.toLowerCase().includes(t)))
  }
}

const catalogs = new WeakMap<Editor, Catalog>()
const installs = new WeakMap<Editor, Map<string, () => void>>()
/** Creation tools each installed plugin registered, so a shared tool id survives one plugin leaving. */
const toolOwners = new WeakMap<Editor, Map<string, Map<string, StateNodeConstructor>>>()

export function getCatalog(editor: Editor): Catalog {
  let c = catalogs.get(editor)
  if (!c) catalogs.set(editor, (c = new Catalog()))
  return c
}

/** Make sure the document carries the spec (so collaborators and exports can render it). */
export function ensureSpecAsset(editor: Editor, spec: ShapeSpec): string {
  const id = specAssetId(spec)
  if (!editor.store.has(id)) {
    editor.createAsset({ id, type: 'shape', props: { src: '', w: spec.viewBox[2], h: spec.viewBox[3], mimeType: 'application/vnd.canvasflow.shape+json', name: spec.name, data: spec as never } })
  }
  return id
}

/** The size a catalog shape is created at. */
const sizeOf = (spec: ShapeSpec) => spec.defaultSize ?? { w: 120, h: (120 * spec.viewBox[3]) / spec.viewBox[2] }

/** Tool id for a catalog shape (dots are reserved for state paths). */
export function specToolId(specId: string) {
  return `spec:${specId.replace(/\./g, '/')}`
}

/**
 * Install a manifest: validates it, adds shapes/library to the catalog and registers a creation
 * tool per shape (`spec:<id>`). Returns an uninstall function. Shapes already on the canvas keep
 * rendering after uninstall (their spec lives in the document).
 */
export function installPlugin(editor: Editor, manifest: PluginManifest): () => void {
  const v = validatePluginManifest(manifest)
  if (!v.ok) throw new Error(`[canvasflow] invalid plugin "${(manifest as { id?: string })?.id}": ${v.errors.slice(0, 5).join('; ')}`)
  const catalog = getCatalog(editor)
  let active = installs.get(editor)
  if (!active) installs.set(editor, (active = new Map()))
  // Reinstalling an id replaces the earlier install (its tools included); its stale uninstaller then does nothing.
  active.get(manifest.id)?.()
  let owners = toolOwners.get(editor)
  if (!owners) toolOwners.set(editor, (owners = new Map()))
  const mine = new Map<string, StateNodeConstructor>()
  owners.set(manifest.id, mine)
  const remove = () => {
    owners.delete(manifest.id)
    for (const id of mine.keys()) {
      // Another installed plugin may provide the same shape (same tool id): give the tool to the newest one.
      let heir: StateNodeConstructor | undefined
      for (const t of owners.values()) heir = t.get(id) ?? heir
      if (heir) {
        if (!(editor.root.children?.[id] instanceof heir)) editor.registerTool(heir)
      }
      else editor.unregisterTool(id)
    }
    catalog.remove(manifest.id)
  }
  catalog.add(manifest)
  try {
    for (const spec of manifest.shapes ?? []) {
      const size = sizeOf(spec)
      const Tool = createBoxTool({
        id: specToolId(spec.id),
        shapeType: 'spec',
        defaultSize: [size.w, size.h],
        getProps: (e) => ({ specId: ensureSpecAsset(e, spec) }),
      })
      editor.registerTool(Tool)
      mine.set(Tool.id, Tool)
    }
  } catch (err) {
    // Never leave a half-installed plugin behind.
    remove()
    throw err
  }
  const uninstall = () => {
    if (active.get(manifest.id) !== uninstall) return
    active.delete(manifest.id)
    remove()
    editor.emit('plugins', { uninstalled: manifest.id })
  }
  active.set(manifest.id, uninstall)
  editor.emit('plugins', { installed: manifest.id })
  return uninstall
}

/** Drop a catalog shape centered at a page point (drag from a library panel). */
export function placeSpec(editor: Editor, specId: string, point: VecLike, size?: { w: number; h: number }): string | null {
  const entry = getCatalog(editor).shapes.get(specId)
  // A view-only editor creates nothing (and the spec asset must not be written either); the contract is `null`, not `undefined`.
  if (!entry || editor.isReadonly) return null
  const spec = entry.spec
  const s = size ?? sizeOf(spec)
  return editor.batch(
    () => {
      const assetId = ensureSpecAsset(editor, spec)
      const id = editor.createShape({ type: 'spec', x: point.x - s.w / 2, y: point.y - s.h / 2, props: { specId: assetId, w: s.w, h: s.h } }, { select: true })
      editor.updateFrameMembership([id])
      return id
    },
    { label: 'insert shape' },
  )
}

/** Insert a library item centered at a page point. */
export function placeLibraryItem(editor: Editor, key: string, point?: VecLike): string[] {
  const item = getCatalog(editor).library.get(key)
  if (!item) return []
  return editor.putContent(item.content, point ? { point } : {})
}

// ---------------------------------------------------------------------------------------------
// Turn selected shapes into a reusable, publishable shape spec.

function applyMatrixToPath(d: string, m: MatLike): string {
  // General affine (rotation/skew): flatten curves for exactness.
  const out: string[] = []
  for (const poly of flattenPath(parsePath(d))) {
    const pts = Mat.applyToPoints(m, poly.points)
    out.push(`M${pts.map((p) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`).join('L')}${poly.closed ? 'Z' : ''}`)
  }
  return out.join('')
}

function isAxisAligned(m: MatLike) {
  return Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9
}

function transformD(d: string, m: MatLike): string {
  if (!isAxisAligned(m)) return applyMatrixToPath(d, m)
  // Keep curves for translate+scale. `transformPath` also keeps arcs right under a mirror (the sweep flips) and a rotated arc.
  return serializePath(transformPath(parsePath(d), m.a, m.d, m.e, m.f))
}

export interface CreateSpecOptions {
  id: string
  name: string
  version?: number
  /** Map the dominant stroke color to the shape's color style (recolorable). */
  bindColors?: boolean
  tags?: string[]
  author?: string
}

/** Convert shapes (paths, rects, ellipses; text is skipped) into a ShapeSpec. */
export function createSpecFromShapes(editor: Editor, ids: string[], opts: CreateSpecOptions): ShapeSpec {
  const shapes = ids.map((id) => editor.getShape(id)).filter(Boolean) as NonNullable<ReturnType<Editor['getShape']>>[]
  const bounds = Box.union(shapes.map((s) => editor.getShapeVisualPageBounds(s)!))
  if (!bounds) throw new Error('nothing to convert')
  const paths: ShapeSpecPath[] = []
  const colorCount = new Map<string, number>()
  const visit = (node: RenderNode | null, m: MatLike) => {
    if (!node) return
    switch (node.type) {
      case 'g':
        for (const c of node.children) visit(c, node.transform ? Mat.multiply(m, node.transform) : m)
        return
      case 'path':
      case 'rect':
      case 'ellipse': {
        const d =
          node.type === 'path'
            ? node.d
            : node.type === 'rect'
              ? `M${node.x},${node.y}L${node.x + node.w},${node.y}L${node.x + node.w},${node.y + node.h}L${node.x},${node.y + node.h}Z`
              : ellipsePath(node.rx * 2, node.ry * 2, node.cx - node.rx, node.cy - node.ry)
        const fill = typeof node.fill === 'string' ? node.fill : node.fill ? node.fill.color : 'none'
        if (node.stroke && node.stroke !== 'none') colorCount.set(node.stroke, (colorCount.get(node.stroke) ?? 0) + 1)
        paths.push({
          d: transformD(d, Mat.compose(Mat.translate(-bounds.x, -bounds.y), m)),
          fill: fill === 'none' || !fill ? 'none' : fill,
          stroke: node.stroke && node.stroke !== 'none' ? node.stroke : 'none',
          strokeWidth: node.strokeWidth ?? 0,
          opacity: node.opacity,
        })
        return
      }
      default:
        return
    }
  }
  for (const s of shapes) visit(editor.getRenderNode(s, { isExport: true }), editor.getShapePageTransform(s))
  if (opts.bindColors) {
    const dominant = [...colorCount].sort((a, b) => b[1] - a[1])[0]?.[0]
    for (const p of paths) {
      if (dominant && p.stroke === dominant) p.stroke = 'style'
      if (dominant && p.fill === dominant) p.fill = 'stroke'
    }
  }
  const spec: ShapeSpec = {
    id: opts.id,
    version: opts.version ?? 1,
    name: opts.name,
    viewBox: [0, 0, Math.max(1, Math.round(bounds.w * 100) / 100), Math.max(1, Math.round(bounds.h * 100) / 100)],
    paths: paths.slice(0, 200),
    defaultSize: { w: bounds.w, h: bounds.h },
    tags: opts.tags,
    author: opts.author,
  }
  const v = validateShapeSpec(spec)
  if (!v.ok) throw new Error(v.errors.join('; '))
  return spec
}
