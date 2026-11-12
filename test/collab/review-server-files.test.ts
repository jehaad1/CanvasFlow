import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { startServer } from '../../src/collab/server'

const listings = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readdirSync: ((...args: Parameters<typeof actual.readdirSync>) => {
      listings.n++
      return (actual.readdirSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.readdirSync,
  }
})

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms))

function join_(port: number, room: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://localhost:${port}/${room}`)
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(ws)
    ws.onerror = () => reject(new Error('could not connect'))
  })
}

describe('server: opening a room', () => {
  it('lists the data directory only for names that could have an old-style file (those with capitals)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-list-'))
    try {
      const port = 19870
      const server = startServer({ port, dataDir: dir, log: () => {} })
      await tick(80)
      const before = listings.n
      const sockets: WebSocket[] = []
      for (let i = 0; i < 5; i++) sockets.push(await join_(port, `new-room-${i}`))
      await tick(100)
      // Five new lowercase rooms: the directory is not read for any of them.
      expect(listings.n - before).toBe(0)
      sockets.push(await join_(port, 'Capitals'))
      await tick(100)
      expect(listings.n - before).toBe(1)
      for (const s of sockets) s.close()
      await tick(50)
      await server.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('server: a long room name saved before names were capped', () => {
  it('is still read from its plain encoded file', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { SyncDoc } = await import('../../src/core/index')
    const dir = mkdtempSync(join(tmpdir(), 'cf-long-'))
    try {
      const room = 'R'.repeat(100)
      const doc = new SyncDoc('seed')
      doc.fromLocalDiff({ added: { 'shape:one': { id: 'shape:one', typeName: 'shape', x: 1 } as never }, updated: {}, removed: {} })
      mkdirSync(dir, { recursive: true })
      // The name the previous version wrote: every capital is `~` plus its lowercase form, 205 characters in all.
      writeFileSync(join(dir, `${'~r'.repeat(100)}.json`), JSON.stringify(doc.getState()))
      const port = 20002
      const server = startServer({ port, dataDir: dir, log: () => {} })
      await tick(80)
      const ws = new WebSocket(`ws://localhost:${port}/${room}`)
      const got: string[] = []
      ws.onmessage = (e) => got.push(String(e.data))
      await new Promise((r) => (ws.onopen = () => r(null)))
      ws.send(JSON.stringify({ t: 'hello', from: 'c', room, v: 2 }))
      for (let i = 0; i < 100 && !got.length; i++) await tick(20)
      expect(got.join('')).toContain('shape:one')
      ws.close()
      await tick(50)
      await server.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
