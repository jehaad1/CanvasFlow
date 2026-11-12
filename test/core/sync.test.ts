import { describe, expect, it } from 'vitest'
import { SyncDoc, flattenRecord, unflattenRecord } from '../../src/core/sync/crdt'
import type { SyncOp } from '../../src/core/sync/crdt'
import { TestEditor } from './helpers'
import { createRandom } from '../../src/core/utils/random'

function connect(a: TestEditor, docA: SyncDoc, b: TestEditor, docB: SyncDoc) {
  const queueAB: SyncOp[][] = []
  const queueBA: SyncOp[][] = []
  a.editor.store.listen((c) => {
    if (c.source !== 'remote') queueAB.push(docA.fromLocalDiff(c.diff))
  })
  b.editor.store.listen((c) => {
    if (c.source !== 'remote') queueBA.push(docB.fromLocalDiff(c.diff))
  })
  const deliver = (q: SyncOp[][], doc: SyncDoc, t: TestEditor, shuffle?: () => number) => {
    const batch = q.splice(0)
    if (shuffle) batch.sort(() => shuffle() - 0.5)
    for (const ops of batch) {
      const r = doc.applyRemote(ops)
      t.editor.mergeRemoteChanges(() => {
        t.editor.store.put(r.put)
        t.editor.store.remove(r.remove)
      })
    }
  }
  return {
    flush: (shuffle?: () => number) => {
      deliver(queueAB, docB, b, shuffle)
      deliver(queueBA, docA, a, shuffle)
    },
  }
}

const shapesOf = (t: TestEditor) =>
  t.editor
    .getCurrentPageShapes()
    .map((s) => ({ id: s.id, x: Math.round(s.x), y: Math.round(s.y), w: s.props.w, color: s.props.color, index: s.index }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))

describe('crdt', () => {
  it('flatten / unflatten round-trip', () => {
    const r = { id: 'shape:1', typeName: 'shape', x: 1, props: { w: 2, nested: { a: 1 } }, meta: {} } as never
    expect(unflattenRecord('shape:1', flattenRecord(r))).toEqual(r)
  })

  it('two editors converge with concurrent edits', () => {
    const a = new TestEditor({ clientId: 'A' })
    const snap = a.editor.getSnapshot()
    const b = new TestEditor({ clientId: 'B', snapshot: snap })
    const docA = new SyncDoc('A')
    const docB = new SyncDoc('B')
    docA.seed(a.editor.store.all())
    docB.seed(b.editor.store.all())
    const link = connect(a, docA, b, docB)

    const id = a.editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 100, h: 100 } })
    link.flush()
    expect(b.editor.getShape(id)).toBeDefined()

    // Concurrent: A moves, B recolors the same shape → both survive.
    a.editor.updateShape({ id, x: 200 })
    b.editor.updateShape({ id, props: { color: 'red' } })
    link.flush()
    expect(a.editor.getShape(id)!.x).toBe(200)
    expect(b.editor.getShape(id)!.x).toBe(200)
    expect(a.editor.getShape(id)!.props.color).toBe('red')
    expect(shapesOf(a)).toEqual(shapesOf(b))

    // Concurrent writes to the same field: same winner on both sides.
    a.editor.updateShape({ id, y: 10 })
    b.editor.updateShape({ id, y: 20 })
    link.flush()
    expect(a.editor.getShape(id)!.y).toBe(b.editor.getShape(id)!.y)

    // Delete wins over a concurrent edit; undo of the delete brings it back everywhere.
    a.editor.deleteShapes([id])
    b.editor.updateShape({ id, x: 999 })
    link.flush()
    expect(a.editor.getShape(id)).toBeUndefined()
    expect(b.editor.getShape(id)).toBeUndefined()
    a.editor.undo()
    link.flush()
    expect(b.editor.getShape(id)).toBeDefined()
  })

  it('random ops in random order converge', () => {
    const rand = createRandom(7)
    const a = new TestEditor({ clientId: 'A' })
    const b = new TestEditor({ clientId: 'B', snapshot: a.editor.getSnapshot() })
    const docA = new SyncDoc('A')
    const docB = new SyncDoc('B')
    docA.seed(a.editor.store.all())
    docB.seed(b.editor.store.all())
    const link = connect(a, docA, b, docB)
    for (let round = 0; round < 30; round++) {
      for (const t of [a, b]) {
        const shapes = t.editor.getCurrentPageShapes()
        const r = rand()
        if (r < 0.4 || !shapes.length) t.editor.createShape({ type: 'geo', x: Math.round(rand() * 500), y: 0 })
        else if (r < 0.8) t.editor.updateShape({ id: shapes[Math.floor(rand() * shapes.length)]!.id, x: Math.round(rand() * 500), props: { color: rand() > 0.5 ? 'red' : 'blue' } })
        else if (r < 0.9) t.editor.bringToFront([shapes[Math.floor(rand() * shapes.length)]!.id])
        else t.editor.deleteShapes([shapes[Math.floor(rand() * shapes.length)]!.id])
      }
      if (rand() > 0.5) link.flush(rand)
    }
    link.flush(rand)
    expect(shapesOf(a)).toEqual(shapesOf(b))
  })

  it('late joiner gets full state', () => {
    const a = new TestEditor({ clientId: 'A' })
    const docA = new SyncDoc('A')
    docA.seed(a.editor.store.all())
    a.editor.store.listen((c) => c.source !== 'remote' && docA.fromLocalDiff(c.diff))
    a.editor.createShape({ type: 'geo', x: 5, y: 5 })
    const state = JSON.parse(JSON.stringify(docA.getState()))
    const docC = new SyncDoc('C')
    const r = docC.mergeState(state)
    expect(r.put.filter((x) => x.typeName === 'shape')).toHaveLength(1)
  })
})
