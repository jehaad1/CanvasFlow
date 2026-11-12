import type { Editor, ShapeRecord } from '../core/index'
import { colorToCss, fontToCss, Mat } from '../core/index'

/**
 * A real <textarea> placed exactly over the shape being edited: native caret, selection, IME,
 * spellcheck, autocorrect and accessibility. Changes stream into the shape as you type.
 */
export class TextEditor {
  private wrap: HTMLDivElement
  private textarea: HTMLTextAreaElement
  private editingId: string | null = null
  private composing = false
  /** What the last auto-size measured; the textarea is only measured again when one of these changes. */
  private layoutKey = ''
  private blurTimer: ReturnType<typeof setTimeout> | null = null
  private offEditStart: () => void

  constructor(
    private editor: Editor,
    container: HTMLElement,
  ) {
    const doc = container.ownerDocument
    this.wrap = doc.createElement('div')
    this.wrap.className = 'cf-text-editor'
    this.wrap.hidden = true
    this.textarea = doc.createElement('textarea')
    this.textarea.setAttribute('aria-label', 'Edit text')
    this.textarea.setAttribute('autocomplete', 'off')
    this.textarea.setAttribute('autocapitalize', 'sentences')
    this.textarea.spellcheck = true
    this.textarea.rows = 1
    this.wrap.appendChild(this.textarea)
    container.appendChild(this.wrap)

    this.textarea.addEventListener('input', this.onInput)
    this.textarea.addEventListener('keydown', this.onKeyDown)
    this.textarea.addEventListener('blur', this.onBlur)
    this.textarea.addEventListener('compositionstart', () => (this.composing = true))
    this.textarea.addEventListener('compositionend', () => {
      this.composing = false
      this.onInput()
    })
    // Open at once, not on the next frame: a browser only raises the soft keyboard (iOS Safari) when `focus()` runs inside the
    // gesture that asked for it, and keys typed in the frame between a click and its paint would reach the canvas shortcuts
    // ("a" would pick the arrow tool) instead of the text.
    this.offEditStart = editor.on('edit-start', () => this.sync())
    // Clicks inside the editor stay in the editor.
    for (const ev of ['pointerdown', 'pointerup', 'dblclick'] as const) this.wrap.addEventListener(ev, (e) => e.stopPropagation())
  }

  private shape(): ShapeRecord | undefined {
    return this.editingId ? this.editor.getShape(this.editingId) : undefined
  }

  /** Called on every render frame. */
  sync() {
    const id = this.editor.state.editingId
    const s = id ? this.editor.getShape(id) : undefined
    const util = s ? this.editor.getShapeUtil(s) : undefined
    const info = s && util?.getTextEditInfo?.(s)
    if (!s || !info) {
      if (this.editingId) this.close()
      return
    }
    if (this.editingId !== id) this.open(s)
    this.position()
  }

  private open(s: ShapeRecord) {
    this.editingId = s.id
    this.composing = false
    this.layoutKey = ''
    const util = this.editor.getShapeUtil(s)
    const text = util.getText?.(s) ?? ''
    this.textarea.value = text
    this.wrap.hidden = false
    this.position()
    // Focus after layout so iOS opens the keyboard and the caret is visible.
    this.textarea.focus({ preventScroll: true })
    const len = text.length
    this.textarea.setSelectionRange(len, len)
    if (text && s.type !== 'text') this.textarea.select()
  }

  private close() {
    this.editingId = null
    this.wrap.hidden = true
    // Inside a shadow root the document only sees the host: ask the textarea's own tree.
    const tree = this.textarea.getRootNode() as Document | ShadowRoot
    if ((tree.activeElement ?? this.wrap.ownerDocument.activeElement) === this.textarea) {
      this.textarea.blur()
      // Give focus back to the canvas so shortcuts keep working.
      ;(this.wrap.closest('.cf-root') as HTMLElement | null)?.focus({ preventScroll: true })
    }
  }

  private position() {
    const s = this.shape()
    if (!s) return
    const e = this.editor
    const util = e.getShapeUtil(s)
    const info = util.getTextEditInfo?.(s)
    if (!info) return
    const z = e.zoom
    const cam = e.camera
    const m = Mat.compose(Mat.scale(z), Mat.translate(cam.x, cam.y), e.getShapePageTransform(s), Mat.translate(info.box.x, info.box.y))
    // Rotation/translation via transform; size in screen pixels for a crisp caret.
    const rot = Math.atan2(m.b, m.a)
    const st = this.wrap.style
    st.transform = `translate(${m.e}px, ${m.f}px) rotate(${rot}rad)`
    st.width = info.autoWidth ? 'auto' : `${info.box.w * z}px`
    st.minWidth = info.autoWidth ? `${Math.max(info.box.w, 4) * z}px` : ''
    st.height = `${info.box.h * z}px`
    // Start and end follow the text's direction (the wrapper and the textarea both carry it), so `flex-start` is the
    // right edge for right-to-left text.
    const dir = this.editor.resolveDirection(info.dir, this.textarea.value)
    if (this.wrap.getAttribute('dir') !== dir) {
      this.wrap.setAttribute('dir', dir)
      this.textarea.setAttribute('dir', dir)
    }
    st.justifyContent = info.align === 'middle' ? 'center' : info.align === 'end' ? 'flex-end' : 'flex-start'
    st.alignItems = info.verticalAlign === 'middle' ? 'center' : info.verticalAlign === 'end' ? 'flex-end' : 'flex-start'
    const ta = this.textarea.style
    ta.fontFamily = fontToCss(info.style.font)
    ta.fontSize = `${info.style.fontSize * z}px`
    // Laid out at the optical size of the unzoomed text, like the drawn text, so a zoomed-in edit wraps where the shape does.
    ta.setProperty('font-variation-settings', `'opsz' ${info.style.fontSize}`)
    ta.lineHeight = String(info.style.lineHeight)
    ta.color = colorToCss(info.color)
    ta.textAlign = info.align === 'middle' ? 'center' : info.align === 'end' ? 'end' : 'start'
    ta.whiteSpace = info.autoWidth ? 'pre' : 'pre-wrap'
    ta.background = info.background ? colorToCss(info.background) : 'transparent'
    this.textarea.placeholder = info.placeholder ?? ''
    // Auto-size to content. Measuring forces a layout, so it only happens when something that affects the size
    // changed (text, zoom, box, font, direction, web fonts arriving), not on every paint.
    const key = [this.textarea.value, z, info.box.w, info.box.h, info.autoWidth ? 1 : 0, info.style.fontSize, info.style.lineHeight, info.style.font, info.align, dir, this.wrap.ownerDocument.fonts?.status ?? ''].join('\u0001')
    if (key === this.layoutKey) return
    this.layoutKey = key
    ta.width = info.autoWidth ? 'auto' : '100%'
    ta.height = '0px'
    const h = this.textarea.scrollHeight
    ta.height = `${Math.max(h, info.style.fontSize * info.style.lineHeight * z)}px`
    if (info.autoWidth) {
      ta.width = '0px'
      ta.width = `${Math.max(this.textarea.scrollWidth + 2, info.style.fontSize * 0.5 * z)}px`
    }
  }

  private onInput = () => {
    if (!this.editingId || this.composing) return
    // The editor can stop editing before this textarea hears about it (a click on the canvas, undo, a collaborator deleting
    // the shape). Whatever is left in the textarea is stale then: it would undo the editor's own trimming of the text.
    if (this.editor.state.editingId !== this.editingId) return
    this.editor.updateShapeText(this.editingId, this.textarea.value)
  }

  private onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.isComposing || this.composing) return
    // keyCode 229 means "an input method handled this". Android soft keyboards and some Windows IMEs send it for many
    // ordinary keys while no composition is open, so `e.key` decides for Ctrl/Cmd+Enter. A plain Enter or Escape
    // with 229 is never ours: Safari ends the composition before the key that confirmed or cancelled it, so that
    // key reports `isComposing: false` and 229 and must not commit or close the editor.
    if (e.keyCode === 229 && !(e.key === 'Enter' && (e.metaKey || e.ctrlKey))) return
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault()
      this.commit()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && this.shape()?.type === 'frame') {
      e.preventDefault()
      this.commit()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      const ta = this.textarea
      // Typing through the browser keeps the textarea's own undo history (Ctrl/Cmd+Z); assigning `value` would erase it.
      // `execCommand` fires the `input` event itself.
      const doc = this.wrap.ownerDocument
      let inserted = false
      try {
        inserted = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, '  ')
      } catch {
        inserted = false
      }
      if (inserted) return
      const { selectionStart: a, selectionEnd: b, value } = ta
      ta.value = value.slice(0, a) + '  ' + value.slice(b)
      ta.setSelectionRange(a + 2, a + 2)
      this.onInput()
    }
  }

  private onBlur = () => {
    // A composition cannot outlive focus; a missing `compositionend` must not leave Escape ignored.
    this.composing = false
    // Switching windows keeps the edit; clicking elsewhere in the page commits it.
    if (!this.wrap.ownerDocument.hasFocus()) return
    if (this.blurTimer !== null) clearTimeout(this.blurTimer)
    this.blurTimer = setTimeout(() => {
      this.blurTimer = null
      // Inside a shadow root the document only sees the host; ask the textarea's own root.
      const root = this.textarea.getRootNode() as Document | ShadowRoot
      if (root.activeElement !== this.textarea && this.editingId) this.commit()
    }, 0)
  }

  commit() {
    if (!this.editingId) return
    // Leaving mid-composition keeps what has been typed so far.
    this.composing = false
    this.onInput()
    this.editor.stopEditing()
  }

  get isOpen() {
    return !!this.editingId
  }

  dispose() {
    this.offEditStart()
    if (this.blurTimer !== null) clearTimeout(this.blurTimer)
    this.blurTimer = null
    this.editingId = null
    this.wrap.remove()
  }
}
