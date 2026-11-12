/**
 * Rooms and timers the relay server leaves behind: a room whose snapshot could not be written is kept in memory and retried,
 * and must be released once the retry has succeeded and nobody is in it.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncDoc, type AnyRecord } from '../../src/core'
import type { Message } from '../../src/collab/protocol'
import { startServer } from '../../src/collab/server'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const connect = (port: number, room: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/${room}`)
    ws.onopen = () => resolve(ws)
    ws.onerror = () => reject(new Error('could not connect'))
  })
const settle = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setImmediate(r))
  expect(ok()).toBe(true)
}

describe('server: rooms whose save had failed', () => {
  it('releases an empty room once its retried save succeeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-retry-'))
    dirs.push(dir)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const server = startServer({ port: 19931, dataDir: dir, log: () => {} })
    const ws = await connect(19931, 'r')
    const doc = new SyncDoc('w')
    const ops = doc.fromLocalDiff({ added: { 'shape:a': { id: 'shape:a', typeName: 'shape', x: 1 } as unknown as AnyRecord }, updated: {}, removed: {} })
    ws.send(JSON.stringify({ t: 'ops', from: 'w', ops } satisfies Message))
    await settle(() => server.rooms.get('r')?.doc.getRecords().length === 1)
    // The disk goes away: the save when the last client leaves fails, so the room stays in memory with its edits.
    rmSync(dir, { recursive: true, force: true })
    ws.close()
    await settle(() => server.rooms.get('r')?.clients.size === 0)
    expect(server.rooms.has('r')).toBe(true)
    // The disk comes back and the retry saves it: nobody is in the room, so it must not stay.
    mkdirSync(dir)
    await vi.advanceTimersByTimeAsync(2500)
    expect(existsSync(join(dir, 'r.json'))).toBe(true)
    expect(server.rooms.has('r')).toBe(false)
    await server.close()
  })
})
