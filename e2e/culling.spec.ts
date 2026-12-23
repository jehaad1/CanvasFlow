import { expect, test } from './fixtures'

/**
 * Shapes outside the view are unmounted, and the ones just outside it are mounted over the next frames. After every painted frame of
 * a moving camera, whatever touches the view must be in the page; once the camera rests, the whole margin must be.
 */
test.describe('culling', () => {
  test('no painted frame misses a shape in view, and the margin is complete at rest', async ({ app }) => {
    test.setTimeout(180_000)
    const { page } = app
    const report = await page.evaluate(async () => {
      const w = window as any
      const e = w.editor
      const root = document.querySelector('.cf-root')!
      const first = e.currentPageId
      const fill = () => {
        const cols = 60
        const frames = e.createShapes(Array.from({ length: 12 }, (_, i) => ({ type: 'frame', x: (i % 4) * 2100 + 300, y: Math.floor(i / 4) * 1500 + 200, props: { w: 900, h: 700 } })))
        e.createShapes(
          Array.from({ length: 3000 }, (_, i) => {
            const at = { x: (i % cols) * 140, y: Math.floor(i / cols) * 90, rotation: i % 7 ? 0 : 0.6 }
            if (i % 5 === 1) return { ...at, type: 'text', props: { text: `Label ${i}` } }
            if (i % 5 === 2) return { ...at, type: 'arrow', props: { start: { x: 0, y: 0 }, end: { x: 90, y: 40 } } }
            return { ...at, type: 'geo', parentId: i % 11 ? undefined : (frames ?? [])[i % 12], props: { geo: i % 2 ? 'ellipse' : 'rectangle', w: 90, h: 60, text: i % 9 ? '' : `Box ${i}` } }
          }),
        )
      }
      fill()
      const second = e.createPage('two')
      e.setCurrentPage(second)
      fill()
      e.selectNone()

      // Every shape of the page, tested one by one: the reference does not use the index the renderer uses.
      const touching = (margin: number) => {
        const v = e.getViewportPageBounds()
        const m = margin / e.zoom
        const hits = new Set<string>()
        for (const s of e.getCurrentPageShapes()) {
          const b = e.getShapeVisualPageBounds(s)
          if (!(b.x + b.w < v.x - m || v.x + v.w + m < b.x || b.y + b.h < v.y - m || v.y + v.h + m < b.y)) hits.add(s.id)
        }
        // A frame clips what is in it: a child is in the page only when its frame is.
        const drawn = (id: string): boolean => {
          const s = e.getShape(id)
          return hits.has(id) && (s.parentId === s.pageId || drawn(s.parentId))
        }
        return [...hits].filter(drawn)
      }
      const inPage = () => new Set(Array.from(root.querySelectorAll('.cf-shapes .cf-shape'), (el) => el.getAttribute('data-shape-id')!))
      const problems: string[] = []
      let frames = 0
      let late = 0
      /** The page as it was just painted: a task right after the frame. */
      const painted = async (what: string) => {
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
        frames++
        const have = inPage()
        const want = touching(0)
        const gone = want.filter((id) => !have.has(id))
        if (gone.length) problems.push(`${what}: ${gone.length} of ${want.length} shapes in view missing`)
        const camera = `scale(${e.camera.z}) translate(${e.camera.x} ${e.camera.y})`
        if (root.querySelector('.cf-camera')!.getAttribute('transform') !== camera) problems.push(`${what}: painted with an old camera`)
        if (touching(400).some((id) => !have.has(id))) late++
      }
      let slowest = 0
      const rest = async (what: string) => {
        let n = 0
        for (; ; n++) {
          const have = inPage()
          const want = touching(400)
          if (want.length === have.size && want.every((id) => have.has(id))) break
          if (n === 60) {
            problems.push(`${what}: margin incomplete at rest, ${have.size} of ${want.length}`)
            break
          }
          await painted(`${what}, resting`)
        }
        slowest = Math.max(slowest, n)
      }
      const wheel = (o: WheelEventInit) => root.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 640, clientY: 400, ...o }))

      e.setCamera({ x: -2000, y: -1500, z: 1 })
      await painted('start')
      await rest('start')
      for (let i = 0; i < 24; i++) {
        wheel({ deltaX: i < 12 ? 700 : -900, deltaY: i % 2 ? 450 : -300 })
        await painted(`fast pan ${i}`)
      }
      await rest('fast pan')
      for (let i = 0; i < 24; i++) {
        wheel({ deltaY: i < 16 ? 12 : -12, ctrlKey: true })
        await painted(`zoom ${i}`)
      }
      await rest('zoom')
      e.zoomToFit({ animate: false })
      await painted('zoom to fit')
      await rest('zoom to fit')
      for (const [page, x, y] of [[first, -3000, -900], [second, -500, -2500], [first, -6000, -3000]] as const) {
        e.setCurrentPage(page)
        e.setCamera({ x, y, z: 0.8 })
        await painted('go to page')
      }
      await rest('go to page')
      // Following a peer sets the camera to wherever the peer is, while shapes are edited and change parents.
      const frame = e.getCurrentPageShapes().find((s: any) => s.type === 'frame')
      for (let i = 0; i < 24; i++) {
        e.setCamera({ x: -((i * 1777) % 7000), y: -((i * 911) % 3600), z: 0.4 + ((i * 7) % 10) / 10 })
        const some = e.getCurrentPageShapes().filter((s: any) => s.type === 'geo').slice(i * 9, i * 9 + 9)
        if (i % 3 === 0) e.reparentShapes(some.map((s: any) => s.id), i % 2 ? frame.id : e.currentPageId)
        if (i % 3 === 1) e.updateShapes(some.map((s: any) => ({ id: s.id, x: s.x + 60 })))
        await painted(`jump ${i}`)
      }
      await rest('jumps')
      return { problems, frames, late, slowest }
    })
    expect(report.problems).toEqual([])
    // The margin did come later in some of those frames, or this test shows nothing.
    expect(report.late).toBeGreaterThan(5)
    console.log(`[${app.browserName}] ${report.frames} painted frames, ${report.late} with a margin still to come, at most ${report.slowest} frames until it was complete`)
  })
})
