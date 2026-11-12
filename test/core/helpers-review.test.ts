import { describe, expect, it, vi } from 'vitest'
import { normalizeAngle, snapAngle, TAU } from '../../src/core/math/utils'
import { Emitter } from '../../src/core/utils/emitter'
import { formatShortcut, matchShortcut, parseShortcut } from '../../src/core/actions/shortcuts'
import { ActionRegistry } from '../../src/core/actions/ActionRegistry'
import { isCanvasFlowContent, parseContent, remapContent } from '../../src/core/editor/content'
import type { CanvasFlowContent } from '../../src/core/editor/content'
import { migrateSnapshot, parseFile, SCHEMA_VERSION } from '../../src/core/editor/migrations'
import { captureTransform, computeResize, resizeShapes } from '../../src/core/editor/transforms'
import type { ShapeRecord } from '../../src/core/store/records'
import { isValidIndexKey } from '../../src/core/utils/fractional-index'
import { TestEditor } from './helpers'

const keyEvent = (key: string, code: string, m: { shift?: boolean; alt?: boolean; ctrl?: boolean; meta?: boolean } = {}) => ({
  key,
  code,
  shiftKey: !!m.shift,
  altKey: !!m.alt,
  ctrlKey: !!m.ctrl,
  metaKey: !!m.meta,
})

describe('math utils', () => {
  it('normalizeAngle stays inside [0, TAU) for tiny negative angles', () => {
    const a = normalizeAngle(-1e-20)
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(TAU)
  })

  it('snapAngle with a zero step returns the angle instead of NaN', () => {
    expect(snapAngle(1.234, 0)).toBe(1.234)
  })
})

describe('Emitter', () => {
  it('does not call a listener that was removed by an earlier listener in the same emit', () => {
    const em = new Emitter<{ x: number }>()
    const second = vi.fn()
    let off2 = () => {}
    em.on('x', () => off2())
    off2 = em.on('x', second)
    em.emit('x', 1)
    expect(second).not.toHaveBeenCalled()
  })
})

describe('shortcuts', () => {
  it('matches the typed character first on non-QWERTY layouts', () => {
    const r = parseShortcut('r')
    const p = parseShortcut('p')
    // Dvorak: the physical R key (KeyR) types "p".
    const e = keyEvent('p', 'KeyR')
    expect(matchShortcut(p, e, false)).toBe(true)
    expect(matchShortcut(r, e, false)).toBe(false)
  })

  it('still falls back to the physical key for non-Latin layouts and Option characters', () => {
    expect(matchShortcut(parseShortcut('a'), keyEvent('ش', 'KeyA'), false)).toBe(true)
    expect(matchShortcut(parseShortcut('alt+a'), keyEvent('å', 'KeyA', { alt: true }), true)).toBe(true)
    expect(matchShortcut(parseShortcut('shift+1'), keyEvent('!', 'Digit1', { shift: true }), false)).toBe(true)
  })

  it('does not throw when a key event has no key (browser autofill)', () => {
    const e = { ...keyEvent('a', 'KeyA'), key: undefined as unknown as string }
    expect(() => matchShortcut(parseShortcut('a'), e, false)).not.toThrow()
  })

  it('formats modifiers in platform order', () => {
    expect(formatShortcut('mod+shift+z', false)).toBe('Ctrl+Shift+Z')
    expect(formatShortcut('mod+alt+c', false)).toBe('Ctrl+Alt+C')
    expect(formatShortcut('mod+shift+z', true)).toBe('⇧⌘Z')
  })
})

describe('ActionRegistry', () => {
  it('unregisters an action after the user rebinds its shortcut', () => {
    const t = new TestEditor()
    const reg = new ActionRegistry(t.editor)
    const off = reg.register({ id: 'x', label: 'X', kbd: 'ctrl+9', run: () => {} })
    reg.rebind('x', 'ctrl+8')
    off()
    expect(reg.get('x')).toBeUndefined()
  })

  it('lets a held key through to tools when its action is disabled (same as the first press)', () => {
    const t = new TestEditor()
    const reg = new ActionRegistry(t.editor)
    reg.register({ id: 'off', label: 'Off', kbd: 'q', enabled: () => false, run: () => {} })
    const base = { type: 'keyboard' as const, key: 'q', code: 'KeyQ', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
    expect(reg.handleKeyboard({ ...base, name: 'key_down' })).toBe(false)
    expect(reg.handleKeyboard({ ...base, name: 'key_repeat' })).toBe(false)
  })

  it('big nudges still move shapes when the grid size is zero', () => {
    const t = new TestEditor()
    const id = t.rect(0, 0)
    t.editor.setSelectedIds([id])
    t.editor.updateDocument({ gridSize: 0 })
    t.editor.updateState({ gridSnap: true })
    t.editor.actions.run('nudge-right-big')
    expect(t.editor.getShape(id)!.x).toBe(10)
  })
})

describe('content', () => {
  const shape = (id: string, extra: Partial<ShapeRecord> = {}): ShapeRecord =>
    ({ id, typeName: 'shape', type: 'geo', pageId: 'p', parentId: 'p', index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false, groupIds: [], props: { w: 10, h: 10 }, meta: {}, ...extra }) as ShapeRecord

  it('remaps content that has no bindings or assets arrays', () => {
    const c = { kind: 'canvasflow/content', version: 1, shapes: [shape('a')] } as unknown as CanvasFlowContent
    expect(() => remapContent(c, 'page:1')).not.toThrow()
    expect(remapContent(c, 'page:1').bindings).toEqual([])
  })

  it('parseContent normalizes partial documents', () => {
    const c = parseContent(JSON.stringify({ kind: 'canvasflow/content', shapes: [shape('a')] }))!
    expect(Array.isArray(c.bindings)).toBe(true)
    expect(Array.isArray(c.assets)).toBe(true)
    expect(isCanvasFlowContent(c)).toBe(true)
  })

  it('gives duplicate ids one record only and drops junk entries', () => {
    const c = { kind: 'canvasflow/content', version: 1, shapes: [shape('a'), shape('a'), null, 5, { id: 3 }, shape('b', { groupIds: undefined as unknown as string[] })], bindings: [], assets: [] } as unknown as CanvasFlowContent
    const { shapes } = remapContent(c, 'page:1')
    expect(shapes).toHaveLength(2)
    expect(new Set(shapes.map((s) => s.id)).size).toBe(2)
    expect(shapes[1]!.groupIds).toEqual([])
  })

  it('never lets pasted data change a record kind', () => {
    const c = { kind: 'canvasflow/content', version: 1, shapes: [shape('a', { typeName: 'page' as unknown as 'shape' })], bindings: [], assets: [] } as CanvasFlowContent
    expect(remapContent(c, 'page:1').shapes[0]!.typeName).toBe('shape')
  })

  it('breaks parent cycles so pasted shapes cannot loop the hierarchy', () => {
    const c = { kind: 'canvasflow/content', version: 1, shapes: [shape('a', { parentId: 'b' }), shape('b', { parentId: 'a' }), shape('c', { parentId: 'c' })], bindings: [], assets: [] } as CanvasFlowContent
    const { shapes } = remapContent(c, 'page:1')
    const byId = new Map(shapes.map((s) => [s.id, s]))
    for (const s of shapes) {
      let cur: ShapeRecord | undefined = s
      let steps = 0
      while (cur && cur.parentId !== 'page:1') {
        cur = byId.get(cur.parentId)
        if (++steps > shapes.length) throw new Error('cycle')
      }
    }
  })

  it('pasting content without bindings or assets into an editor does not throw', () => {
    const t = new TestEditor()
    const id = t.rect(10, 10)
    const full = t.editor.getContent([id])!
    const partial = parseContent(JSON.stringify({ kind: full.kind, shapes: full.shapes }))!
    expect(() => t.editor.putContent(partial)).not.toThrow()
    expect(t.editor.getCurrentPageShapes()).toHaveLength(2)
  })
})

describe('migrations', () => {
  it('survives odd schema versions', () => {
    for (const v of [1.5, -3, Number.NaN, '1', null, undefined]) {
      const out = migrateSnapshot({ schemaVersion: v as unknown as number, records: [] })
      expect(out.schemaVersion).toBe(SCHEMA_VERSION)
    }
  })

  it('survives malformed records', () => {
    const records = [null, 5, { id: 'x' }, { id: 's', typeName: 'shape', type: 'arrow' }, { id: 'l', typeName: 'shape', type: 'line' }] as never[]
    expect(() => migrateSnapshot({ schemaVersion: 0, records })).not.toThrow()
    expect(() => migrateSnapshot({ schemaVersion: 1, records })).not.toThrow()
  })

  it('does not throw on a missing snapshot', () => {
    expect(migrateSnapshot(null as never).records).toEqual([])
  })

  it('parseFile only accepts object snapshots', () => {
    expect(parseFile(JSON.stringify({ type: 'canvasflow', snapshot: 'nope' }))).toBeNull()
    expect(parseFile(JSON.stringify({ type: 'canvasflow', snapshot: { schemaVersion: 2, records: [] } }))).not.toBeNull()
  })
})

describe('transforms', () => {
  it('a zero-width selection does not explode when a corner handle is dragged', () => {
    const t = new TestEditor()
    const a = t.rect(100, 100, 0, 50)
    const snap = captureTransform(t.editor, [a])!
    const r = computeResize(snap, 'bottom_right', { x: 100, y: 150 }, { x: 140, y: 190 }, { uniform: false, fromCenter: false })
    expect(r.scaleX).toBe(1)
    expect(r.scaleY).toBeCloseTo(1.8)
  })

  it('a rotated shape turns half a turn when the selection is flipped through both axes', () => {
    const t = new TestEditor()
    const a = t.rect(0, 0, 100, 100)
    const b = t.editor.createShape({ type: 'geo', x: 200, y: 200, rotation: 0.5, props: { w: 100, h: 100, fill: 'solid' } })
    const snap = captureTransform(t.editor, [a, b])!
    expect(snap.rotation).toBe(0)
    const out = resizeShapes(t.editor, snap, { handle: 'bottom_right', scaleX: -1, scaleY: -1, anchor: { x: 0, y: 0 }, isUniform: false, isCreating: false, fromCenter: false })
    const nb = out.find((s) => s.id === b)!
    expect(normalizeAngle(nb.rotation - 0.5)).toBeCloseTo(Math.PI, 5)
  })
})

describe('snapping', () => {
  it('an equal-gap snap that needs no movement still beats the grid', () => {
    const t = new TestEditor()
    t.rect(0, 0, 50, 50)
    t.rect(100, 0, 50, 50)
    t.editor.updateDocument({ gridSize: 30 })
    const { offset } = t.editor.snaps.snapBox({ x: 200, y: 0, w: 50, h: 50 }, [], { objects: true, grid: true })
    expect(offset.x).toBe(0)
  })
})

describe('fractional index', () => {
  it('rejects keys with characters outside the alphabet', () => {
    expect(isValidIndexKey('a1')).toBe(true)
    expect(isValidIndexKey('a1!')).toBe(false)
    expect(isValidIndexKey('a1 b')).toBe(false)
  })
})
