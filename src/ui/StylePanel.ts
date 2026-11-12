import type { ArrowheadStyle, StyleKey } from '../core/index'
import { ARROWHEADS, COLOR_TOKENS, STYLE_DEFINITIONS } from '../core/index'
import type { Component, UIContext } from './context'
import { icon } from './icons'
import { focusedIn, h, iconButton, originOf, setHidden } from './primitives'

type Opt = { value: unknown; label: string; icon?: string; swatch?: string; text?: string }

const COLOR_LABEL: Record<string, string> = {
  black: 'Black',
  grey: 'Gray',
  white: 'White',
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  violet: 'Violet',
  pink: 'Pink',
  brown: 'Brown',
}

const HEAD_LABEL: Record<ArrowheadStyle, string> = {
  none: 'None',
  arrow: 'Arrow',
  triangle: 'Triangle',
  'triangle-outline': 'Triangle outline',
  dot: 'Dot',
  'circle-outline': 'Circle outline',
  diamond: 'Diamond',
  'diamond-outline': 'Diamond outline',
  square: 'Square',
  'square-outline': 'Square outline',
  bar: 'Bar',
  one: 'One (||)',
  many: "Many (crow's foot)",
  'one-or-many': 'One or many',
  'zero-or-one': 'Zero or one',
  'zero-or-many': 'Zero or many',
}

const OPTIONS: Partial<Record<StyleKey, Opt[]>> = {
  color: COLOR_TOKENS.map((c) => ({ value: c, label: COLOR_LABEL[c] ?? c, swatch: `var(--cf-c-${c})` })),
  fillColor: [{ value: 'auto', label: 'Same as stroke', swatch: 'auto' }, ...COLOR_TOKENS.map((c) => ({ value: c, label: COLOR_LABEL[c] ?? c, swatch: `var(--cf-c-${c})` }))],
  fill: (['none', 'semi', 'solid', 'hachure', 'cross-hatch', 'dots'] as const).map((v) => ({ value: v, label: { none: 'No fill', semi: 'Tint', solid: 'Solid', hachure: 'Hachure', 'cross-hatch': 'Cross-hatch', dots: 'Dots' }[v], icon: `fill-${v}` })),
  size: (['s', 'm', 'l', 'xl'] as const).map((v) => ({ value: v, label: { s: 'Thin', m: 'Medium', l: 'Bold', xl: 'Extra bold' }[v], icon: `size-${v}` })),
  dash: (['solid', 'dashed', 'dotted'] as const).map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1), icon: `dash-${v}` })),
  sketch: ([0, 1, 2] as const).map((v) => ({ value: v, label: ['Architect', 'Artist', 'Cartoonist'][v]!, icon: `sketch-${v}` })),
  edges: (['sharp', 'round'] as const).map((v) => ({ value: v, label: v === 'sharp' ? 'Sharp' : 'Round', icon: `edges-${v}` })),
  font: (['hand', 'sans', 'serif', 'mono'] as const).map((v) => ({ value: v, label: { hand: 'Hand-drawn', sans: 'Sans', serif: 'Serif', mono: 'Code' }[v], icon: `font-${v}` })),
  fontSize: [16, 24, 36, 56].map((v, i) => ({ value: v, label: ['Small', 'Medium', 'Large', 'Extra large'][i]!, text: ['S', 'M', 'L', 'XL'][i]! })),
  align: (['start', 'middle', 'end'] as const).map((v) => ({ value: v, label: { start: 'Align start', middle: 'Center', end: 'Align end' }[v], icon: `align-${v}` })),
  dir: (['auto', 'ltr', 'rtl'] as const).map((v) => ({ value: v, label: { auto: 'Follow the text', ltr: 'Left to right', rtl: 'Right to left' }[v], icon: `dir-${v}` })),
  verticalAlign: (['start', 'middle', 'end'] as const).map((v) => ({ value: v, label: { start: 'Top', middle: 'Middle', end: 'Bottom' }[v], icon: `valign-${v}` })),
  arrowheadStart: ARROWHEADS.map((v) => ({ value: v, label: HEAD_LABEL[v], icon: `arrowhead-${v}` })),
  arrowheadEnd: ARROWHEADS.map((v) => ({ value: v, label: HEAD_LABEL[v], icon: `arrowhead-${v}` })),
  arrowKind: (['straight', 'curved', 'elbow'] as const).map((v) => ({ value: v, label: { straight: 'Sharp', curved: 'Round', elbow: 'Elbow' }[v], icon: `arrow-${v}` })),
}

const ORDER: StyleKey[] = ['color', 'fill', 'fillColor', 'size', 'dash', 'sketch', 'edges', 'arrowKind', 'arrowheadStart', 'arrowheadEnd', 'font', 'fontSize', 'align', 'dir', 'verticalAlign']

/**
 * Contextual style panel: shows only the styles the selection (or the active tool) supports, mixed
 * values show no selection, changes apply instantly and are remembered for the next shape.
 */
export function createStylePanel(ctx: UIContext): Component {
  const e = ctx.editor
  const body = h('div', { class: 'cfu-style-body' })
  const el = h('section', { class: 'cfu-panel cfu-style-panel', 'aria-label': 'Styles', 'data-cf-ui': '' }, body)
  let signature = ''
  let opacityInput: HTMLInputElement | null = null
  let opacityOut: HTMLOutputElement | null = null

  // ---- Undo steps held open by a gesture (native color picker, opacity drag) ----
  // A step must always close, whatever happens to the input: `change`, Escape, a press outside, the selection
  // changing, the panel hiding or being unmounted. Blur alone never closes it: macOS Safari and Firefox blur the
  // input while their color panel is still open, and ending the step then would split one pick into several.
  interface OpenStep {
    owner: HTMLElement
    end(): void
  }
  const openSteps = new Set<OpenStep>()
  let stepSelection = ''
  const selectionKey = () => e.getSelectedIds().join(',')
  const endAllSteps = () => {
    for (const s of [...openSteps]) s.end()
  }
  const onDocPointerDown = (ev: Event) => {
    const origin = originOf(ev)
    for (const s of [...openSteps]) if (!origin || !s.owner.contains(origin)) s.end()
  }
  const onDocKeyDown = (ev: Event) => {
    if ((ev as KeyboardEvent).key === 'Escape') endAllSteps()
  }
  const watchDoc = (on: boolean) => {
    const doc = el.ownerDocument
    const fn = on ? doc.addEventListener : doc.removeEventListener
    fn.call(doc, 'pointerdown', onDocPointerDown, true)
    fn.call(doc, 'keydown', onDocKeyDown, true)
  }
  /** One undo step spanning many `input` events. `owner` is the control that drives it. */
  const step = (label: string, owner: HTMLElement, onEnd?: () => void) => {
    let began = false
    const self: OpenStep = {
      owner,
      end() {
        if (!began) return
        began = false
        openSteps.delete(self)
        if (!openSteps.size) watchDoc(false)
        e.history.end()
        onEnd?.()
      },
    }
    return {
      begin() {
        if (began) return
        began = true
        e.history.begin(label)
        stepSelection = selectionKey()
        if (!openSteps.size) watchDoc(true)
        openSteps.add(self)
      },
      end: () => self.end(),
    }
  }

  const radioGroup = (key: StyleKey, opts: Opt[], current: { value: unknown; mixed: boolean } | undefined, swatches = false) => {
    const g = h('div', { class: `cfu-options${swatches ? ' cfu-swatches' : ''}${key.startsWith('arrowhead') ? ' cfu-wrap' : ''}${key === 'arrowheadStart' ? ' cfu-flip' : ''}`, role: 'radiogroup', 'aria-label': STYLE_DEFINITIONS[key].label })
    for (const o of opts) {
      const checked = !!current && !current.mixed && current.value === o.value
      const b = h('button', {
        type: 'button',
        class: swatches ? 'cfu-swatch' : 'cfu-btn cfu-opt',
        role: 'radio',
        'aria-checked': String(checked),
        'aria-label': o.label,
        'data-tip': o.label,
        'data-style-key': key,
        'data-style-value': String(o.value),
        tabindex: checked ? '0' : '-1',
      })
      if (swatches) {
        if (o.swatch === 'auto') b.classList.add('cfu-swatch-auto')
        else b.style.setProperty('--sw', o.swatch!)
      } else if (o.icon) b.innerHTML = icon(o.icon)
      else b.textContent = o.text ?? o.label
      b.addEventListener('click', () => e.setStyle(key, o.value as never))
      g.appendChild(b)
    }
    if (!g.querySelector('[tabindex="0"]')) g.firstElementChild?.setAttribute('tabindex', '0')
    g.addEventListener('keydown', (ev) => {
      const items = Array.from(g.querySelectorAll<HTMLButtonElement>('button'))
      const i = items.indexOf(focusedIn(g) as HTMLButtonElement)
      const rtl = getComputedStyle(g).direction === 'rtl'
      const d = { ArrowRight: rtl ? -1 : 1, ArrowDown: 1, ArrowLeft: rtl ? 1 : -1, ArrowUp: -1 }[ev.key]
      // With a modifier the arrow belongs to someone else (Alt+Left is the browser going back), not to this group.
      if (d === undefined || i < 0 || ev.altKey || ev.ctrlKey || ev.metaKey) return
      ev.preventDefault()
      ev.stopPropagation()
      const next = items[(i + d + items.length) % items.length]!
      next.focus()
      next.click()
    })
    return g
  }

  /** The readout and the slider's spoken value (a screen reader would say "0.55", not "55%"). `null` is a mixed selection. */
  const showOpacity = (value: number | null) => {
    const text = value === null ? '—' : `${Math.round(value * 100)}%`
    if (opacityOut) opacityOut.textContent = text
    opacityInput?.setAttribute('aria-valuetext', value === null ? 'Mixed' : text)
  }

  const section = (title: string, ...children: (HTMLElement | null)[]) => h('div', { class: 'cfu-section' }, h('div', { class: 'cfu-section-title' }, title), ...children)

  const customColor = (key: 'color' | 'fillColor', value: unknown) => {
    const input = h('input', { type: 'color', class: 'cfu-color-input', 'aria-label': 'Custom color' }) as HTMLInputElement
    // A document's color is untrusted and lands in a CSS variable: only a plain hex color (never `#fff url(…)`) is shown.
    const isCustom = typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value)
    if (isCustom) input.value = value as string
    // One undo step per pick. The panel is not rebuilt under an open picker (see `update`); it catches up once the
    // step ends.
    const pick = step('color', input, () => {
      signature = ''
      ctx.refresh()
    })
    input.addEventListener('input', () => {
      pick.begin()
      e.setStyle(key, input.value as never)
    })
    input.addEventListener('change', pick.end)
    const wrap = h('label', { class: `cfu-custom-color${isCustom ? ' cfu-checked' : ''}`, 'data-tip': 'Custom color', html: icon('plus', 14) }, input)
    if (isCustom) wrap.style.setProperty('--sw', value as string)
    return wrap
  }

  const build = () => {
    const shared = e.getSharedStyles()
    const keys = ORDER.filter((k) => shared[k] && OPTIONS[k])
    const selected = e.getSelectedShapes()
    const focusedKey = (focusedIn(el) as HTMLElement | null)?.dataset?.styleKey
    const active = focusedIn(el) as HTMLElement | null
    const focusedAct = active && el.contains(active) ? active.dataset?.act : undefined
    body.innerHTML = ''
    opacityInput = null
    opacityOut = null
    for (const k of keys) {
      if (k === 'fillColor' && (shared.fill?.value === 'none' && !shared.fill.mixed)) continue
      let opts = OPTIONS[k]!
      // Lines can't route right angles: only arrows offer "Elbow".
      if (k === 'arrowKind' && !selected.some((s) => s.type === 'arrow') && (selected.length || e.state.toolId === 'line')) opts = opts.filter((o) => o.value !== 'elbow')
      const g = radioGroup(k, opts, shared[k], k === 'color' || k === 'fillColor')
      if (k === 'color' || k === 'fillColor') g.appendChild(customColor(k, shared[k]?.value))
      body.appendChild(section(STYLE_DEFINITIONS[k].label, g))
    }
    // Opacity.
    const op = e.getSharedOpacity()
    opacityInput = h('input', { type: 'range', min: '0.1', max: '1', step: '0.05', class: 'cfu-range', 'aria-label': 'Opacity' }) as HTMLInputElement
    opacityInput.value = String(op.value)
    opacityOut = h('output', { class: 'cfu-range-out' }) as HTMLOutputElement
    showOpacity(op.mixed ? null : op.value)
    const drag = step('opacity', opacityInput)
    opacityInput.addEventListener('input', () => {
      drag.begin()
      e.setOpacity(Number(opacityInput!.value), { ephemeral: true })
      showOpacity(Number(opacityInput!.value))
    })
    opacityInput.addEventListener('change', drag.end)
    body.appendChild(section('Opacity', h('div', { class: 'cfu-range-row' }, opacityInput, opacityOut)))

    if (selected.length) {
      const btn = (id: string, ic: string) => {
        const def = e.actions.get(id)
        const b = iconButton({ icon: ic, label: def?.label ?? id, kbd: ctx.kbd(id), onClick: () => ctx.run(id, 'toolbar') })
        b.dataset.act = id
        b.disabled = !e.actions.isEnabled(id)
        return b
      }
      body.appendChild(section('Layers', h('div', { class: 'cfu-options' }, btn('send-to-back', 'send-back'), btn('send-backward', 'send-backward'), btn('bring-forward', 'bring-forward'), btn('bring-to-front', 'bring-front'))))
      if (selected.length > 1) {
        body.appendChild(
          section(
            'Align',
            h(
              'div',
              { class: 'cfu-options cfu-wrap' },
              btn('align-left', 'align-left'),
              btn('align-center-horizontal', 'align-center-h'),
              btn('align-right', 'align-right'),
              btn('align-top', 'align-top'),
              btn('align-center-vertical', 'align-center-v'),
              btn('align-bottom', 'align-bottom'),
              selected.length > 2 ? btn('distribute-horizontal', 'distribute-h') : null,
              selected.length > 2 ? btn('distribute-vertical', 'distribute-v') : null,
            ),
          ),
        )
      }
      const grouped = selected.some((s) => s.groupIds.length)
      body.appendChild(
        section(
          'Actions',
          h(
            'div',
            { class: 'cfu-options cfu-wrap' },
            btn('duplicate', 'duplicate'),
            btn('delete', 'trash'),
            selected.length > 1 ? btn('group', 'group') : null,
            grouped ? btn('ungroup', 'ungroup') : null,
            btn('toggle-lock', selected.every((s) => s.locked) ? 'unlock' : 'lock'),
            btn('flip-horizontal', 'flip-h'),
            btn('flip-vertical', 'flip-v'),
          ),
        ),
      )
    }
    if (focusedKey) body.querySelector<HTMLElement>(`[data-style-key="${focusedKey}"][aria-checked="true"]`)?.focus({ preventScroll: true })
    // An action button (Lock, Group…) can change what the panel shows: keep the keyboard on it.
    else if (focusedAct) body.querySelector<HTMLElement>(`[data-act="${CSS.escape(focusedAct)}"]:not(:disabled)`)?.focus({ preventScroll: true })
  }

  return {
    el,
    update() {
      const tool = e.state.toolId
      const selected = e.getSelectedIds()
      const showForTool = !!e.toolShapeType()
      const visible = !e.isReadonly && !e.state.isFocusMode && (selected.length > 0 || showForTool) && tool !== 'eraser' && tool !== 'hand' && tool !== 'laser'
      setHidden(el, !visible)
      el.classList.toggle('cfu-sheet-open', ctx.panels.styles)
      if (!visible) {
        endAllSteps()
        return
      }
      // A different selection (or page) ends whatever was being picked for the old one.
      if (openSteps.size && selectionKey() !== stepSelection) endAllSteps()
      const shared = e.getSharedStyles()
      // Only what the panel draws: styles, selection shape, group and lock state (these gate the action buttons).
      const sig = JSON.stringify([shared, selected.length, selected.some((id) => e.getShape(id)?.groupIds.length), selected.every((id) => e.getShape(id)?.locked)])
      if (sig !== signature) {
        // A native color picker is open (even if the browser blurred its input): rebuilding would destroy it.
        // The panel catches up when the step ends.
        if (openSteps.size) return
        // The picker is about to open on a focused color input: same.
        const active = focusedIn(el) as HTMLInputElement | null
        if (active && el.contains(active) && active.type === 'color') return
        signature = sig
        build()
      } else if (opacityInput && focusedIn(el) !== opacityInput) {
        const op = e.getSharedOpacity()
        opacityInput.value = String(op.value)
        showOpacity(op.mixed ? null : op.value)
      }
    },
    dispose() {
      endAllSteps()
    },
  }
}
