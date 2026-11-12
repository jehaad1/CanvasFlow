import type { CanvasFlowContent, Editor, VecLike } from '../core/index'
import { createId, parseContent, parseFile, placeLibraryItem, placeSpec, serializeContent, toFile } from '../core/index'

const IMAGE_MAX = 2048
/** Files bigger than this are refused before they are read into memory (a base64 copy would be a third bigger still). */
const IMAGE_BYTES_MAX = 25 * 1024 * 1024
const DOC_BYTES_MAX = 50 * 1024 * 1024
const megabytes = (n: number) => `${Math.round(n / (1024 * 1024))} MB`
const MIME = 'application/x-canvasflow'
/** Drag a catalog shape/library item from your UI with this type: `{ kind: 'spec' | 'library', id }`. */
export const DRAG_MIME = 'application/x-canvasflow-item'

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image failed to load'))
    img.src = src
  })
}

/** The bytes of a base64 `data:` URL as a Blob, without `fetch` (a page's `connect-src` can refuse data URLs). */
function dataUrlToBlob(url: string): Blob {
  const comma = url.indexOf(',')
  const type = /^data:([^;,]*)/i.exec(url)?.[1] || 'application/octet-stream'
  const bin = atob(url.slice(comma + 1))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

/** Downscale huge images so documents stay small and fast. `blob` is the picture as it will be stored. */
async function normalizeImage(file: Blob): Promise<{ src: string; w: number; h: number; mimeType: string; blob: Blob }> {
  const src = await readAsDataUrl(file)
  const mimeType = file.type || 'image/png'
  if (mimeType === 'image/svg+xml' || mimeType === 'image/gif') {
    const img = await loadImage(src)
    return { src, w: img.naturalWidth || 300, h: img.naturalHeight || 200, mimeType, blob: file }
  }
  const img = await loadImage(src)
  let w = img.naturalWidth
  let h = img.naturalHeight
  if (Math.max(w, h) <= IMAGE_MAX) return { src, w, h, mimeType, blob: file }
  const k = IMAGE_MAX / Math.max(w, h)
  w = Math.round(w * k)
  h = Math.round(h * k)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
  const type = mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const small = canvas.toDataURL(type, 0.9)
  return { src: small, w, h, mimeType: type, blob: dataUrlToBlob(small) }
}

/** Add image files as image shapes centered at a page point (fanned out when several). */
export async function insertImageFiles(editor: Editor, files: File[], point?: VecLike): Promise<string[]> {
  const images = files.filter((f) => f.type.startsWith('image/'))
  if (!images.length || editor.isReadonly) return []
  const vp = editor.getViewportPageBounds()
  const at = point ?? { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }
  const ids: string[] = []
  const loaded = await Promise.all(
    images.map(async (f) => {
      try {
        if (f.size > IMAGE_BYTES_MAX) throw new Error(`Images can be up to ${megabytes(IMAGE_BYTES_MAX)}.`)
        const r = await normalizeImage(f)
        let uploaded: string | undefined
        if (editor.assets) {
          // Upload the (downscaled) image; the document only keeps its URL.
          uploaded = (await editor.assets.upload(r.blob, { name: f.name, mimeType: r.mimeType, w: r.w, h: r.h })).src
        }
        return { src: r.src, w: r.w, h: r.h, mimeType: r.mimeType, name: f.name, uploaded }
      } catch (err) {
        editor.emit('toast', { message: `Couldn’t add “${f.name}”. ${(err as Error)?.message ?? ''}`.trim(), kind: 'error' })
        return null
      }
    }),
  )
  if (!loaded.some(Boolean)) return []
  editor.batch(
    () => {
      let offset = 0
      for (const img of loaded) {
        if (!img) continue
        const assetId = editor.createAsset({ type: 'image', props: { src: img.uploaded ?? img.src, w: img.w, h: img.h, mimeType: img.mimeType, name: img.name } })
        // Fit into a comfortable on-screen size.
        const maxW = Math.min(640, vp.w * 0.6)
        const k = Math.min(1, maxW / img.w, (vp.h * 0.6) / img.h)
        const w = img.w * k
        const h = img.h * k
        ids.push(editor.createShape({ type: 'image', x: at.x - w / 2 + offset, y: at.y - h / 2 + offset, props: { assetId, w, h } }))
        offset += 24
      }
      // Dropping into the frame under the images is part of the same undo step.
      editor.updateFrameMembership(ids)
    },
    { label: 'insert image' },
  )
  editor.setSelectedIds(ids)
  if (editor.state.toolId !== 'select') editor.setTool('select')
  return ids
}

const URL_RE = /^https?:\/\/\S+$/i
// Matched against host + path of the parsed URL, so a link that merely mentions one of these in its query does not count.
const EMBEDDABLE = /^(?:[\w-]+\.)*(?:youtube\.com\/watch|youtu\.be\/|vimeo\.com\/\d|figma\.com\/(?:file|design|proto)|codesandbox\.io|loom\.com\/share|google\.com\/maps)/i

function isEmbeddable(url: string): boolean {
  try {
    const u = new URL(url)
    return EMBEDDABLE.test(u.host + u.pathname)
  } catch {
    return false
  }
}

/** Paste plain text / URLs / SVG markup / CanvasFlow content. */
export async function insertText(editor: Editor, text: string, point?: VecLike): Promise<string[]> {
  if (editor.isReadonly) return []
  const trimmed = text.trim()
  if (!trimmed) return []
  const content = parseContent(trimmed)
  if (content) return editor.putContent(content, point ? { point } : {})
  const vp = editor.getViewportPageBounds()
  const at = point ?? { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }
  if (/^<svg[\s>]/i.test(trimmed)) {
    const blob = new Blob([trimmed], { type: 'image/svg+xml' })
    return insertImageFiles(editor, [new File([blob], 'pasted.svg', { type: 'image/svg+xml' })], at)
  }
  if (URL_RE.test(trimmed) && isEmbeddable(trimmed) && editor.hasShapeUtil('embed')) {
    const id = editor.createShape({ type: 'embed', x: at.x - 280, y: at.y - 158, props: { url: trimmed } }, { select: true })
    return [id]
  }
  // Created, then centered on the point once its size is known: one undo step.
  const id = editor.batch(
    () => {
      const created = editor.createShape({ type: 'text', x: at.x, y: at.y, props: { text: trimmed.replace(/\r\n/g, '\n'), autoSize: true } }, { select: true })
      const b = editor.getShapePageBounds(created)
      if (b) editor.updateShape({ id: created, x: at.x - b.w / 2, y: at.y - b.h / 2 })
      return created
    },
    { label: 'paste text' },
  )
  return [id]
}

/** Write content to a DataTransfer (copy/cut events). */
export function writeContentToDataTransfer(dt: DataTransfer, content: CanvasFlowContent) {
  const json = serializeContent(content)
  dt.setData('text/plain', json)
  try {
    dt.setData(MIME, json)
  } catch {
    // Some browsers reject custom types.
  }
}

const BLOCK_TAGS = 'address,article,aside,blockquote,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tr,ul'

/** The text of an inert HTML document, with a line break where a line break, paragraph or other block ended (`textContent` alone glues them together). */
function htmlToText(parsed: Document): string {
  parsed.querySelectorAll('br').forEach((n) => n.replaceWith('\n'))
  // Inner blocks first, so a block that already ends in a break (its last child was a block) does not get a second one.
  for (const n of Array.from(parsed.querySelectorAll(BLOCK_TAGS)).reverse()) if (!(n.textContent ?? '').endsWith('\n')) n.append('\n')
  return parsed.body?.textContent ?? ''
}

/** Read whatever is on a DataTransfer and insert it. */
export async function insertDataTransfer(editor: Editor, dt: DataTransfer, point?: VecLike): Promise<string[]> {
  const item = dt.getData(DRAG_MIME)
  if (item) {
    try {
      const { kind, id } = JSON.parse(item) as { kind: 'spec' | 'library'; id: string }
      const vp = editor.getViewportPageBounds()
      const at = point ?? { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }
      if (kind === 'spec') {
        const shapeId = placeSpec(editor, id, at)
        return shapeId ? [shapeId] : []
      }
      return placeLibraryItem(editor, id, at)
    } catch {
      return []
    }
  }
  const files = Array.from(dt.files ?? [])
  if (files.length) {
    const docs = files.filter((f) => /\.(canvasflow|json)$/i.test(f.name) || f.type === 'application/json')
    const images = files.filter((f) => f.type.startsWith('image/'))
    const out: string[] = []
    // Anything else would vanish silently: say so once per drop, naming the first file.
    const unsupported = files.filter((f) => !docs.includes(f) && !images.includes(f))
    if (unsupported.length) {
      const more = unsupported.length > 1 ? ` and ${unsupported.length - 1} more` : ''
      editor.emit('toast', { message: `Can’t open ${unsupported[0]!.name}${more}: only images and CanvasFlow files`, kind: 'error' })
    }
    for (const d of docs) {
      let snap: ReturnType<typeof parseFile> = null
      try {
        if (d.size <= DOC_BYTES_MAX) snap = parseFile(await d.text())
      } catch {
        // Unreadable: reported below.
      }
      if (!snap) editor.emit('toast', { message: `“${d.name}” isn’t a CanvasFlow file`, kind: 'error' })
      else {
        // Insert the first page's shapes (non-destructive, undoable).
        // The file is untrusted: `records` may be missing, and an entry may be null.
        const records = (Array.isArray(snap.records) ? snap.records : []).filter((r) => !!r && typeof r === 'object')
        const tmp = records.filter((r) => r.typeName === 'shape' || r.typeName === 'binding' || r.typeName === 'asset')
        const firstPage = records.find((r) => r.typeName === 'page')
        const shapes = tmp.filter((r) => r.typeName === 'shape' && (r as { pageId?: string }).pageId === firstPage?.id)
        const ids = new Set(shapes.map((s) => s.id))
        out.push(
          ...editor.putContent(
            {
              kind: 'canvasflow/content',
              version: 1,
              shapes: shapes as never,
              bindings: tmp.filter((r) => r.typeName === 'binding' && ids.has((r as { fromId: string }).fromId)) as never,
              assets: tmp.filter((r) => r.typeName === 'asset') as never,
            },
            point ? { point } : {},
          ),
        )
      }
    }
    if (images.length) out.push(...(await insertImageFiles(editor, images, point)))
    return out
  }
  const custom = dt.getData(MIME)
  if (custom) return insertText(editor, custom, point)
  const html = dt.getData('text/html')
  const text = dt.getData('text/plain')
  if (!text && html) {
    // Parse in an inert document: `innerHTML` on any element of this page would start loading `<img onerror>` and the like.
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    parsed.querySelectorAll('script,style,template').forEach((n) => n.remove())
    return insertText(editor, htmlToText(parsed), point)
  }
  return insertText(editor, text, point)
}

/** Async clipboard read (menu "Paste"); falls back to the internal clipboard. */
export async function pasteFromSystemClipboard(editor: Editor, point?: VecLike): Promise<string[]> {
  const nav = navigator as Navigator & { clipboard?: Clipboard }
  try {
    if (nav.clipboard?.read) {
      const items = await nav.clipboard.read()
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith('image/'))
        if (imageType) {
          const blob = await item.getType(imageType)
          return insertImageFiles(editor, [new File([blob], 'pasted', { type: imageType })], point)
        }
        if (item.types.includes('text/plain')) {
          const text = await (await item.getType('text/plain')).text()
          return insertText(editor, text, point)
        }
      }
    } else if (nav.clipboard?.readText) {
      return insertText(editor, await nav.clipboard.readText(), point)
    }
  } catch {
    // Permission denied: use the in-app clipboard.
  }
  return editor.paste(editor.clipboard, point)
}

export async function writeSystemClipboard(content: CanvasFlowContent) {
  try {
    await navigator.clipboard?.writeText(serializeContent(content))
  } catch {
    // The internal clipboard still works.
  }
}

// ---------------------------------------------------------------------------------------------
// Files

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function safeFileName(name: string) {
  // Control characters are dropped, and the cut is by character: `slice` could split a surrogate pair and leave half an emoji.
  const clean = Array.from((name || '').replace(/[\u0000-\u001f\u007f]+/g, '').replace(/[\\/:*?"<>|]+/g, '-')).slice(0, 80).join('')
  return clean || 'Untitled'
}

/** Save the document as a .canvasflow file (File System Access API when available). */
export async function saveDocumentFile(editor: Editor): Promise<boolean> {
  const name = `${safeFileName(editor.getDocument().name)}.canvasflow`
  const blob = new Blob([JSON.stringify(toFile(editor.getSnapshot()))], { type: 'application/json' })
  const w = window as Window & { showSaveFilePicker?: (o: unknown) => Promise<{ createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }> }
  if (w.showSaveFilePicker) {
    try {
      const handle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description: 'CanvasFlow', accept: { 'application/json': ['.canvasflow'] } }] })
      const stream = await handle.createWritable()
      await stream.write(blob)
      await stream.close()
      return true
    } catch (err) {
      if ((err as Error).name === 'AbortError') return false
    }
  }
  downloadBlob(blob, name)
  return true
}

/**
 * Browsers that have no `cancel` event on file inputs (Safari before 16.4, some embedded webviews) never tell us the
 * dialog was dismissed. They do move focus back to the window when it closes, and `change` follows within a moment
 * if a file was chosen: so regaining focus without a `change` by then means "cancelled".
 */
const CANCEL_GRACE_MS = 1000
const NATIVE_CANCEL_GRACE_MS = 10_000

/** `signal` abandons the pick (the host went away while the dialog was open): the picker's node and listeners go and it resolves with no files. */
export function pickFiles(accept: string, multiple = false, doc: Document = document, signal?: AbortSignal): Promise<File[]> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve([])
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.style.display = 'none'
    const win = doc.defaultView
    let grace: ReturnType<typeof setTimeout> | null = null
    let done = false
    const settle = (files: File[]) => {
      if (done) return
      done = true
      if (grace !== null) clearTimeout(grace)
      win?.removeEventListener('focus', onFocus)
      signal?.removeEventListener('abort', onAbort)
      input.removeEventListener('change', onChange)
      input.removeEventListener('cancel', onCancel)
      input.remove()
      resolve(files)
    }
    const onChange = () => settle(Array.from(input.files ?? []))
    const onCancel = () => settle([])
    const onAbort = () => settle([])
    const onFocus = () => {
      if (grace !== null) clearTimeout(grace)
      // Browsers with a `cancel` event report a cancel themselves, so the focus guess only backs them up (some define the
      // property without firing it) and waits long enough for a slow picker (iCloud, a network share) to deliver its file.
      const native = (input as { oncancel?: unknown }).oncancel !== undefined
      grace = setTimeout(() => settle(Array.from(input.files ?? [])), native ? NATIVE_CANCEL_GRACE_MS : CANCEL_GRACE_MS)
    }
    input.addEventListener('change', onChange)
    input.addEventListener('cancel', onCancel)
    win?.addEventListener('focus', onFocus)
    signal?.addEventListener('abort', onAbort)
    doc.body.appendChild(input)
    input.click()
  })
}

/** Open a .canvasflow file, replacing the document. Returns false if cancelled/invalid. */
export async function openDocumentFile(editor: Editor, doc: Document = document, signal?: AbortSignal): Promise<boolean> {
  const [file] = await pickFiles('.canvasflow,.json,application/json', false, doc, signal)
  if (!file) return false
  let snap: ReturnType<typeof parseFile> = null
  try {
    if (file.size <= DOC_BYTES_MAX) snap = parseFile(await file.text())
  } catch {
    // Unreadable (the file moved, a permission was revoked): reported below.
  }
  if (!snap) {
    editor.emit('toast', { message: `“${file.name}” isn’t a CanvasFlow file`, kind: 'error' })
    return false
  }
  // Opening replaces the board and its history, so the toast offers the previous board back.
  const previous = editor.getSnapshot()
  const camera = editor.camera
  editor.loadSnapshot(snap)
  editor.updateDocument({ name: file.name.replace(/\.(canvasflow|json)$/i, '') })
  editor.history.clear()
  editor.zoomToFit({ animate: false })
  const restore = () => {
    editor.loadSnapshot(previous)
    editor.setCamera(camera)
  }
  editor.emit('toast', { message: `Opened “${file.name}”`, kind: 'success', action: { label: 'Undo', run: restore } })
  return true
}

export function newClipboardId() {
  return createId('clip')
}
