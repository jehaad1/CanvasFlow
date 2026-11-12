/**
 * The relay server's save and size check: the temp file is flushed before the rename that publishes it, and a room near
 * `maxRoomBytes` does not serialize its document twice per message.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncDoc, type AnyRecord } from '../../src/core'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'

const fsCalls = vi.hoisted(() => [] as string[])
const slow = vi.hoisted(() => ({ ms: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const paths = new Map<number, string>()
  return {
    ...actual,
    openSync: ((...a: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...a)
      paths.set(fd, String(a[0]))
      return fd
    }) as typeof actual.openSync,
    fsyncSync: ((fd: number) => {
      fsCalls.push(`fsync:${paths.get(fd)}`)
      // A slow disk: the write of a room file takes this long.
      if (slow.ms && String(paths.get(fd)).endsWith('.tmp')) for (const end = Date.now() + slow.ms; Date.now() < end; );
      return actual.fsyncSync(fd)
    }) as typeof actual.fsyncSync,
    renameSync: ((from: string, to: string) => {
      fsCalls.push(`rename:${from}`)
      return actual.renameSync(from, to)
    }) as typeof actual.renameSync,
  }
})

const until = async (ok: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 10))
  if (!ok()) throw new Error('timed out')
}
const connect = (port: number, room: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/${room}`)
    ws.onopen = () => resolve(ws)
    ws.onerror = () => reject(new Error('could not connect'))
  })
const rec = (x: number, pad = 0): AnyRecord => ({ id: 'shape:a', typeName: 'shape', x, pad: 'p'.repeat(pad) }) as unknown as AnyRecord

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  fsCalls.length = 0
  slow.ms = 0
})

describe('server: saving', () => {
  it('flushes the temp file to the disk before the rename that publishes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-fsync-'))
    dirs.push(dir)
    const server = startServer({ port: 19910, dataDir: dir, log: () => {} })
    const ws = await connect(19910, 'durable')
    const doc = new SyncDoc('w')
    const ops = doc.fromLocalDiff({ added: { 'shape:a': rec(1) }, updated: {}, removed: {} })
    ws.send(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message))
    await until(() => server.rooms.get('durable')?.doc.getRecords().length === 1)
    ws.close()
    await server.close() // writes every room
    const target = join(dir, 'durable.json')
    const tmp = `${target}.tmp`
    const flushed = fsCalls.indexOf(`fsync:${tmp}`)
    const renamed = fsCalls.indexOf(`rename:${tmp}`)
    expect(flushed).toBeGreaterThanOrEqual(0)
    expect(renamed).toBeGreaterThan(flushed)
    // The directory entry is flushed after the rename (best effort).
    expect(fsCalls.indexOf(`fsync:${dir}`, renamed)).toBeGreaterThan(renamed)
    expect(existsSync(tmp)).toBe(false)
    expect(readdirSync(dir)).toEqual(['durable.json'])
    expect(JSON.parse(readFileSync(target, 'utf8')).records['shape:a']).toBeTruthy()
  })
})

describe('server: a room that is slow to save', () => {
  it('is saved less often under constant edits (ten times what its last save cost)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-slow-'))
    dirs.push(dir)
    const server = startServer({ port: 19913, dataDir: dir, log: () => {} })
    const ws = await connect(19913, 'slowroom')
    const doc = new SyncDoc('w')
    const file = join(dir, 'slowroom.json')
    const savedX = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).records['shape:a']?.values?.x as number | undefined) : undefined)
    const send = (ops: ReturnType<SyncDoc['fromLocalDiff']>) => ws.send(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message))
    slow.ms = 250
    send(doc.fromLocalDiff({ added: { 'shape:a': rec(1) }, updated: {}, removed: {} }))
    await until(() => savedX() === 1, 8000) // the first save, after the usual second; it takes 250 ms
    send(doc.fromLocalDiff({ added: {}, updated: { 'shape:a': [rec(1), rec(2)] }, removed: {} }))
    await new Promise((r) => setTimeout(r, 1700))
    expect(savedX()).toBe(1) // a room saved in 250 ms waits 2.5 s, not 1 s
    await until(() => savedX() === 2, 8000)
    slow.ms = 0
    ws.close()
    await server.close()
  }, 20_000)
})

describe('server: a room near maxRoomBytes', () => {
  it('serializes the document once per message, not twice', async () => {
    const server = startServer({ port: 19911, log: () => {}, maxRoomBytes: 5000 })
    const ws = await connect(19911, 'near')
    const doc = new SyncDoc('w')
    const send = (ops: ReturnType<SyncDoc['fromLocalDiff']>) => ws.send(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message))
    // A record of about 4.8 kB: every update that follows is measured, because the bound (size so far + message) passes the cap.
    send(doc.fromLocalDiff({ added: { 'shape:a': rec(0, 4750) }, updated: {}, removed: {} }))
    await until(() => server.rooms.get('near')?.doc.getRecords().length === 1)
    const real = JSON.stringify
    let big = 0
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((...a: Parameters<typeof JSON.stringify>) => {
      const out = real(...a)
      if (typeof out === 'string' && out.length > 4000) big++
      return out
    }) as typeof JSON.stringify)
    const N = 20
    try {
      for (let i = 1; i <= N; i++) send(doc.fromLocalDiff({ added: {}, updated: { 'shape:a': [rec(i - 1, 4750), rec(i, 4750)] }, removed: {} }))
      await until(() => (server.rooms.get('near')!.doc.getRecords()[0] as unknown as { x: number }).x === N)
    } finally {
      spy.mockRestore()
    }
    expect(ws.readyState).toBe(1) // never refused: the cap is not weakened, these all fit
    expect(big).toBeLessThanOrEqual(N) // one per message; two before
    ws.close()
    await server.close()
  })

  it('still refuses what does not fit, and the room is unharmed', async () => {
    const server = startServer({ port: 19912, log: () => {}, maxRoomBytes: 5000 })
    const ws = await connect(19912, 'cap')
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
    const doc = new SyncDoc('w')
    const send = (ops: ReturnType<SyncDoc['fromLocalDiff']>) => ws.send(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message))
    send(doc.fromLocalDiff({ added: { 'shape:a': rec(0, 4750) }, updated: {}, removed: {} }))
    await until(() => server.rooms.get('cap')?.doc.getRecords().length === 1)
    send(doc.fromLocalDiff({ added: { 'shape:b': { ...rec(1, 2000), id: 'shape:b' } }, updated: {}, removed: {} }))
    expect(await closed).toBe(1009)
    expect(server.rooms.get('cap')!.doc.getRecords().map((r) => r.id)).toEqual(['shape:a'])
    await server.close()
  })
})
