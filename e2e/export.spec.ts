import { expect, test } from './fixtures'
import type { App } from './fixtures'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

async function populate(app: App) {
  await app.draw('r', { x: 300, y: 250 }, { x: 460, y: 350 })
  await app.draw('o', { x: 560, y: 250 }, { x: 700, y: 350 })
  await app.page.mouse.move(400, 500)
  await app.key('t')
  await app.page.mouse.click(400, 500)
  await app.page.keyboard.type('héllo مرحبا 🎉')
  await app.key('Escape')
  await app.frame()
  // Export covers the selection when there is one: select nothing to export the whole page.
  await app.key('Escape')
  expect(await app.selectedIds()).toEqual([])
  await app.frame()
}

test.describe('export', () => {
  test('SVG export is a well-formed document with the shapes in it', async ({ app }) => {
    await populate(app)
    const svg = await app.page.evaluate(() => (window as any).app.exportSvg() as string | null)
    expect(svg).toBeTruthy()
    const info = await app.page.evaluate((src) => {
      const doc = new DOMParser().parseFromString(src, 'image/svg+xml')
      return {
        error: doc.querySelector('parsererror')?.textContent ?? null,
        root: doc.documentElement.nodeName,
        width: doc.documentElement.getAttribute('width'),
        paths: doc.querySelectorAll('path, rect, ellipse').length,
        text: doc.documentElement.textContent,
      }
    }, svg!)
    expect(info.error).toBeNull()
    expect(info.root).toBe('svg')
    expect(Number(info.width)).toBeGreaterThan(100)
    expect(info.paths).toBeGreaterThan(1)
    expect(info.text).toContain('héllo')
    expect(info.text).toContain('مرحبا')
  })

  test('PNG export decodes to an image with drawn pixels', async ({ app }) => {
    await populate(app)
    const result = await app.page.evaluate(async () => {
      const blob: Blob | null = await (window as any).app.exportPng()
      if (!blob) return null
      const bmp = await createImageBitmap(blob)
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const ctx = c.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      const data = ctx.getImageData(0, 0, c.width, c.height).data
      let ink = 0
      const bg = [data[0], data[1], data[2], data[3]]
      for (let i = 0; i < data.length; i += 4) if (data[i] !== bg[0] || data[i + 1] !== bg[1] || data[i + 2] !== bg[2]) ink++
      return { type: blob.type, size: blob.size, w: bmp.width, h: bmp.height, ink }
    })
    expect(result).not.toBeNull()
    expect(result!.type).toBe('image/png')
    expect(result!.size).toBeGreaterThan(500)
    expect(result!.w).toBeGreaterThan(200)
    expect(result!.h).toBeGreaterThan(50)
    expect(result!.ink).toBeGreaterThan(500)
  })

  test('the menu downloads an SVG and a PNG file', async ({ app }) => {
    const { page } = app
    await populate(app)
    const pick = async (label: string) => {
      await page.locator('.cfu-menu-btn').click()
      await page.locator('.cfu-menu-item', { hasText: 'Export image' }).click()
      const download = page.waitForEvent('download')
      await page.locator('.cfu-menu-item', { hasText: new RegExp(`^${label}$`) }).first().click()
      return download
    }
    const svg = await pick('SVG')
    expect(svg.suggestedFilename()).toMatch(/\.svg$/)
    const svgText = readFileSync((await svg.path())!, 'utf8')
    expect(svgText.startsWith('<svg') || svgText.startsWith('<?xml')).toBe(true)

    const png = await pick('PNG')
    expect(png.suggestedFilename()).toMatch(/\.png$/)
    const bytes = readFileSync((await png.path())!)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.length).toBeGreaterThan(500)
  })

  test('exporting an empty page returns nothing and does not throw', async ({ app }) => {
    const r = await app.page.evaluate(async () => ({ svg: (window as any).app.exportSvg(), png: await (window as any).app.exportPng() }))
    expect(r).toEqual({ svg: null, png: null })
  })

  test('a picture that lives at a URL (an uploaded asset) is in the PNG, not a blank box', async ({ app, page }) => {
    // A solid red 40 x 40 PNG, served like an asset store would serve it.
    const b64 = await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 40
      const g = c.getContext('2d')!
      g.fillStyle = '#ff0000'
      g.fillRect(0, 0, 40, 40)
      return c.toDataURL('image/png').split(',')[1]!
    })
    await page.route('**/asset-red.png', (route) => route.fulfill({ contentType: 'image/png', body: Buffer.from(b64, 'base64') }))
    await app.ed((e) => {
      const assetId = e.createAsset({ type: 'image', props: { src: '/asset-red.png', w: 40, h: 40, mimeType: 'image/png', name: 'red' } })
      e.createShape({ type: 'image', x: 0, y: 0, props: { assetId, w: 200, h: 200 } })
      e.selectNone()
    })
    await app.frame(2)
    const red = await page.evaluate(async () => {
      const blob: Blob | null = await (window as any).app.exportPng({ pixelRatio: 1, background: false })
      if (!blob) return -1
      const bmp = await createImageBitmap(blob)
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const g = c.getContext('2d')!
      g.drawImage(bmp, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let n = 0
      for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60 && d[i + 3]! > 200) n++
      return n
    })
    // The picture is 200 x 200 on the board: tens of thousands of red pixels, none when it is left out.
    expect(red).toBeGreaterThan(20_000)
  })
  test('a web font of the page is in the PNG, not a fallback face', async ({ app, page }) => {
    // The icon font that ships with Playwright's trace viewer: its glyph for U+EA60 is a plus sign, a fallback face has none.
    // Its file name carries a content hash that changes between Playwright releases, so it is found by pattern.
    const dir = join(dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'lib/vite/traceViewer')
    const file = existsSync(dir) ? readdirSync(dir).find((f) => /^codicon\..*\.ttf$/.test(f)) : undefined
    test.skip(!file, 'the test font is not installed')
    const ttf = join(dir, file!)
    await page.route('**/e2e-icons.ttf', (route) => route.fulfill({ contentType: 'font/ttf', body: readFileSync(ttf) }))
    await page.addStyleTag({ content: `@font-face{font-family:"Virgil";src:url("/e2e-icons.ttf") format("truetype")}` })
    await app.ed((e) => {
      e.createShape({ type: 'text', x: 0, y: 0, props: { text: '\uEA60', font: 'hand', fontSize: 120 } })
      e.selectNone()
    })
    await page.evaluate(() => document.fonts.load('120px Virgil', '\uEA60'))
    await app.frame(2)
    const shoot = (opts: object) =>
      page.evaluate(async (o) => {
        // Capture the markup the PNG is drawn from.
        const make = URL.createObjectURL
        let markup = ''
        URL.createObjectURL = (b: Blob | MediaSource) => {
          if (b instanceof Blob && b.type.startsWith('image/svg+xml')) void b.text().then((t) => (markup = t))
          return make.call(URL, b)
        }
        try {
          const blob: Blob | null = await (window as any).app.exportPng({ pixelRatio: 1, background: false, ...o })
          const bmp = await createImageBitmap(blob!)
          const c = document.createElement('canvas')
          c.width = bmp.width
          c.height = bmp.height
          const g = c.getContext('2d')!
          g.drawImage(bmp, 0, 0)
          const d = g.getImageData(0, 0, c.width, c.height).data
          let ink = 0
          for (let i = 3; i < d.length; i += 4) if (d[i]! > 128) ink++
          await new Promise((r) => setTimeout(r, 50))
          return { ink, font: /@font-face\{font-family:"Virgil";src:url\(data:font\/ttf;base64,/.test(markup) }
        } finally {
          URL.createObjectURL = make
        }
      }, opts)
    const withFonts = await shoot({})
    const without = await shoot({ inlineFonts: false })
    expect(withFonts.font).toBe(true)
    expect(without.font).toBe(false)
    // The plus sign is a solid shape in the picture; the fallback face draws something else (or nothing) there.
    expect(withFonts.ink).toBeGreaterThan(800)
    expect(withFonts.ink).not.toBe(without.ink)
  })
})
