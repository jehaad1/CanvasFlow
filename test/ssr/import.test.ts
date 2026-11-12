import { describe, expect, it } from 'vitest'

// Runs in plain Node (no DOM): every web entry must be importable during SSR (Next.js, Remix…).
describe('SSR-safe imports', () => {
  it.each(['../../src/core/index', '../../src/dom/index', '../../src/ui/index', '../../src/collab/index', '../../src/convex/index'])('%s', async (m) => {
    await expect(import(m)).resolves.toBeTruthy()
  })
})
