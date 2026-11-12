import { defineConfig } from 'tsup'

const external = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react-native', 'react-native-svg']

export default defineConfig([
  {
    entry: {
      index: 'src/core/index.ts',
      dom: 'src/dom/index.ts',
      ui: 'src/ui/index.ts',
      collab: 'src/collab/index.ts',
      server: 'src/collab/server.ts',
      cli: 'src/collab/cli.ts',
      convex: 'src/convex/index.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    splitting: true,
    treeshake: true,
    target: 'es2022',
    external,
  },
  {
    // Next.js App Router needs the client directive at the top of the React entry.
    entry: { react: 'src/react/index.tsx' },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    target: 'es2022',
    banner: { js: "'use client';" },
    external: [...external, 'canvasflow', 'canvasflow/dom', 'canvasflow/ui'],
  },
  {
    // Framework bindings: each imports the engine by name (so a bundle never holds two copies) and its framework as an external peer.
    entry: {
      vue: 'src/vue/index.ts',
      solid: 'src/solid/index.ts',
      svelte: 'src/svelte/index.ts',
      angular: 'src/angular/index.ts',
      preact: 'src/preact/index.ts',
      shadow: 'src/shadow/index.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    target: 'es2022',
    external: [...external, 'vue', 'solid-js', 'solid-js/web', 'preact', 'preact/hooks', '@angular/core', '@shadow-js/core', 'canvasflow', 'canvasflow/dom', 'canvasflow/ui'],
  },
  {
    entry: { 'react-native': 'src/react-native/index.tsx' },
    format: ['esm', 'cjs'],
    dts: { compilerOptions: { lib: ['ES2022'], types: [] } },
    tsconfig: 'tsconfig.rn.json',
    sourcemap: true,
    target: 'es2022',
    external: [...external, 'canvasflow'],
  },
])
