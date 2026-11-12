import { describe, expect, it } from 'vitest'

// Plain Node (no DOM): importing a binding entry on the server (Next.js, Nuxt, SolidStart, SvelteKit, Angular Universal) must not touch window or document.
describe('binding entries import without a DOM', () => {
  it('has no window or document', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })
  it.each(['../../src/react/index', '../../src/vue/index', '../../src/solid/index', '../../src/svelte/index', '../../src/angular/index', '../../src/preact/index', '../../src/shadow/index'])('%s', async (m) => {
    await expect(import(m)).resolves.toBeTruthy()
  })
})

describe('server rendering', () => {
  it('React renders an empty box for the canvas and the headless canvas', async () => {
    const { createElement } = await import('react')
    const { renderToString } = await import('react-dom/server')
    const { CanvasFlow, CanvasFlowCanvas } = await import('../../src/react/index')
    for (const component of [CanvasFlow, CanvasFlowCanvas]) {
      const html = renderToString(createElement(component, { persistenceKey: 'board' }))
      expect(html).toContain('data-canvasflow')
      expect(html).not.toContain('cf-root')
    }
  })

  it('Solid renders nothing on the server instead of touching document', async () => {
    const { CanvasFlow } = await import('../../src/solid/index')
    expect(CanvasFlow({})).toBeNull()
  })
})
