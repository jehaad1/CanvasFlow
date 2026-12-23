// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inlineFonts } from '../../src/dom'

const styles: HTMLStyleElement[] = []
const css = (text: string) => {
  const el = document.createElement('style')
  el.textContent = text
  document.head.appendChild(el)
  styles.push(el)
}
afterEach(() => {
  styles.splice(0).forEach((s) => s.remove())
  vi.unstubAllGlobals()
})

const svg = (family: string, text = 'Hello') => `<svg xmlns="http://www.w3.org/2000/svg"><defs></defs><text font-family="${family}" font-size="20">${text}</text></svg>`
const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4])
const okFetch = (log: string[] = []) =>
  vi.fn(async (url: string) => {
    log.push(String(url))
    return { ok: true, headers: { get: () => null }, blob: async () => new Blob([bytes]) }
  })

describe('inlineFonts', () => {
  it('embeds the @font-face of a family the picture uses as a data: URL, resolved against the page, and nothing else', async () => {
    css(`@font-face{font-family:"Virgil";src:url(/fonts/virgil.woff2) format("woff2"),url(/fonts/virgil.woff) format("woff");font-weight:400}
         @font-face{font-family:"Unused";src:url(/fonts/unused.woff2) format("woff2")}`)
    const log: string[] = []
    vi.stubGlobal('fetch', okFetch(log))
    const out = await inlineFonts(svg('&quot;Virgil&quot;, cursive'))
    expect(log).toHaveLength(1)
    expect(log[0]).toMatch(/\/fonts\/virgil\.woff2$/)
    expect(out).toMatch(/<defs><style><!\[CDATA\[@font-face\{font-family:"Virgil";src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\);font-weight:400\}\]\]><\/style><\/defs>/)
    expect(out).not.toContain('Unused')
    expect(out).toContain('<text font-family="&quot;Virgil&quot;, cursive"')
  })

  it('reads rules nested in @media/@supports, skips a medium that does not apply, and only the subsets the text needs', async () => {
    css(`@font-face{font-family:Latin;src:url(a.woff2);unicode-range:U+0000-00FF,U+0131}
         @font-face{font-family:Latin;src:url(b.woff2);unicode-range:U+0400-04FF}
         @supports (display:grid){@font-face{font-family:Latin;src:url(c.woff2);unicode-range:U+4??}}
         @media print{@font-face{font-family:Latin;src:url(print.woff2)}}`)
    const log: string[] = []
    vi.stubGlobal('fetch', okFetch(log))
    const out = await inlineFonts(svg('Latin, sans-serif', 'abc'))
    expect(log.map((u) => u.split('/').pop())).toEqual(['a.woff2'])
    expect((out.match(/@font-face/g) ?? []).length).toBe(1)
    // Cyrillic text brings the Cyrillic subset (U+0400-04FF) and the wildcard range (U+4??) with it.
    log.length = 0
    await inlineFonts(svg('Latin', 'Привет'))
    expect(log.map((u) => u.split('/').pop()).sort()).toEqual(['b.woff2', 'c.woff2'])
  })

  it('keeps a data: source as it is and falls back to the next source when one fails', async () => {
    css(`@font-face{font-family:Emb;src:url(data:font/woff2;base64,AAAA) format("woff2")}
         @font-face{font-family:Flaky;src:url(first.woff2) format("woff2"),url(second.woff) format("woff")}`)
    const fetchMock = vi.fn(async (url: string) =>
      String(url).endsWith('first.woff2') ? { ok: false, headers: { get: () => null }, blob: async () => new Blob([]) } : { ok: true, headers: { get: () => null }, blob: async () => new Blob([bytes]) },
    )
    vi.stubGlobal('fetch', fetchMock)
    const out = await inlineFonts(svg('Emb, Flaky'))
    expect(out).toContain('src:url(data:font/woff2;base64,AAAA)')
    expect(out).toMatch(/font-family:"Flaky";src:url\(data:font\/woff;base64,[^)]+\) format\("woff"\)/)
  })

  it('does not embed a data: source that could end the style block (nothing but base64 goes into the markup)', async () => {
    css(`@font-face{font-family:Evil;src:url("data:font/woff2;base64,AAAA]]></style><script>1</script>") format("woff2")}`)
    vi.stubGlobal('fetch', okFetch())
    const doc = svg('Evil')
    const out = await inlineFonts(doc)
    expect(out).not.toContain('<script>')
    expect(out).toBe(doc)
  })

  it('is bounded: a file past the size cap, a failing fetch and a stalled one leave the picture as it was', async () => {
    css(`@font-face{font-family:Big;src:url(big.woff2) format("woff2")}`)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, headers: { get: () => '99999999' }, blob: async () => new Blob([bytes]) })))
    const doc = svg('Big')
    expect(await inlineFonts(doc, { maxFontBytes: 1000 })).toBe(doc)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await inlineFonts(doc)).toBe(doc)
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const t = Date.now()
    expect(await inlineFonts(doc, { timeoutMs: 40 })).toBe(doc)
    expect(Date.now() - t).toBeLessThan(2000)
  })

  it('a font that never ends, or stalls, takes no room from those that fit', async () => {
    const all = ['endless', 'stalled', 'one', 'two', 'three']
    css(all.map((n) => `@font-face{font-family:${n};src:url(${n}.woff2) format("woff2")}`).join(''))
    let stopped = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const name = String(url).split('/').pop()!.replace('.woff2', '')
      let n = 0
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 0))
          if (init.signal!.aborted) return c.error(new Error('aborted'))
          if (name === 'stalled' && n === 4) return new Promise<void>((_r, no) => init.signal!.addEventListener('abort', () => no(new Error('aborted'))))
          if (name !== 'endless' && n++ === 4) return c.close()
          c.enqueue(new Uint8Array(1000))
        },
        cancel: () => void (stopped ||= name === 'endless'),
      }, { highWaterMark: 0 })
      return new Response(body)
    }))
    // The three good ones fill the total to the last byte.
    const out = await inlineFonts(svg(all.join(', ')), { maxFontBytes: 50_000, maxTotalBytes: 12_000, timeoutMs: 1000 })
    expect(all.filter((n) => out.includes(`font-family:"${n}"`))).toEqual(['one', 'two', 'three'])
    expect(stopped).toBe(true)
  })

  it('keeps the fonts that arrived before the timeout', async () => {
    css(`@font-face{font-family:Fast;src:url(fast.woff2) format("woff2")}@font-face{font-family:Slow;src:url(slow.woff2) format("woff2")}`)
    vi.stubGlobal('fetch', vi.fn((url: string) => (String(url).endsWith('slow.woff2') ? new Promise(() => {}) : Promise.resolve({ ok: true, headers: { get: () => null }, blob: async () => new Blob([bytes]) }))))
    const out = await inlineFonts(svg('Fast, Slow'), { timeoutMs: 60 })
    expect(out).toContain('font-family:"Fast"')
    expect(out).not.toContain('font-family:"Slow"')
  })

  it('does nothing without a matching rule, without defs, and caps how many faces it embeds', async () => {
    css(`@font-face{font-family:A;src:url(a.woff2)}@font-face{font-family:B;src:url(b.woff2)}@font-face{font-family:C;src:url(c.woff2)}`)
    const log: string[] = []
    vi.stubGlobal('fetch', okFetch(log))
    const plain = svg('Helvetica')
    expect(await inlineFonts(plain)).toBe(plain)
    expect(await inlineFonts('<svg><text font-family="A">x</text></svg>')).toBe('<svg><text font-family="A">x</text></svg>')
    expect(log).toHaveLength(0)
    const out = await inlineFonts(svg('A, B, C'), { maxFaces: 2 })
    expect((out.match(/@font-face/g) ?? []).length).toBe(2)
  })
})
