// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Mat, createEditor } from '../../src/core/index'
import { CollabClient } from '../../src/collab/CollabClient'
import type { Presence } from '../../src/collab/protocol'
import { createPresenceAvatars, createPresenceLayer } from '../../src/collab/presenceUI'
import { createMemoryTransportPair } from '../../src/collab/transports'

const make = () => {
  const editor = createEditor()
  const [a] = createMemoryTransportPair()
  return { editor, client: new CollabClient(editor, a, { room: 'r' }) }
}

const presence = (over: Partial<Presence> = {}): Presence => ({
  user: { id: 'p', name: 'Peer', color: '#e03131' },
  cursor: { x: 10, y: 10 },
  pageId: '',
  selectedIds: [],
  viewport: { x: 0, y: 0, w: 100, h: 100 },
  laser: [],
  tool: 'select',
  editingId: null,
  time: 1000,
  ...over,
})

const draw = (client: CollabClient, editor: ReturnType<typeof createEditor>) =>
  createPresenceLayer(client, { smoothing: 0 })({ editor, camera: Mat.identity(), toScreen: (p) => p })

describe('presence layer', () => {
  it('draws no laser trail for a peer whose clock was reset by a hello (time is -Infinity)', () => {
    const { editor, client } = make()
    const laser = [
      { x: 0, y: 0, t: 1 },
      { x: 5, y: 5, t: 2 },
    ]
    client.peers.set('p', { presence: presence({ pageId: editor.currentPageId, laser, time: -Infinity }), lastSeen: Date.now() })
    const svg = draw(client, editor)
    expect(svg).not.toMatch(/Infinity|NaN/)
    expect(svg).not.toContain('stroke-linecap="round"')
    // The cursor is still there.
    expect(svg).toContain('cf-peer-cursor')
  })

  it('keeps a fresh laser opacity within 0..1', () => {
    const { editor, client } = make()
    const laser = [
      { x: 0, y: 0, t: 5000 },
      { x: 5, y: 5, t: 5001 },
    ]
    // The sender's clock is behind the points: a negative age must not push opacity above 1.
    client.peers.set('p', { presence: presence({ pageId: editor.currentPageId, laser, time: 100 }), lastSeen: Date.now() })
    const svg = draw(client, editor)
    const opacities = [...svg.matchAll(/stroke-width="[\d.]+" opacity="([\d.]+)"/g)].map((m) => Number(m[1]))
    expect(opacities.length).toBeGreaterThan(0)
    for (const o of opacities) expect(o).toBeLessThanOrEqual(1)
  })

  it('sizes the name pill from the name, not from its escaped markup', () => {
    const { editor, client } = make()
    client.peers.set('p', { presence: presence({ pageId: editor.currentPageId, user: { id: 'p', name: 'A&B<', color: '#e03131' } }), lastSeen: Date.now() })
    const svg = draw(client, editor)
    expect(svg).toContain('A&amp;B&lt;')
    expect(svg).toContain(`<rect width="${4 * 7 + 14}" height="20"`)
  })

  it('forgets a peer that left, so its eased position does not leak', () => {
    const { editor, client } = make()
    const layer = createPresenceLayer(client)
    const ctx = { editor, camera: Mat.identity(), toScreen: (p: { x: number; y: number }) => p }
    client.peers.set('p', { presence: presence({ pageId: editor.currentPageId }), lastSeen: Date.now() })
    expect(layer(ctx)).toContain('cf-peer-cursor')
    client.peers.delete('p')
    expect(layer(ctx)).toBe('')
    client.peers.set('p', { presence: presence({ pageId: editor.currentPageId, cursor: { x: 500, y: 500 } }), lastSeen: Date.now() })
    // Comes back at its new spot, not gliding from the old one.
    expect(layer(ctx)).toContain('translate(500 500)')
  })
})

describe('presence avatars', () => {
  it('stops listening to the client and the editor after dispose()', () => {
    const { editor, client } = make()
    const before = (client as unknown as { listeners: Set<unknown> }).listeners.size
    const el = createPresenceAvatars(client, editor)
    expect((client as unknown as { listeners: Set<unknown> }).listeners.size).toBe(before + 1)
    expect(el.querySelectorAll('button').length).toBe(1)
    el.dispose()
    expect((client as unknown as { listeners: Set<unknown> }).listeners.size).toBe(before)
    expect(el.children.length).toBe(0)
    client.peers.set('p', { presence: presence(), lastSeen: Date.now() })
    ;(client as unknown as { emit(): void }).emit()
    editor.updateState({ followingId: 'p' })
    expect(el.children.length).toBe(0)
  })

  it('shows a whole emoji as the initial, not half a surrogate pair', () => {
    const { editor, client } = make()
    client.setUser({ name: '👩‍💻 Dev' })
    const el = createPresenceAvatars(client, editor)
    expect(el.querySelector('button')!.textContent).toBe('👩')
  })
})

describe('server entry and package', () => {
  it('importing canvasflow/server starts nothing: the CLI is its own entry', () => {
    const server = readFileSync('src/collab/server.ts', 'utf8')
    expect(server).not.toContain('process.argv')
    expect(server).not.toMatch(/^#!/)
    const cli = readFileSync('src/collab/cli.ts', 'utf8')
    expect(cli.startsWith('#!/usr/bin/env node')).toBe(true)
    const tsup = readFileSync('tsup.config.ts', 'utf8')
    expect(tsup).toContain("cli: 'src/collab/cli.ts'")
  })

  it('points the bin at the CLI entry and gives require consumers .d.cts types', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { bin: Record<string, string>; exports: Record<string, unknown>; files: string[] }
    expect(pkg.bin['canvasflow-server']).toBe('./dist/cli.js')
    // A root-level "react-native" field would make `canvasflow` itself resolve to the native entry on Metro (a self-import).
    expect('react-native' in pkg).toBe(false)
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (key === './package.json') continue
      const v = value as { import: { types: string; default: string }; require: { types: string; default: string } }
      expect(v.import.types, key).toMatch(/\.d\.ts$/)
      expect(v.require.types, key).toMatch(/\.d\.cts$/)
      expect(v.require.default, key).toMatch(/\.cjs$/)
    }
    expect(pkg.files).toContain('LICENSE')
    expect(pkg.files).not.toContain('src')
  })
})
