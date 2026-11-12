import { expect, test } from './fixtures'

/** Small deterministic generator so a failure reproduces from its seed. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TOOL_KEYS = ['v', 'r', 'o', 'd', 'a', 'l', 'p', 'h', 'e', 'n', 'f', 't']

test.describe('random real-input sessions', () => {
  for (const seed of [1, 2, 3, 4]) {
    test(`seed ${seed}: 120 random actions leave a consistent board and no errors`, async ({ app }) => {
      test.setTimeout(120_000)
      const { page } = app
      const rand = rng(seed * 7919)
      const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
      const pt = () => ({ x: 120 + rand() * 1040, y: 110 + rand() * 600 })
      const log: string[] = []

      for (let i = 0; i < 120; i++) {
        const roll = rand()
        const a = pt()
        const b = pt()
        try {
          if (roll < 0.3) {
            log.push(`drag ${Math.round(a.x)},${Math.round(a.y)} -> ${Math.round(b.x)},${Math.round(b.y)}`)
            await app.drag(a, b, { steps: 4 })
          } else if (roll < 0.42) {
            const k = pick(TOOL_KEYS)
            log.push(`tool ${k}`)
            await page.mouse.move(a.x, a.y)
            // Typing into a text editor must not be mistaken for a tool choice.
            if (!(await app.ed((e) => !!e.state.editingId))) await app.key(k)
          } else if (roll < 0.52) {
            log.push('click')
            await page.mouse.click(a.x, a.y)
          } else if (roll < 0.57) {
            log.push('dblclick')
            await page.mouse.dblclick(a.x, a.y)
          } else if (roll < 0.62) {
            log.push('right click')
            await page.mouse.click(a.x, a.y, { button: 'right' })
          } else if (roll < 0.72) {
            const k = pick([`${app.modKey}+z`, `${app.modKey}+Shift+z`, `${app.modKey}+d`, `${app.modKey}+a`, 'Delete', 'Escape', 'Escape', `${app.modKey}+g`, `${app.modKey}+Shift+g`, `${app.modKey}+c`, `${app.modKey}+v`, `${app.modKey}+x`])
            log.push(`key ${k}`)
            await page.mouse.move(a.x, a.y)
            await page.keyboard.press(k)
          } else if (roll < 0.8) {
            const k = pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowDown', 'Enter', 'Tab', 'Shift+Tab'])
            log.push(`key ${k}`)
            await page.keyboard.press(k)
          } else if (roll < 0.88) {
            log.push('wheel')
            await page.mouse.move(a.x, a.y)
            if (rand() < 0.5) await page.keyboard.down('Control')
            await page.mouse.wheel(rand() * 200 - 100, rand() * 200 - 100)
            await page.keyboard.up('Control')
          } else if (roll < 0.94) {
            log.push('type')
            if (await app.ed((e) => !!e.state.editingId)) await page.keyboard.type(pick(['héllo', 'مرحبا', '🎉', 'line\nbreak', '  ']))
          } else {
            log.push('menu')
            await page.locator('.cfu-menu-btn').click({ timeout: 1000 }).catch(() => {})
            await page.keyboard.press('Escape')
          }
        } catch (err) {
          throw new Error(`action ${i} (${log[log.length - 1]}) failed: ${(err as Error).message}\n${log.join('\n')}`)
        }
        if (i % 20 === 19) await app.frame(2)
      }

      // Settle: leave editing, drop any half-made gesture.
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await app.frame(3)
      const state = await app.ed((e) => {
        const shapes = e.getCurrentPageShapes()
        const ids = new Set(shapes.map((s: any) => s.id))
        const problems: string[] = []
        for (const s of shapes) {
          if (s.parentId !== s.pageId && !ids.has(s.parentId)) problems.push(`orphan ${s.id}`)
          for (const k of ['x', 'y', 'rotation']) if (!Number.isFinite(s[k])) problems.push(`${s.id} ${k}=${s[k]}`)
          if (s.type === 'geo' && !(Number.isFinite(s.props.w) && Number.isFinite(s.props.h))) problems.push(`${s.id} size`)
          for (const b of [...e.getBindingsFromShape(s.id)]) if (!ids.has(b.toId)) problems.push(`dangling binding ${b.id}`)
        }
        for (const id of e.getSelectedIds()) if (!ids.has(id)) problems.push(`selected missing ${id}`)
        return { problems, pointing: e.inputs.isPointing, editing: e.state.editingId, camera: e.camera, count: shapes.length }
      })
      expect(state.problems, log.join('\n')).toEqual([])
      expect(state.pointing).toBe(false)
      expect(state.editing).toBeNull()
      expect(Number.isFinite(state.camera.x) && Number.isFinite(state.camera.y) && state.camera.z > 0).toBe(true)
    })
  }
})
