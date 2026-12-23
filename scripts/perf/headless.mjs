// Headless hot paths, A/B interleaved in separate processes. See README.md in this folder.
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { arg, dists, interleave, rng, save, stats, table } from './lib.mjs'

const N = Number(arg('shapes', 5000))
const only = arg('only')
// `--shard 1/3`: every third case, so a big size can run as parallel processes.
const [shard, shards] = arg('shard', '1/1').split('/').map(Number)

if (process.env.CF_PERF_CHILD) await child(process.env.CF_PERF_CHILD)
else {
  const list = dists()
  const wall = {}
  const cpu = {}
  const heap = {}
  for (const d of list) wall[d.name] = {}, cpu[d.name] = {}, heap[d.name] = []
  for (const d of interleave(list, Number(arg('rounds', 4)))) {
    const r = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env: { ...process.env, CF_PERF_CHILD: d.dir }, encoding: 'utf8', maxBuffer: 1e8 })
    if (r.status) throw new Error(r.stderr)
    const out = JSON.parse(r.stdout)
    for (const [k, v] of Object.entries(out.cases)) (wall[d.name][k] ??= []).push(...v.wall), (cpu[d.name][k] ??= []).push(...v.cpu)
    heap[d.name].push(out.heap)
  }
  const sum = (o) => Object.fromEntries(Object.entries(o).map(([n, c]) => [n, Object.fromEntries(Object.entries(c).map(([k, xs]) => [k, stats(xs)]))]))
  const W = sum(wall)
  const C = sum(cpu)
  console.log(`# headless, ${N} shapes, Node ${process.version}: wall time`)
  table(list.map((d) => d.name), W)
  console.log(`\n# same runs: CPU time (steadier on a busy machine)`)
  table(list.map((d) => d.name), C, 'ms', 'min')
  for (const d of list) console.log(`memory ${d.name}: ${JSON.stringify(heap[d.name][0])}`)
  save({ shapes: N, node: process.version, wall: W, cpu: C, heap })
}

async function child(dir) {
  const cf = await import(pathToFileURL(`${dir}/index.js`).href)
  const { createEditor, exportToSvgString, SyncDoc } = cf
  const r0 = rng(N)
  const side = Math.ceil(Math.sqrt(N)) * 120
  const partials = Array.from({ length: N }, (_, i) => {
    const x = r0() * side
    const y = r0() * side
    if (i % 4 === 0) return { type: 'geo', x, y, props: { w: 40 + r0() * 80, h: 40 + r0() * 80 } }
    if (i % 4 === 1) return { type: 'geo', x, y, rotation: r0() * Math.PI, props: { geo: 'ellipse', w: 60, h: 40 } }
    if (i % 4 === 2) return { type: 'text', x, y, props: { text: `Label ${i}` } }
    return { type: 'arrow', x, y, props: { start: { x: 0, y: 0 }, end: { x: 40 + r0() * 100, y: r0() * 60 } } }
  })
  const r7 = rng(7)
  const points = Array.from({ length: 2000 }, () => ({ x: r7() * side, y: r7() * side }))
  const fresh = () => {
    const editor = createEditor()
    editor.setViewport(1280, 800)
    return { editor, ids: editor.createShapes(partials) }
  }
  const warm = () => {
    const c = fresh()
    c.editor.getShapeAtPoint(points[0])
    c.editor.getShapesInBox({ x: 0, y: 0, w: 1, h: 1 })
    return c
  }
  const bound = () => {
    const editor = createEditor()
    const n = Math.floor(N / 2)
    const ids = editor.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 70) * 150, y: Math.floor(i / 70) * 150, props: { w: 80, h: 60 } })))
    // All arrows at once: in 3.0.1, making them one by one in a batch takes minutes on a large page.
    const arrows = editor.createShapes(Array.from({ length: n - 1 }, () => ({ type: 'arrow', x: 0, y: 0, props: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } } })))
    editor.batch(() => {
      for (let i = 0; i + 1 < n; i++) {
        const a = arrows[i]
        editor.bindArrow(a, 'start', ids[i], { x: 0.5, y: 0.5 }, false)
        editor.bindArrow(a, 'end', ids[i + 1], { x: 0.5, y: 0.5 }, false)
      }
    })
    return { editor, ids }
  }
  const strokePts = Array.from({ length: 2000 }, (_, i) => ({ x: i * 2 + r7() * 3, y: Math.sin(i / 20) * 80 + r7() * 3, z: 0.5 }))
  const words = Array.from({ length: 300 }, (_, i) => `${'lorem ipsum نص عربي 👩‍👩‍👧 dolor '.repeat(4)}${i}`)
  const recs = (e) => Object.fromEntries(Object.values(e.store.serialize()).map((r) => [r.id, r]))
  /** name: [setup (untimed), body, repeats inside one sample] */
  const cases = {
    'create (one batch)': [() => ({ editor: createEditor() }), ({ editor }) => editor.createShapes(partials)],
    'create 500 one by one in a batch': [fresh, ({ editor }) => editor.batch(() => { for (let i = 0; i < 500; i++) editor.createShape(partials[i]) })],
    '2000 point hits, first use': [fresh, ({ editor }) => points.forEach((p) => editor.getShapeAtPoint(p))],
    '2000 point hits, warm': [warm, ({ editor }) => points.forEach((p) => editor.getShapeAtPoint(p))],
    '200 box queries 600x400, warm': [warm, ({ editor }) => { for (let i = 0; i < 200; i++) editor.getShapesInBox({ x: points[i].x, y: points[i].y, w: 600, h: 400 }) }],
    '200 snaps of a moving box': [warm, ({ editor, ids }) => { for (let i = 0; i < 200; i++) editor.snaps.snapBox({ x: i * 3, y: i * 2, w: 80, h: 60 }, [ids[0]], { objects: true, grid: false }) }],
    'move all, one step': [warm, ({ editor, ids }) => editor.nudgeShapes(ids, 10, 0)],
    'move one of many, 60 steps with hit test': [warm, ({ editor, ids }) => { for (let i = 0; i < 60; i++) { editor.nudgeShapes([ids[0]], 1, 0); editor.getShapeAtPoint(points[i]) } }],
    'move all, 5 steps with bounds': [warm, ({ editor, ids }) => { for (let i = 0; i < 5; i++) { editor.nudgeShapes(ids, 1, 0); for (const s of editor.getCurrentPageShapes()) editor.getShapeVisualPageBounds(s) } }],
    'undo and redo a move of all': [() => { const c = warm(); c.editor.nudgeShapes(c.ids, 10, 0); return c }, ({ editor }) => { editor.undo(); editor.redo() }],
    'undo a delete of all, with bounds': [() => { const c = warm(); c.editor.deleteShapes(c.ids); return c }, ({ editor }) => { editor.undo(); for (const s of editor.getCurrentPageShapes()) editor.getShapeVisualPageBounds(s) }],
    'restyle all, with bounds': [warm, ({ editor, ids }) => { editor.updateShapes(ids.map((id) => ({ id, props: { color: 'red' } }))); for (const s of editor.getCurrentPageShapes()) editor.getShapeVisualPageBounds(s) }],
    'undo a restyle of all, with bounds': [() => { const c = warm(); c.editor.updateShapes(c.ids.map((id) => ({ id, props: { color: 'red' } }))); return c }, ({ editor }) => { editor.undo(); for (const s of editor.getCurrentPageShapes()) editor.getShapeVisualPageBounds(s) }],
    'move shapes joined by bound arrows': [bound, ({ editor, ids }) => editor.nudgeShapes(ids, 10, 0)],
    'export to SVG string': [fresh, ({ editor, ids }) => exportToSvgString(editor, { ids })],
    'snapshot save and load': [fresh, ({ editor }) => { const o = createEditor(); o.loadSnapshot(JSON.parse(JSON.stringify(editor.getSnapshot()))); o.dispose() }],
    'sync encode and merge': [() => { const c = fresh(); return { ...c, records: recs(c.editor) } }, ({ records }) => { const a = new SyncDoc('a'); new SyncDoc('b').applyRemote(a.fromLocalDiff({ added: records, updated: {}, removed: {} })) }],
    'freehand outline, 20 x 2000 points': [() => ({}), () => { for (let i = 0; i < 20; i++) cf.getStrokeOutline(strokePts, { size: 6, thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: true, last: true }) }],
    'text wrap, 300 paragraphs': [() => ({ m: new cf.CachedMeasurer(cf.approximateMeasurer) }), ({ m }) => { for (const w of words) cf.layoutText(w, { font: 'sans', fontSize: 16, lineHeight: 1.3 }, m, 220) }],
  }
  const RUNS = Number(arg('runs', 3))
  const WARMUP = Number(arg('warmup', 1))
  const out = {}
  let at = 0
  for (const [name, [setup, body]] of Object.entries(cases)) {
    if (at++ % shards !== shard - 1) continue
    if (only && !name.includes(only)) continue
    const w = []
    const c = []
    for (let i = -WARMUP; i < RUNS; i++) {
      const ctx = setup()
      globalThis.gc()
      const c0 = process.cpuUsage()
      const t0 = performance.now()
      body(ctx)
      const t1 = performance.now()
      const cu = process.cpuUsage(c0)
      ctx.editor?.dispose()
      if (i >= 0) w.push(t1 - t0), c.push((cu.user + cu.system) / 1000)
    }
    out[name] = { wall: w, cpu: c }
  }
  const mb = () => (globalThis.gc(), globalThis.gc(), process.memoryUsage().heapUsed / 1048576)
  const heap = {}
  if (!only && shard === 1) {
    const b0 = mb()
    let c = warm()
    for (const s of c.editor.getCurrentPageShapes()) c.editor.getRenderNode(s)
    heap.bytesPerShape = Math.round(((mb() - b0) * 1048576) / N)
    c.editor.dispose()
    c = null
    heap.leftAfterDisposeMb = Math.round((mb() - b0) * 100) / 100
    const e = createEditor()
    const b1 = mb()
    for (let i = 0; i < 20; i++) e.deleteShapes(e.createShapes(partials.slice(0, 1000)))
    heap.after20CreateDeleteMb = Math.round((mb() - b1) * 100) / 100
    e.dispose()
  }
  console.log(JSON.stringify({ cases: out, heap }))
}
