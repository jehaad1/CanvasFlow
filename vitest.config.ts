import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const src = (p: string) => fileURLToPath(new URL(`./src/${p}`, import.meta.url))

export default defineConfig({
  resolve: {
    conditions: ['browser', 'development'],
    alias: [
      { find: /^canvasflow$/, replacement: src('core/index.ts') },
      { find: /^canvasflow\/dom$/, replacement: src('dom/index.ts') },
      { find: /^canvasflow\/ui$/, replacement: src('ui/index.ts') },
      { find: /^canvasflow\/collab$/, replacement: src('collab/index.ts') },
    ],
  },
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
    // Solid ships a server build and a browser build; the DOM tests need the browser one.
    server: { deps: { inline: [/solid-js/] } },
  },
})
