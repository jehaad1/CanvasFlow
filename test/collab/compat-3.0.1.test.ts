/** Rooms written by 3.0.1 (`test/fixtures`), read and written by this version, and read back by the 3.0.1 merge: nothing may differ. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SyncDocState, SyncOp } from '../../src/core'
import { startServer } from '../../src/collab/server'
import * as old from '../core/crdt-3.0.1'
import { fakeConvex } from '../convex/fake-convex'
import written from '../fixtures/written-by-3.0.1.json'

const ops = (list: unknown) => list as SyncOp[]

/** One relay on `file`, a client that says `send`, and the answers and the file it leaves. */
async function session(file: string | null, answers: number, ...send: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-compat-'))
  if (file !== null) writeFileSync(join(dir, 'r.json'), file)
  const server = startServer({ port: 0, dataDir: dir, log: () => {} })
  const ws = new WebSocket(`ws://localhost:${await server.listening}/r`)
  const got: string[] = []
  ws.onmessage = (e) => got.push(String(e.data))
  await new Promise((r) => (ws.onopen = r))
  for (const m of send) ws.send(JSON.stringify(m))
  for (const t = Date.now(); got.length < answers && Date.now() - t < 8000; ) await new Promise((r) => setTimeout(r, 10))
  await server.close()
  const saved = readFileSync(join(dir, 'r.json'), 'utf8')
  rmSync(dir, { recursive: true, force: true })
  return { got, saved }
}
const hello = { t: 'hello', from: 'a', room: 'r', v: 2 }
const helloV1 = { t: 'hello', from: 'a', room: 'r' }

describe('a room of 3.0.1', () => {
  it('the relay reads its file and answers newcomers, of version 2 and 1, with the same text', async () => {
    const { got, saved } = await session(written.file, 2, hello, helloV1)
    expect(got).toEqual([written.join, written.joinV1])
    expect(written.joinV1).not.toContain('__cfNull')
    expect(saved).toBe(written.file)
  })

  it('the relay writes the same file for the same edits', async () => {
    const { got, saved } = await session(null, 2, { t: 'ops', from: 'a', ops: written.first }, hello, helloV1)
    expect(got).toEqual([written.join, written.joinV1])
    expect(saved.replace(/"deletedSeen":\d+/g, '"deletedSeen":1700000000000')).toBe(written.file)
  })

  it('a file this version saved is the same document to the 3.0.1 merge', async () => {
    const { saved } = await session(written.file, 1, { t: 'ops', from: 'a', ops: written.then }, hello)
    const read = new old.SyncDoc('x')
    read.mergeState(JSON.parse(saved) as SyncDocState, { trustSeen: true })
    const straight = new old.SyncDoc('x')
    straight.mergeState(JSON.parse(written.file) as SyncDocState, { trustSeen: true })
    straight.applyRemote(ops(written.then))
    expect(read.getState()).toEqual(straight.getState())
  })

  it('Convex: its rows load, and the same pushes turn them into the very rows it made', async () => {
    const cx = fakeConvex(written.options)
    const rows = () => Object.fromEntries(Object.keys(written.after).map((t) => [t, cx.rows(t).map(({ _id, ...r }) => r)]))
    for (const [t, r] of Object.entries(written.before)) cx.seed(t, r)
    const doc = new old.SyncDoc('x')
    doc.applyRemote(ops(written.first))
    const loaded = new old.SyncDoc('x')
    const { state, seq } = await cx.loadAll()
    loaded.mergeState(state)
    for (const e of (await cx.call('pull', { room: 'r', after: seq })).entries) loaded.applyRemote(JSON.parse(e.payload) as SyncOp[])
    expect(loaded.getState()).toEqual(doc.getState())
    for (const op of ops(written.then)) await cx.push(JSON.stringify([op]), 'ops')
    await cx.drain()
    expect(JSON.stringify(rows())).toBe(JSON.stringify(written.after))
  })
})
