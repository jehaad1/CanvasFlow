import { expect, test } from './fixtures'
import type { App } from './fixtures'

/** Controls that a screen reader would announce with no name, ids used twice, and ARIA references that point nowhere. */
async function audit(app: App) {
  return app.page.evaluate(() => {
    const root = document.querySelector('.cf-root')!
    const problems: string[] = []
    const where = (el: Element) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ')[0]}`
    const nameOf = (el: Element): string => {
      const labelledby = el.getAttribute('aria-labelledby')
      if (labelledby) return labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim()
      const label = el.getAttribute('aria-label')
      if (label?.trim()) return label.trim()
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        const l = (el.labels && el.labels[0]?.textContent) || el.getAttribute('title') || el.getAttribute('placeholder')
        if (l?.trim()) return l.trim()
      }
      return (el.textContent ?? '').trim() || (el.getAttribute('title') ?? '').trim()
    }
    const visible = (el: Element) => !el.closest('[hidden]') && (el as HTMLElement).getClientRects().length > 0
    for (const el of root.querySelectorAll('button, input:not([type=hidden]), select, textarea, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=radio], [role=treeitem], [role=option], [role=checkbox], [role=tab], canvas[role=img]')) {
      if (!visible(el)) continue
      if (!nameOf(el)) problems.push(`no name: ${where(el)}`)
    }
    for (const el of root.querySelectorAll('[role=menu], [role=radiogroup], [role=toolbar], [role=tree], [role=listbox], [role=dialog], [role=list], section, aside')) {
      if (!visible(el)) continue
      if (!nameOf(el) && !el.getAttribute('aria-labelledby')) problems.push(`no name: ${where(el)} (${el.getAttribute('role') ?? el.tagName})`)
    }
    const seen = new Set<string>()
    for (const el of document.querySelectorAll('[id]')) {
      if (seen.has(el.id)) problems.push(`duplicate id: ${el.id}`)
      seen.add(el.id)
    }
    for (const el of root.querySelectorAll('[aria-controls], [aria-labelledby], [aria-activedescendant], [aria-describedby]')) {
      for (const a of ['aria-controls', 'aria-labelledby', 'aria-activedescendant', 'aria-describedby']) {
        for (const id of (el.getAttribute(a) ?? '').split(/\s+/).filter(Boolean)) if (!document.getElementById(id)) problems.push(`${a} -> missing #${id} on ${where(el)}`)
      }
    }
    for (const el of root.querySelectorAll('[role=menu]')) {
      for (const c of Array.from(el.children)) {
        const r = c.getAttribute('role')
        if (r && !/^(menuitem|menuitemcheckbox|menuitemradio|separator|group)$/.test(r)) problems.push(`menu child role ${r}`)
      }
    }
    return problems
  })
}

test.describe('accessibility', () => {
  test('every control of the interface has a name, in every state of it', async ({ app }) => {
    const { page } = app
    await app.draw('r', { x: 300, y: 250 }, { x: 420, y: 330 })
    await app.draw('r', { x: 520, y: 250 }, { x: 640, y: 330 })
    await app.mod('a')
    await page.keyboard.press('Alt+l')
    await page.keyboard.press('Alt+m')
    await app.frame(3)
    expect(await audit(app), 'selection, style panel, layers, minimap').toEqual([])

    await page.locator('.cfu-menu-btn').click()
    await expect(page.locator('.cfu-menu').first()).toBeVisible()
    expect(await audit(app), 'main menu').toEqual([])
    await page.locator('.cfu-menu-item', { hasText: 'Export image' }).click()
    await expect(page.locator('.cfu-popover')).toHaveCount(2)
    expect(await audit(app), 'submenu').toEqual([])
    await app.key('Escape')
    await app.key('Escape')

    await page.locator('.cfu-page-btn').click()
    await expect(page.locator('.cfu-pages')).toBeVisible()
    expect(await audit(app), 'pages').toEqual([])
    await app.key('Escape')

    await page.locator('.cfu-tool .cfu-icon').first().focus()
    await page.locator('.cfu-more').click()
    await expect(page.locator('.cfu-tool-grid')).toBeVisible()
    expect(await audit(app), 'more tools').toEqual([])
    await app.key('Escape')

    await app.key('Escape')
    await app.mod('k')
    await page.locator('.cfu-palette-input').fill('zoom')
    await app.frame(2)
    expect(await audit(app), 'command palette').toEqual([])
    await app.key('Escape')

    await page.keyboard.press('?')
    await expect(page.locator('.cfu-shortcuts')).toBeVisible()
    expect(await audit(app), 'shortcuts').toEqual([])
    await app.key('Escape')
  })
  test('the audit itself notices a control with no name', async ({ app, page }) => {
    await page.evaluate(() => {
      const b = document.createElement('button')
      b.innerHTML = '<svg width="10" height="10"></svg>'
      b.style.cssText = 'position:absolute;width:10px;height:10px'
      document.querySelector('.cf-root')!.appendChild(b)
    })
    expect(await audit(app)).toEqual(['no name: button.'])
  })
})
