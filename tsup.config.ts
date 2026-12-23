import { readFile, rm, writeFile } from 'node:fs/promises'
import { defineConfig, type Options } from 'tsup'

const external = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react-native', 'react-native-svg']

/**
 * Source maps ship for the ES modules only: a second set for CommonJS was a third of the published package. tsup needs the maps while
 * it bundles, so the CommonJS ones are removed after the files are written.
 */
const esmMapsOnly: NonNullable<Options['plugins']>[number] = {
  name: 'esm-maps-only',
  async buildEnd({ writtenFiles }) {
    if (this.format !== 'cjs') return
    for (const { name } of writtenFiles) {
      if (name.endsWith('.map')) await rm(name)
      else await writeFile(name, (await readFile(name, 'utf8')).replace(/(\s*\n\/\/# sourceMappingURL=\S+)+\s*$/, '\n'))
    }
  },
}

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
    plugins: [esmMapsOnly],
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
    plugins: [esmMapsOnly],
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
    plugins: [esmMapsOnly],
    target: 'es2022',
    external: [...external, 'vue', 'solid-js', 'solid-js/web', 'preact', 'preact/hooks', '@angular/core', '@shadow-js/core', 'canvasflow', 'canvasflow/dom', 'canvasflow/ui'],
  },
  {
    entry: { 'react-native': 'src/react-native/index.tsx' },
    format: ['esm', 'cjs'],
    dts: { compilerOptions: { lib: ['ES2022'], types: [] } },
    tsconfig: 'tsconfig.rn.json',
    sourcemap: true,
    plugins: [esmMapsOnly],
    target: 'es2022',
    external: [...external, 'canvasflow'],
  },
])
