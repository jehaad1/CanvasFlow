// Real-browser frames: pan, zoom, drag, marquee, select all, delete, undo. Input is dispatched once per frame inside the page.
// `work` is main-thread script time per frame (input handler plus the app's frame callback); `frame` is the time between frames.
import { build } from 'esbuild'
import { createServer } from 'node:http'
import * as pw from '@playwright/test'
import { arg, dists, interleave, save, stats, table } from './lib.mjs'

const N = Number(arg('shapes', 10000))
const FRAMES = Number(arg('frames', 40))
const list = dists()
const pages = {}
for (const d of list) {
  const plugin = { name: 'self', setup(b) { b.onResolve({ filter: /^canvasflow/ }, (a) => ({ path: `${d.dir}/${a.path === 'canvasflow' ? 'index' : a.path.slice(11)}.js` })) } }
  const r = await build({ stdin: { contents: `import { createCanvasFlow } from 'canvasflow/dom'; import { mountUI } from 'canvasflow/ui'; window.boot = () => { const app = createCanvasFlow(document.getElementById('app')); mountUI(app); window.app = app; window.editor = app.editor }`, resolveDir: process.cwd() }, bundle: true, minify: true, format: 'iife', plugins: [plugin], write: false, logLevel: 'silent' })
  pages[d.name] = `<!doctype html><meta charset=utf-8><style>html,body,#app{margin:0;height:100%}</style><div id=app></div><script>
const raf=window.requestAnimationFrame.bind(window);window.__work=0;window.__raf=raf;
window.requestAnimationFrame=f=>raf(t=>{const a=performance.now();try{f(t)}finally{window.__work+=performance.now()-a}})
</script><script>${r.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script><script>boot()</script>`
}
const server = createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(pages[q.url.slice(1)] ?? '') }).listen(0)
await new Promise((r) => server.once('listening', r))
const out = {}
const name = arg('browser', 'chromium')
const browser = await pw[name].launch({ args: name === 'chromium' ? ['--enable-precise-memory-info', '--js-flags=--expose-gc'] : [] })
const work = {}
const frame = {}
const once = {}
for (const d of list) work[d.name] = {}, frame[d.name] = {}, once[d.name] = {}
for (const d of interleave(list, Number(arg('rounds', 2)))) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  page.on('pageerror', (e) => { throw e })
  await page.goto(`http://localhost:${server.address().port}/${d.name}`)
  const r = await page.evaluate(scenario, { N, FRAMES })
  for (const [k, v] of Object.entries(r.phases)) (work[d.name][k] ??= []).push(...v.work), (frame[d.name][k] ??= []).push(...v.frame)
  for (const [k, v] of Object.entries(r.once)) (once[d.name][k] ??= []).push(v)
  await page.close()
}
const version = browser.version()
await browser.close()
server.close()
const sum = (o) => Object.fromEntries(Object.entries(o).map(([n, c]) => [n, Object.fromEntries(Object.entries(c).map(([k, xs]) => [k, stats(xs)]))]))
const names = list.map((d) => d.name)
Object.assign(out, { browser: name, version, shapes: N, work: sum(work), frame: sum(frame), once: sum(once) })
console.log(`# ${name} ${version}, ${N} shapes: script time per frame`)
table(names, out.work)
console.log('\n# time between frames (display capped at 60 Hz here)')
table(names, out.frame)
console.log('\n# single operations and counts')
table(names, out.once, '')
save(out)

async function scenario({ N, FRAMES }) {
  const e = window.editor
  const root = document.querySelector('.cf-root')
  const next = () => new Promise((r) => window.__raf(() => r(performance.now())))
  const settle = async (n = 3) => { for (let i = 0; i < n; i++) await next() }
  await document.fonts.ready
  let s = 7
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  let cols = Math.ceil(Math.sqrt(N))
  if (cols % 5 === 0) cols++ // or every column would hold one kind of shape
  const once = {}
  const phases = {}
  const timed = async (k, f) => { await settle(); window.__work = 0; const a = performance.now(); f(); const b = performance.now(); await next(); await next(); once[`${k}, script ms`] = b - a + window.__work }
  await timed('create', () => e.createShapes(Array.from({ length: N }, (_, i) => {
    const x = (i % cols) * 130 + rnd() * 30
    const y = Math.floor(i / cols) * 100 + rnd() * 30
    if (i % 5 === 1) return { type: 'geo', x, y, rotation: rnd(), props: { geo: 'ellipse', w: 80, h: 50 } }
    if (i % 5 === 2) return { type: 'text', x, y, props: { text: `Label ${i}` } }
    if (i % 5 === 3) return { type: 'arrow', x, y, props: { start: { x: 0, y: 0 }, end: { x: 90, y: 40 } } }
    return { type: 'geo', x, y, props: { w: 90, h: 60, text: i % 10 ? '' : `Box ${i}` } }
  })))
  const run = async (k, frames, act) => {
    await settle()
    const w = []
    const f = []
    let last = await next()
    for (let i = 0; i < frames; i++) {
      window.__work = 0
      const a = performance.now()
      act(i)
      const b = performance.now()
      const t = await next()
      await 0
      w.push(b - a + window.__work)
      f.push(t - last)
      last = t
    }
    phases[k] = { work: w, frame: f }
  }
  const wheel = (o) => root.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 640, clientY: 400, ...o }))
  const ptr = (type, x, y, buttons, o) => root.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons, ...o }))
  const center = () => { const b = e.getViewportPageBounds(); e.setCamera({ x: -(cols * 130) / 2 + b.w / 2, y: -(cols * 100) / 2 + b.h / 2 }) }
  e.selectNone()
  e.setCamera({ z: 1 })
  center()
  await run('pan at 100%', FRAMES, (i) => wheel({ deltaX: 40, deltaY: i % 2 ? 25 : -10 }))
  await run('zoom 100% to 40% and back', FRAMES, (i) => wheel({ deltaY: i < FRAMES / 2 ? 6 : -6, ctrlKey: true }))
  e.setCamera({ z: 1 })
  center()
  await settle()
  const mid = e.getCurrentPageShapes().find((q) => { if (q.type !== 'geo' || q.rotation) return false; const p = e.pageToScreen({ x: q.x + 45, y: q.y + 30 }); return p.x > 400 && p.x < 800 && p.y > 300 && p.y < 500 })
  if (!mid) throw new Error(`no shape mid-screen: ${JSON.stringify([e.camera, e.state.viewport, e.getCurrentPageShapes().length, e.getCurrentPageShapes()[0]])}`)
  const at = () => { const q = e.getShape(mid.id); return e.pageToScreen({ x: q.x + 45, y: q.y + 30 }) }
  await run('hover', FRAMES, (i) => ptr('pointermove', 300 + i * 12, 250 + i * 6, 0))
  e.setSelectedIds([mid.id])
  await settle()
  let p = at()
  ptr('pointermove', p.x, p.y, 0)
  ptr('pointerdown', p.x, p.y, 1)
  await run('drag one shape', FRAMES, (i) => ptr('pointermove', p.x + 5 + i * 3, p.y + 5 + i * 2, 1))
  ptr('pointerup', p.x + 5, p.y + 5, 0)
  e.selectNone()
  await settle()
  ptr('pointerdown', 260, 160, 1)
  await run('marquee', FRAMES, (i) => ptr('pointermove', 270 + i * 18, 170 + i * 11, 1))
  ptr('pointerup', 900, 600, 0)
  e.zoomToFit({ animate: false })
  await settle(4)
  once['mounted shapes at zoom to fit'] = document.querySelectorAll('.cf-shape').length
  await run('pan, everything visible', 8, (i) => wheel({ deltaX: i % 2 ? 6 : -6, deltaY: 3 }))
  e.setCamera({ z: 1 })
  center()
  await timed('select all', () => e.selectAll())
  await settle()
  p = at()
  ptr('pointermove', p.x, p.y, 0)
  ptr('pointerdown', p.x, p.y, 1)
  await run('drag everything', 8, (i) => ptr('pointermove', p.x + 5 + i * 9, p.y + 5 + i * 7, 1))
  ptr('pointerup', p.x + 60, p.y + 50, 0)
  await timed('delete all', () => e.deleteShapes(e.getSelectedIds()))
  await timed('undo delete', () => e.undo())
  await settle()
  once['DOM nodes on the board'] = document.querySelectorAll('*').length
  window.gc?.()
  if (performance.memory) once['heap MB'] = performance.memory.usedJSHeapSize / 1048576
  window.app.destroy()
  once['nodes left after destroy'] = document.querySelector('#app').childElementCount
  return { phases, once }
}
