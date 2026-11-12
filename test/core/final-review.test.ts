import { describe, expect, it, vi } from 'vitest'
import { StateNode } from '../../src/core/editor/StateNode'
import { SCHEMA_VERSION } from '../../src/core/editor/migrations'
import { TestEditor } from './helpers'

describe('replacing the tool in use', () => {
  it('registerTool of an active tool id exits the old tool and enters the new one', () => {
    const log: string[] = []
    class ToolA extends StateNode {
      static override id = 'probe'
      override onEnter() {
        log.push('a:enter')
      }
      override onExit() {
        log.push('a:exit')
      }
    }
    class ToolB extends StateNode {
      static override id = 'probe'
      override onEnter() {
        log.push('b:enter')
      }
      override onExit() {
        log.push('b:exit')
      }
    }
    const e = new TestEditor().editor
    e.registerTool(ToolA)
    e.setTool('probe')
    e.registerTool(ToolB)
    expect(log).toEqual(['a:enter', 'a:exit', 'b:enter'])
    expect(e.root.current).toBeInstanceOf(ToolB)
    expect(e.root.activePath).toBe('root.probe')
    e.setTool('select')
    expect(log.at(-1)).toBe('b:exit')
  })

  it('replacing a tool that is not in use only swaps the registration', () => {
    class ToolA extends StateNode {
      static override id = 'probe'
    }
    class ToolB extends StateNode {
      static override id = 'probe'
    }
    const e = new TestEditor().editor
    e.registerTool(ToolA)
    e.registerTool(ToolB)
    expect(e.root.children!.probe).toBeInstanceOf(ToolB)
    expect(e.root.activePath).toBe('root.select.idle')
  })
})

describe('a board from a newer build', () => {
  it('opens read-only with a notice, and keeps its version when saved', () => {
    const e = new TestEditor().editor
    const toast = vi.fn()
    e.on('toast', toast)
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION + 3, records: [] })
    expect(e.isFromNewerVersion).toBe(true)
    expect(e.isReadonly).toBe(true)
    expect(toast).toHaveBeenCalledTimes(1)
    expect(e.getSnapshot().schemaVersion).toBe(SCHEMA_VERSION + 3)
    // An app can still opt in to editing.
    e.setReadonly(false)
    expect(e.isReadonly).toBe(false)
  })

  it('a normal board loaded afterwards lifts the lock it set, and keeps a read-only the app chose', () => {
    const e = new TestEditor().editor
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION + 1, records: [] })
    expect(e.isReadonly).toBe(true)
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: [] })
    expect(e.isFromNewerVersion).toBe(false)
    expect(e.isReadonly).toBe(false)

    e.setReadonly(true)
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION + 1, records: [] })
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: [] })
    expect(e.isReadonly).toBe(true)
  })

  it('a current board is not affected', () => {
    const e = new TestEditor().editor
    e.loadSnapshot({ schemaVersion: SCHEMA_VERSION, records: [] })
    expect(e.isFromNewerVersion).toBe(false)
    expect(e.isReadonly).toBe(false)
  })
})

describe('polylinesIntersect box prefilter', () => {
  it('agrees with the exact segment test on random polylines, with and without a stroke radius', async () => {
    const { polylinesIntersect, segmentDistance } = await import('../../src/core/geometry/intersect')
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 200 - 100
    const poly = (n: number) => Array.from({ length: n }, () => ({ x: rnd(), y: rnd() }))
    const exact = (a: { x: number; y: number }[], ac: boolean, b: { x: number; y: number }[], bc: boolean, w: number) => {
      for (let i = 0; i < (ac ? a.length : a.length - 1); i++)
        for (let j = 0; j < (bc ? b.length : b.length - 1); j++)
          if (segmentDistance(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!) <= w) return true
      return false
    }
    for (let k = 0; k < 300; k++) {
      const a = poly(3 + (k % 5))
      const b = poly(3 + ((k * 3) % 6))
      const w = k % 3 === 0 ? 0 : k % 3 === 1 ? 2 : 15
      expect(polylinesIntersect(a, k % 2 === 0, b, k % 4 < 2, w)).toBe(exact(a, k % 2 === 0, b, k % 4 < 2, w))
    }
  })
})
