import { describe, expect, it } from 'vitest'
import { UI_CSS } from '../../src/ui/css'

/** The declaration block of the first rule with exactly this selector. */
const rule = (selector: string) => {
  const m = UI_CSS.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()]/g, '\\$&')}\\{([^}]*)\\}`))
  if (!m) throw new Error(`no rule for ${selector}`)
  return m[1]!
}

describe('safe-area insets', () => {
  it('are read once, into variables a host can override', () => {
    const root = rule('.cfu-root')
    for (const edge of ['top', 'right', 'bottom', 'left']) expect(root).toContain(`--cfu-safe-${edge}:env(safe-area-inset-${edge},0px)`)
    // Nothing else in the sheet reads env() directly.
    expect((UI_CSS.match(/env\(/g) ?? []).length).toBe(4)
    // The start and end insets swap in right-to-left.
    expect(UI_CSS).toContain('.cfu-root[data-dir="rtl"]{--cfu-safe-start:var(--cfu-safe-right);--cfu-safe-end:var(--cfu-safe-left)}')
  })

  it('every edge-anchored slot offsets from the edges it is anchored to', () => {
    const top = 'var(--cfu-safe-top)'
    const bottom = 'var(--cfu-safe-bottom)'
    const start = 'var(--cfu-safe-start)'
    const end = 'var(--cfu-safe-end)'
    const expectations: Record<string, string[]> = {
      '.cfu-top-left': [top, start],
      '.cfu-top-center': [top, start, end],
      '.cfu-top-right': [top, end],
      '.cfu-left': [top, bottom, start],
      '.cfu-right': [top, bottom, end],
      '.cfu-bottom-left-slot': [bottom, start],
      '.cfu-bottom-center': [bottom, start, end],
      '.cfu-bottom-right': [bottom, end],
      '.cfu-toasts': [bottom],
    }
    for (const [sel, vars] of Object.entries(expectations)) {
      const body = rule(sel)
      for (const v of vars) expect(body, `${sel} uses ${v}`).toContain(v)
    }
  })

  it('the mobile layout keeps clear of every edge it touches', () => {
    expect(rule('.cfu-mobile .cfu-top-center')).toContain('var(--cfu-safe-bottom)')
    expect(rule('.cfu-mobile .cfu-top-center')).toContain('var(--cfu-safe-left)')
    expect(rule('.cfu-mobile .cfu-bottom-left-slot')).toContain('var(--cfu-safe-bottom)')
    expect(rule('.cfu-mobile .cfu-bottom-right')).toContain('var(--cfu-safe-bottom)')
    const left = rule('.cfu-mobile .cfu-left')
    expect(left).toContain('var(--cfu-safe-bottom)')
    expect(left).toContain('var(--cfu-safe-start)')
    expect(left).toContain('var(--cfu-safe-end)')
    expect(rule('.cfu-mobile .cfu-right')).toContain('var(--cfu-safe-top)')
    expect(rule('.cfu-mobile .cfu-toasts')).toContain('var(--cfu-safe-top)')
  })
})
