// CPU of the relay server for one busy room: ops, no-op resends, presence and joins from real WebSocket clients.
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { arg, dists, interleave, save, stats, table } from './lib.mjs'

if (process.env.CF_PERF_CHILD) {
  const { startServer } = await import(pathToFileURL(`${process.env.CF_PERF_CHILD}/server.js`).href)
  const s = startServer({ port: 0, log: () => {}, maxMessagesPerSecond: Infinity })
  await s.listening
  const port = typeof s.port === 'number' ? s.port : (await s.listening)?.port ?? (await s.listening)
  process.send({ port })
  process.on('message', (m) => {
    if (m === 'cpu') { const c = process.cpuUsage(); process.send({ cpu: (c.user + c.system) / 1000, rss: process.memoryUsage().rss / 1048576 }) }
    if (m === 'end') process.exit(0)
  })
} else {
  const list = dists()
  const CLIENTS = Number(arg('clients', 20))
  const RECORDS = Number(arg('shapes', 5000))
  const MSGS = Number(arg('messages', 100))
  const { SyncDoc, createEditor } = await import(pathToFileURL(`${list[0].dir}/index.js`).href)
  const ed = createEditor()
  const ids = ed.createShapes(Array.from({ length: RECORDS }, (_, i) => ({ type: 'geo', x: i, y: i, props: { w: 50, h: 50 } })))
  const records = Object.fromEntries(Object.values(ed.store.serialize()).map((r) => [r.id, r]))
  const res = Object.fromEntries(list.map((d) => [d.name, {}]))
  for (const d of interleave(list, Number(arg('rounds', 4)))) {
    const srv = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, CF_PERF_CHILD: d.dir }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    const next = () => new Promise((r) => srv.once('message', r))
    const { port } = await next()
    const cpu = async () => { const p = next(); srv.send('cpu'); return (await p).cpu }
    let got = 0
    const open = () => new Promise((ok, no) => { const w = new WebSocket(`ws://127.0.0.1:${port}/perf`); w.onopen = () => ok(w); w.onerror = no; w.onmessage = () => got++ })
    const until = async (n) => { const t = Date.now(); while (got < n) { if (Date.now() - t > 30000) throw new Error(`stalled at ${got} of ${n}`); await new Promise((r) => setTimeout(r, 5)) } }
    const ws = []
    for (let i = 0; i < CLIENTS; i++) ws.push(await open())
    const doc = new SyncDoc('c0')
    const note = (k, v) => (res[d.name][k] ??= []).push(v)
    const phase = async (name, send, expect) => { got = 0; const c0 = await cpu(); send(); await until(expect); note(name, (await cpu()) - c0) }
    const all = CLIENTS - 1
    await phase('load a room (ops, one message)', () => ws[0].send(JSON.stringify({ t: 'ops', from: 'c0', ops: doc.fromLocalDiff({ added: records, updated: {}, removed: {} }) })), all)
    const edits = Array.from({ length: MSGS }, (_, m) => {
      const updated = {}
      for (let j = 0; j < 20; j++) { const r = records[ids[(m * 20 + j) % ids.length]]; updated[r.id] = [r, { ...r, x: r.x + m + 1 }] }
      return JSON.stringify({ t: 'ops', from: 'c0', ops: doc.fromLocalDiff({ added: {}, updated, removed: {} }) })
    })
    await phase(`${MSGS} edits of 20 shapes`, () => edits.forEach((m) => ws[0].send(m)), all * MSGS)
    await phase(`${MSGS} repeated edits (no-ops)`, () => edits.forEach((m) => ws[0].send(m)), all * MSGS)
    const pres = (i) => JSON.stringify({ t: 'presence', from: `c${i}`, presence: { user: { name: 'x', color: '#000000' }, cursor: { x: i, y: i }, selectedIds: [] } })
    await phase(`${MSGS} presences from each of ${CLIENTS}`, () => { for (let m = 0; m < MSGS; m++) ws.forEach((w, i) => w.send(pres(i))) }, all * MSGS * CLIENTS)
    const hello = (i) => JSON.stringify({ t: 'hello', from: `c${i}`, room: 'perf', v: 2 })
    await phase('all clients join (hello)', () => ws.forEach((w, i) => w.send(hello(i))), CLIENTS * CLIENTS)
    ws.forEach((w) => w.close())
    srv.send('end')
  }
  const S = Object.fromEntries(Object.entries(res).map(([n, c]) => [n, Object.fromEntries(Object.entries(c).map(([k, xs]) => [k, stats(xs)]))]))
  console.log(`# relay server CPU, ${CLIENTS} clients, ${RECORDS} records`)
  table(list.map((d) => d.name), S, 'ms', 'min')
  save(S)
}
