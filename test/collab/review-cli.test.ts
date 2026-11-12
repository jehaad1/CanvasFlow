import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { SyncDoc } from '../../src/core/index'

describe('canvasflow-server command', () => {
  it('writes every room before it exits on SIGTERM, even inside the save debounce', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cf-cli-'))
    const out = join(dir, 'cli.mjs')
    const data = join(dir, 'rooms')
    try {
      buildSync({ entryPoints: [resolve(__dirname, '../../src/collab/cli.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
      const port = 19890
      const child = spawn(process.execPath, [out, '--port', String(port), '--data', data], { stdio: ['ignore', 'pipe', 'pipe'] })
      const exited = new Promise<{ code: number | null; signal: string | null }>((r) => child.on('exit', (code, signal) => r({ code, signal })))
      await new Promise<void>((resolve_, reject) => {
        child.stdout.on('data', (d) => String(d).includes('listening') && resolve_())
        child.on('error', reject)
        setTimeout(() => reject(new Error('server did not start')), 10_000)
      })
      const ws = new WebSocket(`ws://localhost:${port}/board`)
      await new Promise<void>((r, j) => {
        ws.onopen = () => r()
        ws.onerror = () => j(new Error('connect'))
      })
      const doc = new SyncDoc('A')
      doc.fromLocalDiff({ added: { 's:1': { id: 's:1', typeName: 'shape', x: 7 } as never }, updated: {}, removed: {} })
      ws.send(JSON.stringify({ t: 'hello', from: 'A', room: 'board', v: 2 }))
      ws.send(JSON.stringify({ t: 'state', from: 'A', state: doc.getState(), v: 2 }))
      await new Promise((r) => setTimeout(r, 250))
      // Still inside the one-second debounce: nothing is on disk yet.
      expect(existsSync(data) ? readdirSync(data).filter((f) => f.endsWith('.json')) : []).toEqual([])
      child.kill('SIGTERM')
      const result = await exited
      expect(result.signal).toBeNull()
      expect(result.code).toBe(0)
      const saved = JSON.parse(readFileSync(join(data, 'board.json'), 'utf8')) as { records: Record<string, unknown> }
      expect(Object.keys(saved.records)).toEqual(['s:1'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
