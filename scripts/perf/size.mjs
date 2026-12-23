// Consumer bundle sizes (minified, gzipped, brotli) and what the published folder weighs.
import { build } from 'esbuild'
import { readdirSync, statSync } from 'node:fs'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { dists, save } from './lib.mjs'

const FW = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react-native', 'react-native-svg', 'vue', 'solid-js', 'solid-js/web', 'preact', 'preact/hooks', '@angular/core', '@shadow-js/core']
const cases = {
  'headless editor': `import { createEditor } from 'canvasflow'; console.log(createEditor())`,
  'canvas without UI': `import { createCanvasFlow } from 'canvasflow/dom'; console.log(createCanvasFlow)`,
  'canvas with UI': `import { createCanvasFlow } from 'canvasflow/dom'; import { mountUI } from 'canvasflow/ui'; console.log(createCanvasFlow, mountUI)`,
  'react with UI': `import { CanvasFlow } from 'canvasflow/react'; console.log(CanvasFlow)`,
  'collab client': `import { CollabClient, WebSocketTransport } from 'canvasflow/collab'; console.log(CollabClient, WebSocketTransport)`,
  'convex functions': `import { canvasflowTables, canvasflowFunctions } from 'canvasflow/convex'; console.log(canvasflowTables, canvasflowFunctions)`,
  'relay server': `import { startServer } from 'canvasflow/server'; console.log(startServer)`,
}
const out = {}
for (const d of dists()) {
  const plugin = { name: 'self', setup(b) { b.onResolve({ filter: /^canvasflow/ }, (a) => ({ path: `${d.dir}/${a.path === 'canvasflow' ? 'index' : a.path.slice(11)}.js`, sideEffects: false })) } }
  const o = (out[d.name] = {})
  for (const [name, code] of Object.entries(cases)) {
    const r = await build({ stdin: { contents: code, resolveDir: process.cwd() }, bundle: true, minify: true, format: 'esm', platform: name === 'relay server' ? 'node' : 'browser', external: FW, plugins: [plugin], write: false, logLevel: 'silent' })
    const b = Buffer.from(r.outputFiles[0].contents)
    o[name] = { min: b.length, gzip: gzipSync(b, { level: 9 }).length, brotli: brotliCompressSync(b).length }
  }
  let maps = 0
  let rest = 0
  for (const f of readdirSync(d.dir)) (f.endsWith('.map') ? (maps += statSync(`${d.dir}/${f}`).size) : (rest += statSync(`${d.dir}/${f}`).size))
  o['dist folder'] = { maps, rest }
}
console.log(JSON.stringify(out, null, 1))
save(out)
