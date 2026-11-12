import type { ActionDefinition } from '../core/index'
import type { UIContext } from './context'
import { icon } from './icons'
import { h, openDialog } from './primitives'

const RECENTS_KEY = 'canvasflow:palette-recents'

function loadRecents(): string[] {
  try {
    // Stored data is untrusted: only an array of strings counts.
    const saved: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function saveRecent(id: string) {
  try {
    const r = [id, ...loadRecents().filter((x) => x !== id)].slice(0, 6)
    localStorage.setItem(RECENTS_KEY, JSON.stringify(r))
  } catch {
    // ignore
  }
}

/** Fuzzy score: consecutive and word-start matches rank higher. Returns -1 for no match. */
/**
 * A modal dialog takes the keyboard from the canvas: a gesture still under way there (a button held from before ⌘K) ends as it is,
 * like when the window loses focus, instead of going on behind the dialog (a brush near an edge would keep scrolling and selecting).
 */
function settleCanvas(ctx: UIContext) {
  const i = ctx.editor.inputs
  if (i.isPointing || i.isPanning || i.isPinching) ctx.editor.interrupt()
}

export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim()
  const t = text.toLowerCase()
  if (!q) return 0
  if (t.includes(q)) return 100 - t.indexOf(q) + (t.startsWith(q) ? 50 : 0)
  let score = 0
  let ti = 0
  let streak = 0
  for (const ch of q) {
    const i = t.indexOf(ch, ti)
    if (i < 0) return -1
    streak = i === ti ? streak + 1 : 0
    score += 1 + streak * 2 + (i === 0 || t[i - 1] === ' ' ? 3 : 0)
    ti = i + 1
  }
  return score
}

function highlight(text: string, q: string): HTMLElement {
  const span = h('span', { class: 'cfu-palette-label' })
  const i = text.toLowerCase().indexOf(q.toLowerCase().trim())
  if (!q.trim() || i < 0) {
    span.textContent = text
    return span
  }
  span.append(text.slice(0, i), h('mark', {}, text.slice(i, i + q.trim().length)), text.slice(i + q.trim().length))
  return span
}

interface Entry {
  id: string
  label: string
  hint?: string
  icon?: string
  kbd?: string
  run: () => void
  keywords?: string
}

/** ⌘K: every action with its shortcut, shapes by name, pages; recents first; Enter runs. */
export function openCommandPalette(ctx: UIContext, initial = ''): () => void {
  const e = ctx.editor
  // Ids are unique per palette: several editors can share a page.
  const uid = `cfu-pal-${Math.random().toString(36).slice(2, 8)}`
  const input = h('input', { class: 'cfu-palette-input', type: 'search', role: 'combobox', 'aria-expanded': 'true', 'aria-autocomplete': 'list', placeholder: 'Search actions, shapes, pages…', 'aria-label': 'Search', autocomplete: 'off', spellcheck: false, enterkeyhint: 'go' }) as HTMLInputElement
  input.value = initial
  const list = h('div', { class: 'cfu-palette-list', role: 'listbox', id: `${uid}-list` })
  input.setAttribute('aria-controls', `${uid}-list`)
  const body = h('div', { class: 'cfu-palette' }, h('div', { class: 'cfu-palette-search' }, h('span', { html: icon('search', 18) }), input), list)

  const actions: Entry[] = e.actions
    .all()
    .filter((a: ActionDefinition) => !a.hidden && e.actions.isEnabled(a.id))
    .map((a) => ({
      id: a.id,
      label: a.checked ? `${a.label}${e.actions.isChecked(a.id) ? ' (on)' : ''}` : a.label,
      hint: a.group,
      icon: a.icon,
      kbd: ctx.kbd(a.id),
      keywords: (a.keywords ?? []).join(' '),
      run: () => ctx.run(a.id, 'palette'),
    }))
  const shapes: Entry[] = e.getCurrentPageShapes().slice(0, 500).map((s) => ({
    id: `shape:${s.id}`,
    label: e.getShapeName(s.id) || s.type,
    hint: 'Shape',
    icon: 'pointer',
    run: () => {
      e.setTool('select')
      e.setSelectedIds([s.id])
      e.zoomToSelection()
    },
  }))
  const pages: Entry[] = e.getPages().map((p) => ({ id: `page:${p.id}`, label: `Go to ${p.name}`, hint: 'Page', icon: 'page', run: () => e.setCurrentPage(p.id) }))
  // Export PNG, save, open, shortcuts and the panel toggles are registered actions already: listing them again would show every row twice.
  const extras: Entry[] = [{ id: 'export-svg', label: 'Export SVG', hint: 'export', icon: 'download', run: () => ctx.app.downloadSvg() }]
  const all = [...actions, ...extras, ...pages, ...shapes]
  let results: Entry[] = []
  let active = 0
  let close = () => {}

  const run = (en: Entry) => {
    saveRecent(en.id)
    close()
    // After focus returns to the canvas.
    requestAnimationFrame(en.run)
  }

  const render = () => {
    const q = input.value
    if (!q.trim()) {
      const recents = loadRecents()
        .map((id) => all.find((a) => a.id === id))
        .filter(Boolean) as Entry[]
      results = [...recents, ...all.filter((a) => !recents.includes(a) && !a.id.startsWith('shape:'))].slice(0, 40)
    } else {
      results = all
        .map((a) => ({ a, s: Math.max(fuzzyScore(q, a.label), fuzzyScore(q, a.keywords ?? '') - 10, fuzzyScore(q, a.hint ?? '') - 20) }))
        .filter((x) => x.s >= 0)
        .sort((x, y) => y.s - x.s)
        .slice(0, 40)
        .map((x) => x.a)
    }
    active = Math.min(active, Math.max(0, results.length - 1))
    list.innerHTML = ''
    if (!results.length) {
      input.removeAttribute('aria-activedescendant')
      list.appendChild(h('div', { class: 'cfu-palette-empty' }, `Nothing matches “${q}”. Try “zoom”, “align” or a shape name.`))
      return
    }
    results.forEach((r, i) => {
      const row = h(
        'div',
        { class: `cfu-palette-row${i === active ? ' cfu-active' : ''}`, role: 'option', id: `${uid}-${i}`, 'aria-selected': String(i === active) },
        h('span', { class: 'cfu-menu-icon', html: r.icon ? icon(r.icon, 16) : '' }),
        highlight(r.label, q),
        r.hint ? h('span', { class: 'cfu-palette-hint' }, r.hint) : null,
        r.kbd ? h('kbd', { class: 'cfu-kbd' }, r.kbd) : null,
      )
      row.addEventListener('pointerdown', (ev) => ev.preventDefault())
      row.addEventListener('click', () => run(r))
      row.addEventListener('pointermove', () => {
        if (active !== i) {
          active = i
          sync()
        }
      })
      list.appendChild(row)
    })
    input.setAttribute('aria-activedescendant', `${uid}-${active}`)
  }
  const sync = () => {
    Array.from(list.children).forEach((c, i) => {
      c.classList.toggle('cfu-active', i === active)
      c.setAttribute('aria-selected', String(i === active))
    })
    list.children[active]?.scrollIntoView({ block: 'nearest' })
    input.setAttribute('aria-activedescendant', `${uid}-${active}`)
  }
  input.addEventListener('input', () => {
    active = 0
    render()
  })
  input.addEventListener('keydown', (ev) => {
    // Enter / arrows while an input method is composing belong to the composition.
    // Safari reports the Enter that confirms a composition with isComposing false but keyCode 229.
    if (ev.isComposing || ev.keyCode === 229) return
    if (!results.length && ev.key !== 'Enter') return
    if (ev.key === 'ArrowDown') active = Math.min(results.length - 1, active + 1)
    else if (ev.key === 'ArrowUp') active = Math.max(0, active - 1)
    else if (ev.key === 'Enter') {
      const r = results[active]
      if (r) run(r)
      ev.preventDefault()
      return
    } else return
    ev.preventDefault()
    sync()
  })
  render()
  settleCanvas(ctx)
  close = openDialog(ctx.root, 'Command palette', body)
  requestAnimationFrame(() => {
    input.focus()
    input.select()
  })
  return close
}

/** "?" sheet: every shortcut from the registry, grouped, searchable. */
export function openShortcutsDialog(ctx: UIContext): () => void {
  const e = ctx.editor
  const groups = new Map<string, ActionDefinition[]>()
  for (const a of e.actions.all()) {
    if (!a.kbd) continue
    const g = a.group ?? 'other'
    ;(groups.get(g) ?? groups.set(g, []).get(g)!).push(a)
  }
  const titles: Record<string, string> = { tools: 'Tools', edit: 'Edit', select: 'Selection', arrange: 'Arrange', align: 'Align', transform: 'Transform', view: 'View', pages: 'Pages', other: 'Other' }
  const search = h('input', { class: 'cfu-input', type: 'search', placeholder: 'Filter shortcuts', 'aria-label': 'Filter shortcuts' }) as HTMLInputElement
  const grid = h('div', { class: 'cfu-shortcuts' })
  const extra: [string, string][] = [
    ['Pan', 'Space + drag · scroll · two fingers'],
    ['Zoom', `${e.isApple ? '⌘' : 'Ctrl'} + scroll · pinch`],
    ['Constrain / snap angle', 'Shift while dragging'],
    ['Resize from center', 'Alt while resizing'],
    ['Duplicate while dragging', 'Alt + drag'],
    ['Lasso select', 'Alt + drag on canvas'],
    ['Disable snapping', `${e.isApple ? '⌘' : 'Ctrl'} while dragging`],
    ['Command palette', e.actions.shortcutText('open-palette')],
    ['Enter group / edit text', 'Double-click · Enter'],
  ]
  const render = () => {
    const q = search.value.toLowerCase()
    grid.innerHTML = ''
    for (const [g, list] of groups) {
      const rows = list.filter((a) => !q || a.label.toLowerCase().includes(q))
      if (!rows.length) continue
      grid.appendChild(
        h('section', { class: 'cfu-shortcut-group' }, h('h3', {}, titles[g] ?? g), ...rows.map((a) => h('div', { class: 'cfu-shortcut-row' }, h('span', {}, a.label), h('kbd', { class: 'cfu-kbd' }, ctx.kbd(a.id))))),
      )
    }
    const ex = extra.filter(([l]) => !q || l.toLowerCase().includes(q))
    if (ex.length) grid.appendChild(h('section', { class: 'cfu-shortcut-group' }, h('h3', {}, 'Gestures'), ...ex.map(([l, k]) => h('div', { class: 'cfu-shortcut-row' }, h('span', {}, l), h('kbd', { class: 'cfu-kbd' }, k)))))
  }
  search.addEventListener('input', render)
  render()
  settleCanvas(ctx)
  return openDialog(ctx.root, 'Keyboard shortcuts', h('div', {}, search, grid), { wide: true })
}
