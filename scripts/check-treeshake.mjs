// Bundles small consumer apps against the built `dist` (exactly what users install) and fails when
// tree-shaking regresses: a web bundle pulling React Native, core pulling React, headless pulling UI,
// or any entry growing past its budget. Run after `npm run build`: `npm run check:treeshake`.
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
if (!existsSync(`${root}/dist/index.js`)) {
  console.error('dist/ missing: run `npm run build` first.')
  process.exit(1)
}

const NATIVE = ['react-native', 'react-native-svg']
const REACT = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime']
const NODE = /^node:/
// The other frameworks' bindings: each may import only its own framework, never React or React Native.
const FRAMEWORKS = {
  vue: { entry: 'canvasflow/vue', allow: ['vue'], ui: 'CanvasFlow', headless: 'CanvasFlowCanvas, useEditor' },
  solid: { entry: 'canvasflow/solid', allow: ['solid-js', 'solid-js/web'], ui: 'CanvasFlow', headless: 'CanvasFlowCanvas, useEditor' },
  preact: { entry: 'canvasflow/preact', allow: ['preact', 'preact/hooks'], ui: 'CanvasFlow', headless: 'CanvasFlowCanvas, useEditor' },
  svelte: { entry: 'canvasflow/svelte', allow: [], ui: 'createFlow', headless: 'createFlowCanvas' },
  angular: { entry: 'canvasflow/angular', allow: ['@angular/core'], ui: 'mountCanvasFlow', headless: 'mountCanvasFlowCanvas' },
  shadow: { entry: 'canvasflow/shadow', allow: ['@shadow-js/core'], ui: 'CanvasFlow', headless: 'CanvasFlowCanvas, useValue' },
}
// Strings that only exist in one layer: if they show up, that layer was bundled.
const MARKERS = { dom: 'canvasflow-canvas-css', ui: 'canvasflow-ui-css', tools: 'pointing_canvas', native: 'react-native' }

/** name → consumer code, platform, budget (minified KB), forbidden externals, forbidden markers */
const cases = [
  { name: 'core: Vec only', code: `import { Vec } from 'canvasflow'; console.log(Vec.add({ x: 1, y: 1 }, { x: 2, y: 2 }))`, kb: 3, forbid: [...REACT, ...NATIVE, NODE], absent: ['dom', 'ui', 'tools'] },
  { name: 'core: SyncDoc only', code: `import { SyncDoc } from 'canvasflow'; console.log(new SyncDoc('a'))`, kb: 7, forbid: [...REACT, ...NATIVE, NODE], absent: ['dom', 'ui', 'tools'] },
  { name: 'core: headless editor', code: `import { createEditor } from 'canvasflow'; console.log(createEditor())`, kb: 218, forbid: [...REACT, ...NATIVE, NODE], absent: ['dom', 'ui'] },
  { name: 'dom: app without UI', code: `import { createCanvasFlow } from 'canvasflow/dom'; console.log(createCanvasFlow)`, kb: 296, forbid: [...REACT, ...NATIVE, NODE], absent: ['ui'] },
  { name: 'dom + ui', code: `import { createCanvasFlow } from 'canvasflow/dom'; import { mountUI } from 'canvasflow/ui'; console.log(createCanvasFlow, mountUI)`, kb: 386, forbid: [...REACT, ...NATIVE, NODE] },
  { name: 'react: <CanvasFlow>', code: `import { CanvasFlow } from 'canvasflow/react'; console.log(CanvasFlow)`, kb: 386, forbid: [...NATIVE, NODE], allow: REACT },
  { name: 'react: <CanvasFlowCanvas> headless', code: `import { CanvasFlowCanvas, useEditor } from 'canvasflow/react'; console.log(CanvasFlowCanvas, useEditor)`, kb: 296, forbid: [...NATIVE, NODE], allow: REACT, absent: ['ui'] },
  ...Object.entries(FRAMEWORKS).flatMap(([name, f]) => [
    { name: `${name}: with UI`, code: `import { ${f.ui} } from '${f.entry}'; console.log(${f.ui})`, kb: 386, forbid: [...REACT, ...NATIVE, NODE], allow: f.allow },
    { name: `${name}: headless`, code: `import { ${f.headless} } from '${f.entry}'; console.log(${f.headless})`, kb: 296, forbid: [...REACT, ...NATIVE, NODE], allow: f.allow, absent: ['ui'] },
  ]),
  { name: 'collab client', code: `import { CollabClient, WebSocketTransport } from 'canvasflow/collab'; console.log(CollabClient, WebSocketTransport)`, kb: 30, forbid: [...REACT, ...NATIVE, NODE], absent: ['dom', 'ui', 'tools'] },
  { name: 'convex: server functions', code: `import { canvasflowTables, canvasflowFunctions } from 'canvasflow/convex'; console.log(canvasflowTables, canvasflowFunctions)`, kb: 22, forbid: [...REACT, ...NATIVE, NODE], absent: ['dom', 'ui', 'tools'] },
  { name: 'server: ws relay (node)', code: `import { startServer } from 'canvasflow/server'; console.log(startServer)`, platform: 'node', kb: 30, forbid: [...REACT, ...NATIVE], absent: ['dom', 'ui', 'tools'] },
  { name: 'react-native', code: `import { CanvasFlowView } from 'canvasflow/react-native'; console.log(CanvasFlowView)`, platform: 'neutral', kb: 238, forbid: ['react-dom', 'react-dom/client'], allow: [...REACT, ...NATIVE], absent: ['dom', 'ui'] },
]

let failed = 0
for (const c of cases) {
  const externals = [...REACT, ...NATIVE, ...(c.allow ?? [])]
  const result = await build({
    stdin: { contents: c.code, resolveDir: root, loader: 'js' },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: c.platform ?? 'browser',
    // Mirrors a web bundler: the `react-native` export condition is only used by Metro.
    conditions: c.platform === 'neutral' ? ['react-native', 'import'] : [],
    mainFields: c.platform === 'neutral' ? ['module', 'main'] : undefined,
    external: [...new Set(externals)],
    // The repo's tsconfig maps `canvasflow` to `src`; without this the check would bundle the sources, not the built package.
    tsconfigRaw: '{}',
    loader: { '.tsx': 'tsx' },
    write: false,
    metafile: true,
    logLevel: 'silent',
  }).catch((e) => ({ error: e }))
  if ('error' in result) {
    failed++
    console.log(`✗ ${c.name}: build failed\n  ${result.error.message.split('\n')[0]}`)
    continue
  }
  const text = result.outputFiles[0].text
  const kb = text.length / 1024
  const outside = Object.keys(result.metafile.inputs).filter((f) => f !== '<stdin>' && !f.startsWith('dist/') && !f.startsWith('src/react-native/'))
  const imports = [...new Set(Object.values(result.metafile.outputs)[0].imports.map((i) => i.path))]
  const problems = outside.length ? [`bundles files that are not part of the package: ${outside.slice(0, 3).join(', ')}`] : []
  for (const imp of imports) {
    const bad = c.forbid.some((f) => (f instanceof RegExp ? f.test(imp) : imp === f || imp.startsWith(`${f}/`)))
    if (bad) problems.push(`imports ${imp}`)
  }
  for (const layer of c.absent ?? []) if (text.includes(MARKERS[layer])) problems.push(`bundles ${layer} code`)
  if (kb > c.kb) problems.push(`${kb.toFixed(1)} KB > budget ${c.kb} KB`)
  if (problems.length) failed++
  const mark = problems.length ? '✗' : '✓'
  console.log(`${mark} ${c.name.padEnd(36)} ${kb.toFixed(1).padStart(6)} KB  ${imports.length ? `externals: ${imports.join(', ')}` : 'no externals'}${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`)
}

if (failed) {
  console.error(`\n${failed} tree-shaking check(s) failed.`)
  process.exit(1)
}
console.log('\nTree-shaking OK.')
