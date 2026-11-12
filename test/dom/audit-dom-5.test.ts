// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCanvasFlow, insertImageFiles } from '../../src/dom'

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('DU6 uploading a dropped image does not go through fetch', () => {
  it('hands the file itself to the asset store (a strict connect-src blocks fetch of a data: URL)', async () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const upload = vi.fn(async () => ({ src: 'https://cdn.example/a.png' }))
    const app = createCanvasFlow(el, { assets: { upload } })
    class FakeImage {
      decoding = ''
      naturalWidth = 100
      naturalHeight = 80
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_v: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)
    const fetchSpy = vi.fn(async () => {
      throw new TypeError('Refused to connect (connect-src)')
    })
    vi.stubGlobal('fetch', fetchSpy)
    const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })
    const ids = await insertImageFiles(app.editor, [file], { x: 0, y: 0 })
    expect(ids).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(upload).toHaveBeenCalledTimes(1)
    const [blob, info] = upload.mock.calls[0] as unknown as [Blob, { name: string; mimeType: string }]
    expect(blob.size).toBe(3)
    expect(blob.type).toBe('image/png')
    expect(info.name).toBe('a.png')
    const asset = app.editor.getShape(ids[0]!)!.props as { assetId: string }
    expect((app.editor.getAsset(asset.assetId)!.props as { src: string }).src).toBe('https://cdn.example/a.png')
    app.destroy()
  })
})
