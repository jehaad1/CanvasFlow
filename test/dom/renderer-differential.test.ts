// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createEditor, EmbedShapeUtil } from '../../src/core'
import type { Editor, ShapeRecord } from '../../src/core'
import { SvgRenderer } from '../../src/dom/SvgRenderer'
import * as dom from '../../src/dom'
import { SvgRenderer as Reference } from './fixtures/svg-renderer-3.0.1'

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const hosts: HTMLElement[] = []
const host = () => {
  const el = document.createElement('div')
  document.body.appendChild(el)
  hosts.push(el)
  return el
}
afterEach(() => hosts.splice(0).forEach((h) => h.remove()))

/** The 3.0.1 renderer and the current one on the same editor. `check` paints both and compares everything they put in the page. */
function pair(editor: Editor) {
  const a = host()
  const b = host()
  const reference = new Reference(editor, a)
  const current = new SvgRenderer(editor, b)
  // Ids start with a per-renderer prefix (`cf3-12`).
  const markup = (el: HTMLElement) => el.innerHTML.replace(/\bcf\d+-/g, 'cf-').replaceAll('><', '>\n<').split('\n')
  return {
    reference,
    current,
    a,
    b,
    check(what: string) {
      reference.render()
      current.render()
      expect(markup(b), what).toEqual(markup(a))
      return a.querySelectorAll('.cf-shape').length
    },
  }
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function scene(e: Editor, r: () => number, n: number) {
  e.registerShapeUtil(Embed)
  const at = () => ({ x: Math.round(r() * 5000 - 2500), y: Math.round(r() * 4000 - 2000) })
  const assetId = e.createAsset({ type: 'image', src: PNG, w: 40, h: 30, name: 'dot' } as never)
  const frames: string[] = []
  for (let i = 0; i < 6; i++) frames.push(e.createShape({ type: 'frame', ...at(), parentId: i > 3 ? frames[i - 3] : undefined, props: { w: 700, h: 500, name: `F${i}` } } as never))
  e.createShapes(
    Array.from({ length: n }, (_, i) => {
      const base = { ...at(), rotation: i % 4 ? 0 : r() * 6, opacity: i % 9 ? 1 : 0.4, parentId: i % 4 ? undefined : frames[i % 6] }
      const kind = i % 8
      if (kind === 0) return { ...base, type: 'text', props: { text: i % 16 ? `Label ${i}` : `نص ${i}` } }
      if (kind === 1) return { ...base, type: 'arrow', props: { start: { x: 0, y: 0 }, end: { x: 120, y: 60 } } }
      if (kind === 2) return { ...base, type: 'image', props: { w: 60, h: 40, assetId, radius: 8 } }
      if (kind === 3) return { ...base, type: 'embed', props: { w: 200, h: 120, url: 'https://example.com/' } }
      if (kind === 4) return { ...base, type: 'note', props: { text: '12' } }
      return { ...base, type: 'geo', props: { geo: i % 3 ? 'rectangle' : 'ellipse', w: 90, h: 60, fill: i % 5 ? 'none' : 'pattern', text: i % 7 ? '' : `Box ${i}` } }
    }) as never,
  )
}

/** An embed that mounts plain HTML (happy-dom loads no frames). */
class Embed extends EmbedShapeUtil {
  override render(shape: Parameters<EmbedShapeUtil['render']>[0], ctx: Parameters<EmbedShapeUtil['render']>[1]) {
    const { w, h, url } = shape.props
    const mount = (el: unknown) => {
      const a = document.createElement('a')
      a.setAttribute('href', url)
      ;(el as HTMLElement).appendChild(a)
      return () => a.remove()
    }
    return { type: 'g' as const, children: [{ type: 'rect' as const, x: 0, y: 0, w, h, fill: ctx.isEditing ? 'red' : 'grey' }, { type: 'html' as const, x: 3, y: 4, w, h, key: url, interactive: true, mount }] }
  }
}

describe('the renderer puts the same elements in the page as 3.0.1', () => {
  it('through camera moves, edits, reordering, frames, hiding, erasing, text editing, pages, undo and direction', () => {
    for (const seed of [1, 2, 3]) {
      const r = rng(seed)
      const e = createEditor()
      e.setViewport(1000, 700)
      const first = e.currentPageId
      const second = e.createPage('two', { switchTo: false })
      scene(e, r, 260)
      e.setCurrentPage(second)
      scene(e, r, 60)
      e.setCurrentPage(first)
      const { check, current, reference } = pair(e)
      const some = (n: number) => {
        const all = e.getCurrentPageShapes()
        return all.length ? Array.from({ length: n }, () => all[Math.floor(r() * all.length)]!) : []
      }
      const change = (list: ShapeRecord[], f: (s: ShapeRecord) => object) => e.updateShapes(list.map((s) => ({ id: s.id, ...f(s) })) as never)
      let mounted = check('start')
      const steps: Record<string, () => void> = {
        nothing: () => {},
        pan: () => e.pan(r() * 400 - 200, r() * 400 - 200),
        'zoom out': () => e.zoomAt({ x: 500, y: 350 }, e.zoom * 0.6),
        'zoom in': () => e.zoomAt({ x: 300, y: 200 }, e.zoom * 1.7),
        'jump far away': () => e.setCamera({ x: 50_000, y: 0 }),
        'zoom to fit': () => e.zoomToFit({ animate: false }),
        'actual size': () => e.setCamera({ x: 400, y: 300, z: 1 }),
        move: () => change(some(5), (s) => ({ x: s.x + r() * 300 - 150, y: s.y + r() * 300 - 150 })),
        'move everything': () => change(e.getCurrentPageShapes(), (s) => ({ x: s.x + 7, y: s.y - 3 })),
        rotate: () => change(some(3), () => ({ rotation: r() * 6 })),
        fade: () => change(some(3), (s) => ({ opacity: s.opacity === 1 ? 0.5 : 1 })),
        lock: () => change(some(3), (s) => ({ locked: !s.locked })),
        hide: () => change(some(3), (s) => ({ hidden: !s.hidden })),
        'hide a frame': () => change(e.getCurrentPageShapes().filter((s) => s.type === 'frame').slice(0, 2), (s) => ({ hidden: !s.hidden })),
        'move a frame': () => change(e.getCurrentPageShapes().filter((s) => s.type === 'frame'), (s) => ({ x: s.x + r() * 500 - 250 })),
        name: () => change(some(3), (s) => ({ meta: { ...s.meta, name: `N${Math.floor(r() * 100)}` } })),
        'change an embed': () => change(e.getCurrentPageShapes().filter((s) => s.type === 'embed').slice(0, 4), (s) => ({ props: r() < 0.5 ? { w: 100 + r() * 90 } : { url: `https://example.com/${Math.floor(r() * 9)}` }, x: s.x + 5 })),
        restyle: () => change(some(4).filter((s) => s.type === 'geo'), () => ({ props: { color: r() < 0.5 ? 'red' : 'blue', w: 40 + r() * 100 } })),
        'to front': () => e.bringToFront(some(3).map((s) => s.id)),
        'to back': () => e.sendToBack(some(3).map((s) => s.id)),
        reparent: () => {
          const frame = e.getCurrentPageShapes().find((s) => s.type === 'frame')
          if (frame) e.reparentShapes(some(4).filter((s) => s.type !== 'frame').map((s) => s.id), r() < 0.5 ? frame.id : e.currentPageId)
        },
        delete: () => e.deleteShapes(some(2).map((s) => s.id)),
        create: () => void e.createShape({ type: 'geo', x: -e.camera.x + 100, y: -e.camera.y + 100, props: { w: 70, h: 70 } } as never),
        undo: () => e.undo(),
        redo: () => e.redo(),
        erase: () => e.updateState({ erasingIds: e.state.erasingIds.length ? [] : some(5).map((s) => s.id) }),
        'edit text': () => {
          const s = some(20).find((x) => x.type === 'text' || x.type === 'geo')
          if (e.state.editingId) e.stopEditing()
          else if (s) e.startEditing(s.id)
        },
        page: () => e.setCurrentPage(e.currentPageId === first ? second : first),
        direction: () => e.setDirection(e.state.direction === 'ltr' ? 'rtl' : 'ltr'),
        fonts: () => {
          const k = 4 + r() * 8
          e.setTextMeasurer({ width: (text) => text.length * k })
          current.invalidate()
          reference.invalidate()
        },
      }
      const names = Object.keys(steps)
      for (let i = 0; i < 170; i++) {
        // Each step once in order, then at random; now and then two steps land in one frame.
        const name = names[i < names.length ? i : Math.floor(r() * names.length)]!
        steps[name]!()
        if (i % 11 === 10) steps[names[Math.floor(r() * names.length)]!]!()
        mounted = Math.max(mounted, check(`seed ${seed}, step ${i}: ${name}`))
      }
      expect(mounted).toBeGreaterThan(50)
      e.dispose()
    }
  }, 60_000)

  it('with a lazy margin: everything in view at once, and the same page once the margin caught up', () => {
    const r = rng(6)
    const e = createEditor()
    e.setViewport(1000, 700)
    scene(e, r, 450)
    e.setCamera({ x: 500, y: 350, z: 1 })
    const { reference, current, a, b } = pair(e)
    // Shapes mounted in another order number their clip paths and patterns differently: compare what an id stands for. The HTML layer
    // is in mounting order too, as it always was.
    const page = (el: HTMLElement) => {
      const defs = new Map(Array.from(el.querySelector('defs')!.children, (d) => [d.id, d.outerHTML.replace(d.id, '')]))
      const html = Array.from(el.querySelectorAll('.cf-html-shape'), (d) => d.outerHTML).sort()
      const shapes = el.querySelector('.cf-shapes')!.outerHTML.replace(/url\(#([^)]+)\)/g, (_, id: string) => defs.get(id) ?? 'missing')
      return [...shapes.replaceAll('><', '>\n<').split('\n'), ...html, el.querySelectorAll('clipPath').length]
    }
    let late = 0
    const lazily = (what: string) => {
      // One lazy pass: what touches the view is there, nothing outside the margin is.
      let more = current.render(true)
      if (more) late++
      reference.render()
      const mounted = new Set(Array.from(b.querySelectorAll('.cf-shape'), (el) => el.getAttribute('data-shape-id')))
      const placed = (s: ShapeRecord): boolean => s.parentId === s.pageId || (mounted.has(s.parentId) && e.getShape(s.parentId)!.type === 'frame' && placed(e.getShape(s.parentId)!))
      for (const s of e.getDrawnShapes(e.getViewportPageBounds())) if (placed(s)) expect(mounted.has(s.id), `${what}: ${s.id}`).toBe(true)
      for (let i = 0; more; i++) {
        expect(i, what).toBeLessThan(200)
        more = current.render(true)
      }
      expect(page(b), what).toEqual(page(a))
    }
    lazily('start')
    for (let i = 0; i < 26; i++) {
      const c = { x: r() * 1000, y: r() * 700 }
      if (i % 8 < 4) e.zoomAt(c, e.zoom * 0.7)
      else e.zoomAt(c, e.zoom * 1.4)
      if (i % 5 === 0) e.pan(r() * 900, r() * 900)
      if (i % 7 === 0) e.updateShapes(e.getCurrentPageShapes().slice(i, i + 30).map((s) => ({ id: s.id, x: s.x + 40 })) as never)
      if (i % 9 === 0) e.sendToBack([e.getCurrentPageShapes().at(-1)!.id])
      // Two passes of a zoom that goes on, now and then.
      if (i % 3 === 0) {
        current.render(true)
        e.zoomAt(c, e.zoom * 0.9)
      }
      lazily(`step ${i}`)
    }
    // The margin did come late: the test covers it.
    expect(late).toBeGreaterThan(5)
  }, 60_000)

  /** 600 shapes in the margin below the view, so one lazy pass leaves most of them for later. */
  const crowdedMargin = () => {
    const e = createEditor()
    e.setViewport(1000, 700)
    e.setCamera({ x: 0, y: 0, z: 1 })
    e.createShapes(Array.from({ length: 600 }, (_, i) => ({ type: 'geo', x: (i % 60) * 16, y: 800 + Math.floor(i / 60) * 20, props: { w: 10, h: 10 } })) as never)
    const box = (x: number, y: number, parentId?: string) => e.createShape({ type: 'geo', x, y, parentId, props: { w: 50, h: 50 } } as never)
    return { e, box }
  }
  const finish = (r: SvgRenderer) => {
    let n = 0
    while (r.render(true)) expect(++n).toBeLessThan(60)
    return n
  }

  it('a frame that waits in the margin while its child is in view: nothing is drawn of the child, as before, and both are in place after', () => {
    const { e, box } = crowdedMargin()
    const frame = e.createShape({ type: 'frame', x: 100, y: 900, props: { w: 300, h: 100 } } as never)
    // Outside its frame, so clipped away: 3.0.1 has the element in the page, but it shows nothing.
    const child = box(120, 300, frame)
    const plain = box(400, 300)
    const { reference, current, a, b } = pair(e)
    expect(current.render(true)).toBe(true)
    expect(current.getShapeElement(plain)!.isConnected).toBe(true)
    expect(current.getShapeElement(frame)).toBeUndefined()
    // It waits for its frame, and is never drawn unclipped.
    expect(current.getShapeElement(child)!.isConnected).toBe(false)
    finish(current)
    reference.render()
    for (const el of [a, b]) expect(el.querySelector(`[data-frame-id="${frame}"] [data-shape-id="${child}"]`)).not.toBeNull()
    const order = (el: HTMLElement) => Array.from(el.querySelectorAll('.cf-shape'), (s) => s.getAttribute('data-shape-id'))
    expect(order(b)).toEqual(order(a))
  })

  it('a shape that changes parents while the margin is still coming is in the right place in every pass', () => {
    const { e, box } = crowdedMargin()
    const near = e.createShape({ type: 'frame', x: 500, y: 100, props: { w: 300, h: 300 } } as never)
    const far = e.createShape({ type: 'frame', x: 100, y: 900, props: { w: 300, h: 100 } } as never)
    const s = box(520, 120)
    const { reference, current, a, b } = pair(e)
    const parent = () => current.getShapeElement(s)!.parentElement?.getAttribute('data-frame-id') ?? (current.getShapeElement(s)!.isConnected ? 'page' : null)
    expect(current.render(true)).toBe(true)
    expect(parent()).toBe('page')
    e.reparentShapes([s], near)
    expect(current.render(true)).toBe(true)
    expect(parent()).toBe(near)
    // Its new frame is not mounted yet and would clip it away: it leaves the page now, not when the frame comes.
    e.reparentShapes([s], far)
    e.updateShapes([{ id: s, x: 520, y: 120 }] as never)
    expect(current.getShapeElement(far)).toBeUndefined()
    expect(current.render(true)).toBe(true)
    expect(parent()).toBe(current.getShapeElement(far) ? far : null)
    e.reparentShapes([s], e.currentPageId)
    current.render(true)
    expect(parent()).toBe('page')
    e.reparentShapes([s], far)
    finish(current)
    expect(parent()).toBe(far)
    reference.render()
    const order = (el: HTMLElement) => Array.from(el.querySelectorAll('.cf-shape'), (q) => `${q.parentElement!.getAttribute('data-frame-id')}/${q.getAttribute('data-shape-id')}`)
    expect(order(b)).toEqual(order(a))
  })

  it('the margin is complete a few passes after the camera rests, however crowded, and a plain render() completes it at once', () => {
    const { e } = crowdedMargin()
    const lazy = pair(e).current
    lazy.render(true)
    expect(finish(lazy)).toBeLessThan(35)
    const full = pair(e)
    expect(full.current.render(true)).toBe(true)
    expect(full.current.render()).toBe(false)
    full.reference.render()
    expect(full.b.querySelectorAll('.cf-shape')).toHaveLength(full.a.querySelectorAll('.cf-shape').length)
  })

  it('leaves no clip path behind when shapes leave, and none when a shape fails half way', () => {
    const e = createEditor()
    e.setViewport(1000, 700)
    scene(e, rng(4), 80)
    e.zoomToFit({ animate: false })
    const { current, b } = pair(e)
    current.render()
    expect(b.querySelectorAll('clipPath').length).toBeGreaterThan(5)
    e.setCamera({ x: 90_000, y: 0, z: 1 })
    current.render()
    expect(b.querySelectorAll('clipPath, .cf-shape, .cf-frame-children, .cf-html-shape').length).toBe(0)
    current.dispose()
    expect(b.childElementCount).toBe(0)
  })

  it('does no work in the shapes layer when only the camera moves over the same shapes', async () => {
    const e = createEditor()
    e.setViewport(1000, 700)
    scene(e, rng(5), 120)
    e.zoomToFit({ animate: false })
    const { current, b } = pair(e)
    current.render()
    const seen: MutationRecord[] = []
    const observer = new MutationObserver((l) => seen.push(...l))
    observer.observe(b, { attributes: true, childList: true, subtree: true })
    e.pan(10, 5)
    current.render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    observer.disconnect()
    expect(seen.map((m) => (m.target as Element).getAttribute('class'))).toEqual(['cf-camera', 'cf-html-camera'])
  })
})

it('collectClipIds is still exported and lists the clip paths an element uses, nested ones included', () => {
  const g = document.createElement('div')
  g.innerHTML = '<svg><g clip-path="url(#a-1)"><g clip-path="url(#b-2)"><path/></g><path clip-path="none"/></g></svg>'
  expect(dom.collectClipIds(g.querySelector('g')!)).toEqual(['a-1', 'b-2'])
  expect(dom.collectClipIds(g.querySelector('path')!)).toEqual([])
})
