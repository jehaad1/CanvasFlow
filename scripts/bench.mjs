// Headless benchmark of the engine's hot paths, run against the built package (`npm run build` first).
//   node scripts/bench.mjs              default sizes
//   node scripts/bench.mjs --shapes 20000 --json
// Each case runs a few times on a fresh editor and reports the median. Numbers depend on the machine: compare runs made on the
// same one (for example before and after a change), not numbers from different machines.
import { performance } from 'node:perf_hooks'
import { createEditor, exportToSvgString, SyncDoc } from '../dist/index.js'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? Number(args[i + 1]) : fallback
}
const N = flag('shapes', 5000)
const RUNS = flag('runs', 5)
const json = args.includes('--json')

// A deterministic generator, so every run draws the same scene.
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function scene(n) {
  const r = rng(n)
  const side = Math.ceil(Math.sqrt(n)) * 120
  return Array.from({ length: n }, (_, i) => {
    const kind = i % 4
    const x = r() * side
    const y = r() * side
    if (kind === 0) return { type: 'geo', x, y, props: { w: 40 + r() * 80, h: 40 + r() * 80 } }
    if (kind === 1) return { type: 'geo', x, y, rotation: r() * Math.PI, props: { geo: 'ellipse', w: 60, h: 40 } }
    if (kind === 2) return { type: 'text', x, y, props: { text: `Label ${i}` } }
    return { type: 'arrow', x, y, props: { start: { x: 0, y: 0 }, end: { x: 40 + r() * 100, y: r() * 60 } } }
  })
}

function median(xs) {
  const s = xs.slice().sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Times `body(ctx)` RUNS times; `setup` builds a fresh context each time and is not timed. */
function bench(name, setup, body) {
  const times = []
  for (let i = 0; i < RUNS; i++) {
    const ctx = setup()
    const t0 = performance.now()
    body(ctx)
    times.push(performance.now() - t0)
    ctx.editor?.dispose()
  }
  return { name, ms: Math.round(median(times) * 10) / 10 }
}

const partials = scene(N)
const withShapes = () => {
  const editor = createEditor()
  const ids = editor.createShapes(partials)
  return { editor, ids }
}
const points = (() => {
  const r = rng(7)
  const side = Math.ceil(Math.sqrt(N)) * 120
  return Array.from({ length: 2000 }, () => ({ x: r() * side, y: r() * side }))
})()

const results = [
  bench(`create ${N} shapes (one batch)`, () => ({ editor: createEditor() }), ({ editor }) => editor.createShapes(partials)),
  bench('2000 point hit-tests (getShapeAtPoint)', withShapes, ({ editor }) => {
    for (const p of points) editor.getShapeAtPoint(p)
  }),
  bench('200 box queries (getShapesInBox)', withShapes, ({ editor }) => {
    for (let i = 0; i < 200; i++) editor.getShapesInBox({ x: points[i].x, y: points[i].y, w: 600, h: 400 })
  }),
  bench(`select all and move ${N} shapes`, withShapes, ({ editor, ids }) => {
    editor.selectAll()
    editor.nudgeShapes(ids, 10, 0)
  }),
  bench(`undo and redo a move of ${N} shapes`, () => {
    const c = withShapes()
    c.editor.nudgeShapes(c.ids, 10, 0)
    return c
  }, ({ editor }) => {
    editor.undo()
    editor.redo()
  }),
  bench(`export ${N} shapes to an SVG string`, withShapes, ({ editor, ids }) => exportToSvgString(editor, { ids })),
  bench(`snapshot save and load (${N} shapes)`, withShapes, ({ editor }) => {
    const snap = JSON.parse(JSON.stringify(editor.getSnapshot()))
    const other = createEditor()
    other.loadSnapshot(snap)
    other.dispose()
  }),
  bench(`sync: encode ${N} new records and merge them into a replica`, () => {
    const { editor } = withShapes()
    const records = Object.fromEntries(Object.values(editor.store.serialize()).map((r) => [r.id, r]))
    return { editor, records }
  }, ({ records }) => {
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    b.applyRemote(a.fromLocalDiff({ added: records, updated: {}, removed: {} }))
  }),
  bench(`move ${Math.floor(N / 2)} shapes joined by ${Math.floor(N / 2)} bound arrows`, () => {
    const editor = createEditor()
    const n = Math.floor(N / 2)
    const boxes = editor.createShapes(Array.from({ length: n }, (_, i) => ({ type: 'geo', x: (i % 70) * 150, y: Math.floor(i / 70) * 150, props: { w: 80, h: 60 } })))
    editor.batch(() => {
      for (let i = 0; i + 1 < n; i++) {
        const arrow = editor.createShape({ type: 'arrow', x: 0, y: 0, props: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } } })
        editor.bindArrow(arrow, 'start', boxes[i], { x: 0.5, y: 0.5 }, false)
        editor.bindArrow(arrow, 'end', boxes[i + 1], { x: 0.5, y: 0.5 }, false)
      }
    })
    return { editor, ids: boxes }
  }, ({ editor, ids }) => editor.nudgeShapes(ids, 10, 0)),
]

// Memory over a long run: create and delete the scene repeatedly; the heap should not keep growing.
function heapMb() {
  globalThis.gc?.()
  return process.memoryUsage().heapUsed / 1048576
}
const memEditor = createEditor()
const before = heapMb()
for (let i = 0; i < 20; i++) {
  const ids = memEditor.createShapes(partials.slice(0, 1000))
  memEditor.deleteShapes(ids)
}
const after = heapMb()
memEditor.dispose()
const memory = { cycles: 20, shapesPerCycle: 1000, heapBeforeMb: Math.round(before), heapAfterMb: Math.round(after), gcExposed: typeof globalThis.gc === 'function' }

if (json) console.log(JSON.stringify({ node: process.version, shapes: N, runs: RUNS, results, memory }, null, 2))
else {
  console.log(`CanvasFlow headless benchmark: Node ${process.version}, ${N} shapes, median of ${RUNS} runs`)
  for (const r of results) console.log(`${String(r.ms).padStart(9)} ms  ${r.name}`)
  console.log(`memory: ${memory.cycles} cycles of create + delete ${memory.shapesPerCycle} shapes: heap ${memory.heapBeforeMb} MB -> ${memory.heapAfterMb} MB${memory.gcExposed ? '' : ' (run with --expose-gc for a stable reading)'}`)
}
