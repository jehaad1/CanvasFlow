/** A picture in a document can point at a server that never stops sending: the export must stop reading, not collect it all. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inlineImages } from '../../src/dom/export'

const MB = 1024 * 1024
const real = { fetch: globalThis.fetch, reader: (globalThis as { FileReader?: unknown }).FileReader }
class Reader {
  result = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readAsDataURL(b: Blob) {
    void b.arrayBuffer().then((a) => {
      this.result = `data:${b.type};base64,${Buffer.from(a).toString('base64')}`
      this.onload?.()
    })
  }
}
afterEach(() => {
  globalThis.fetch = real.fetch
  ;(globalThis as { FileReader?: unknown }).FileReader = real.reader
})

type Sent = { mb: number; stopped: boolean }
/**
 * Pictures by name, each sent in pieces of 1 MB without saying how many: `mb` of them (Infinity: it never stops), and with `stall`
 * nothing more after that many, the connection left open.
 */
function serve(pictures: Record<string, { mb: number; stall?: number }>) {
  ;(globalThis as { FileReader?: unknown }).FileReader = Reader
  const piece = new Uint8Array(MB)
  const sent: Record<string, Sent> = {}
  let held = 0
  const peak = { mb: 0 }
  globalThis.fetch = vi.fn(async (u: unknown, init?: RequestInit) => {
    const name = String(u).split('/').pop()!
    const p = pictures[name]!
    const s: Sent = (sent[name] = { mb: 0, stopped: false })
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 0))
        if (init?.signal?.aborted) return c.error(new Error('aborted'))
        if (s.mb === p.stall) return new Promise<void>((_r, no) => init!.signal!.addEventListener('abort', () => no(new Error('aborted'))))
        if (s.mb === p.mb) return c.close()
        s.mb++
        peak.mb = Math.max(peak.mb, ++held)
        c.enqueue(piece)
      },
      cancel: () => {
        s.stopped = true
        held -= s.mb
      },
    }, { highWaterMark: 0 })
    return new Response(body, { headers: { 'content-type': 'image/png' } })
  }) as never
  return { sent, peak }
}
const picture = (u: string) => `<image href="https://img.example/${u}" />`
const names = (n: number, p: string) => Array.from({ length: n }, (_, i) => p + i)
/** Which of the pictures were embedded. */
const embedded = (all: string[], out: string) => all.filter((n) => !out.includes(`https://img.example/${n}"`))

describe('pictures of an export', () => {
  it('stops reading one that has no end', async () => {
    const { sent } = serve({ a: { mb: Infinity } })
    expect(await inlineImages(picture('a'), { timeoutMs: 3000 })).toBe(picture('a'))
    expect(sent.a!.stopped).toBe(true)
    expect(sent.a!.mb).toBeLessThanOrEqual(26)
  })

  it('embeds as many as the total allows, whole', async () => {
    serve({ a: { mb: 2 }, b: { mb: 2 }, c: { mb: 2 } })
    const out = await inlineImages(picture('a') + picture('b') + picture('c'), { maxTotalBytes: 5 * MB })
    expect(out.match(/data:image\/png;base64,/g)).toHaveLength(2)
    expect(out.match(/https:\/\/img\.example/g)).toHaveLength(1)
    expect(out.length).toBeGreaterThan((4 * MB * 4) / 3)
  })

  it('an endless one, or one that stalls, takes no room from those that fit', async () => {
    // Together the good ones fill the total to the last byte; the bad ones are well under way before the first good one is done.
    const good = names(3, 'good')
    serve({ endless: { mb: Infinity }, stalled: { mb: Infinity, stall: 4 }, ...Object.fromEntries(good.map((n) => [n, { mb: 4 }])) })
    const all = ['endless', 'stalled', ...good]
    const out = await inlineImages(all.map(picture).join(''), { maxTotalBytes: 12 * MB, timeoutMs: 1500 })
    expect(embedded(all, out)).toEqual(good)
  })

  it('many endless ones at once are held to a limit by waiting, and the good ones among them still get in', async () => {
    const bad = names(12, 'bad')
    const good = names(3, 'good')
    const { sent, peak } = serve({ ...Object.fromEntries(bad.map((n) => [n, { mb: Infinity }])), ...Object.fromEntries(good.map((n) => [n, { mb: 12 }])) })
    const all = [...bad, ...good]
    const out = await inlineImages(all.map(picture).join(''), { timeoutMs: 20_000 })
    expect(embedded(all, out)).toEqual(good)
    expect(bad.every((n) => sent[n]!.stopped)).toBe(true)
    // 96 MB of unfinished ones, the 25 MB of the one that reads on, one piece each in flight; and the 36 MB that were done.
    expect(peak.mb).toBeLessThanOrEqual(96 + 26 + all.length + 36)
  }, 30_000)
})
