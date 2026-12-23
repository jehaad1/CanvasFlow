import { describe, expect, it } from 'vitest'
import { Vec, approximateMeasurer, layoutText } from '../../src/core/index'
import { TestEditor } from './helpers'

// Results at the ends of the ranges: far from the origin, at the smallest and largest zoom, thin and turned shapes, long clusters of text.
const steps = (t: TestEditor) => (t.editor.history as unknown as { undos: unknown[] }).undos.length
const doc = (t: TestEditor) => JSON.stringify(t.editor.store.all().slice().sort((a, b) => (a.id < b.id ? -1 : 1)))

describe.each([0, -5000.25, 1e6, 1e9])('around %d', (base) => {
  describe.each([0.05, 1, 16])('at zoom %d', (z) => {
    const at = () => {
      const t = new TestEditor()
      t.editor.setCamera({ x: -base, y: -base, z })
      return t
    }

    it('hits a turned shape exactly up to its edge', () => {
      const t = at()
      for (const rotation of [0, 0.3, Math.PI / 2, 4]) {
        const w = 200 / z
        const h = 60 / z
        const id = t.editor.createShape({ type: 'geo', x: base + 400 / z, y: base + 300 / z, rotation, props: { w, h, fill: 'solid', geo: 'rectangle', sketch: 0 } })
        const page = (x: number, y: number) => Vec.add({ x: base + 400 / z, y: base + 300 / z }, Vec.rot({ x, y }, rotation))
        const hit = (x: number, y: number) => t.editor.getShapeAtPoint(page(x, y))?.id === id
        const far = 40 / z + 10
        expect([hit(w / 2, h / 2), hit(1 / z, h / 2), hit(w - 1 / z, h / 2)]).toEqual([true, true, true])
        expect([hit(-far, h / 2), hit(w + far, h / 2), hit(w / 2, -far), hit(w / 2, h + far)]).toEqual([false, false, false, false])
        t.editor.deleteShapes([id])
      }
    })

    it('hits a line that has no height, and not beside it', () => {
      const t = at()
      for (const rotation of [0, Math.PI / 2, 1]) {
        const o = { x: base + 300 / z, y: base + 300 / z }
        const id = t.editor.createShape({ type: 'line', ...o, rotation, props: { points: [{ x: 0, y: 0 }, { x: 200 / z, y: 0 }], sketch: 0 } })
        const hit = (x: number, y: number) => t.editor.getShapeAtPoint(Vec.add(o, Vec.rot({ x, y }, rotation)))?.id === id
        expect([hit(100 / z, 0), hit(1 / z, 0), hit(199 / z, 0)]).toEqual([true, true, true])
        expect([hit(100 / z, 40 / z + 10), hit(260 / z + 10, 0)]).toEqual([false, false])
        t.editor.deleteShapes([id])
      }
    })

    it('makes one undo step of a drag, a resize and a turn, and undoes each to the very same document', () => {
      const t = at()
      const id = t.editor.createShape({ type: 'geo', x: base + 300 / z, y: base + 300 / z, props: { w: 200 / z, h: 100 / z, fill: 'solid', sketch: 0 } })
      t.editor.setSelectedIds([id])
      const drags: [string, [number, number], [number, number]][] = [
        ['move', [400, 350], [460, 390]],
        ['resize', [500, 400], [560, 450]],
        ['turn', [400, 276], [470, 290]],
      ]
      for (const [what, from, to] of drags) {
        const before = doc(t)
        const n = steps(t)
        t.drag(from, to)
        expect(doc(t) !== before, what).toBe(true)
        expect(steps(t) - n, what).toBe(1)
        const after = doc(t)
        t.editor.undo()
        expect(doc(t)).toBe(before)
        t.editor.redo()
        expect(doc(t)).toBe(after)
        t.editor.undo()
      }
      t.drag([400, 350], [460, 390])
      const s = t.editor.getShape(id)!
      expect(s.x).toBeCloseTo(base + 360 / z, 5)
      expect(s.y).toBeCloseTo(base + 340 / z, 5)
    })
  })

  it('mirrors a selection twice back onto itself', () => {
    const t = new TestEditor()
    const types = ['geo', 'line', 'arrow', 'draw', 'text', 'note', 'frame']
    const ids = t.editor.createShapes(
      types.flatMap((type, i) =>
        [0, 0.4, Math.PI / 2].map((rotation, k) => ({ type, x: base + i * 150, y: base + k * 170, rotation, props: type === 'draw' ? { points: [{ x: 0, y: 0, z: 0.5 }, { x: 30, y: 12, z: 0.5 }, { x: 60, y: 50, z: 0.5 }] } : {} })),
      ),
    )
    const look = () => ids.map((id) => t.editor.getShapePageBounds(id)!)
    const before = look()
    const all = t.editor.getShapesPageBounds(ids.map((id) => t.editor.getShape(id)!))!
    for (const way of ['horizontal', 'vertical'] as const) {
      t.editor.flipShapes(ids, way)
      const mid = t.editor.getShapesPageBounds(ids.map((id) => t.editor.getShape(id)!))!
      expect(Math.abs(mid.x - all.x) + Math.abs(mid.y - all.y) + Math.abs(mid.w - all.w) + Math.abs(mid.h - all.h)).toBeLessThan(1e-4)
      t.editor.flipShapes(ids, way)
      look().forEach((b, i) => {
        const a = before[i]!
        expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h), `${types[Math.floor(i / 3)]} ${way}`).toBeLessThan(1e-4)
      })
    }
  })
})

describe('text', () => {
  it('is never broken inside a character, and nothing of it is lost', () => {
    const clusters = ['👨‍👩‍👧‍👦', '🇸🇦', '👍🏽', 'e\u0301', 'ل\u064e', 'ش\u0651\u064e', 'क्षि', '한', 'a', 'م', '❤️‍🔥']
    const style = { font: 'hand' as const, fontSize: 20, lineHeight: 1.3 }
    for (const word of clusters.map((c) => c.repeat(9)).concat(clusters.join(''), clusters.join(' '))) {
      for (const width of [1, 15, 40, 90]) {
        const { lines } = layoutText(word, style as never, approximateMeasurer, width)
        expect(lines.join('').replace(/ /g, '')).toBe(word.replace(/ /g, ''))
        for (const line of lines) {
          // Each line is made of whole clusters.
          let rest = line.replace(/ /g, '')
          while (rest) {
            const c = clusters.find((x) => rest.startsWith(x) && !/^[\u0300-\u036f\u064b-\u0652\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/u.test(rest.slice(x.length)))
            if (!c) throw new Error(`broken cluster in ${JSON.stringify(line)}`)
            rest = rest.slice(c.length)
          }
        }
      }
    }
  })
})
