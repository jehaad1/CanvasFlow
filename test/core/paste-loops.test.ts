/** Pasted parents: loops are cut exactly where 3.0.1 cut them, and a deep nest is walked once instead of once per shape. */
import { describe, expect, it } from 'vitest'
import type { CanvasFlowContent } from '../../src/core'
import { remapContent } from '../../src/core/editor/content'

/** The walk 3.0.1 made: from every shape up its parents, cutting the shape that comes back to itself. */
function reference(parents: (number | null)[]): (number | null)[] {
  const p = parents.slice()
  for (let s = 0; s < p.length; s++) {
    let cur = p[s]
    for (let n = 0; cur != null && n <= p.length; n++) {
      if (cur === s) {
        p[s] = null
        break
      }
      cur = p[cur]!
    }
  }
  return p
}

const content = (parents: (number | null)[]) => ({ type: 'canvasflow/content', shapes: parents.map((p, i) => ({ id: `s${i}`, type: 'geo', parentId: p == null ? 'page:x' : `s${p}`, props: {} })), bindings: [], assets: [] }) as unknown as CanvasFlowContent
const cut = (parents: (number | null)[]) => {
  const { shapes } = remapContent(content(parents), 'page:1')
  const at = new Map(shapes.map((s, i) => [s.id, i]))
  return shapes.map((s) => at.get(s.parentId) ?? null)
}

describe('pasted parents', () => {
  it('are cut like 3.0.1 cut them, on random graphs', () => {
    let seed = 7
    const r = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n
    for (let i = 0; i < 1500; i++) {
      const n = 1 + r(9)
      const parents = Array.from({ length: n }, () => (r(4) === 0 ? null : r(n)))
      expect(cut(parents), JSON.stringify(parents)).toEqual(reference(parents))
    }
  })

  it('a nest thousands deep is walked once', () => {
    const N = 4000
    const parents = Array.from({ length: N }, (_, i) => (i ? i - 1 : null))
    let looks = 0
    const get = Map.prototype.get
    Map.prototype.get = function (this: Map<unknown, unknown>, k: unknown) {
      looks++
      return get.call(this, k)
    }
    try {
      remapContent(content(parents), 'page:1')
    } finally {
      Map.prototype.get = get
    }
    expect(looks).toBeLessThan(N * 20)
  })
})
