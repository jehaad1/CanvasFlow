import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const src = (p: string) => fileURLToPath(new URL(`../../src/${p}`, import.meta.url))

// Point at the framework source for instant HMR while developing CanvasFlow.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^canvasflow$/, replacement: src('core/index.ts') },
      { find: /^canvasflow\/dom$/, replacement: src('dom/index.ts') },
      { find: /^canvasflow\/ui$/, replacement: src('ui/index.ts') },
      { find: /^canvasflow\/collab$/, replacement: src('collab/index.ts') },
    ],
  },
  server: { host: true },
})
