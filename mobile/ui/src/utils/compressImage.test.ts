import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { compressPhoto, compressPhotos, fitWithin, webpName } from './compressImage'

/** jsdom has no image decoder or canvas encoder, so all three are stubbed:
 *  the header reports `header`, the bitmap echoes the requested decode size,
 *  and toBlob returns whatever `encoded` holds. */
let encoded: Blob | null
let drawn: { w: number; h: number } | null
let header: { w: number; h: number } | null

class FakeImage {
  naturalWidth = 0
  naturalHeight = 0
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src(_url: string) {
    queueMicrotask(() => {
      if (!header) return this.onerror?.()
      this.naturalWidth = header.w
      this.naturalHeight = header.h
      this.onload?.()
    })
  }
}
const bitmapClose = vi.fn()

beforeEach(() => {
  encoded = new Blob(['w'], { type: 'image/webp' })
  drawn = null
  header = { w: 4000, h: 3000 }
  bitmapClose.mockClear()
  vi.stubGlobal('Image', FakeImage)
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (_f: File, o?: ImageBitmapOptions) => ({
      width: o?.resizeWidth ?? 4000,
      height: o?.resizeHeight ?? 3000,
      close: bitmapClose,
    })),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return {
      drawImage: (_b: unknown, _x: number, _y: number, w: number, h: number) => {
        drawn = { w, h }
      },
    } as unknown as CanvasRenderingContext2D
  } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(encoded)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const jpeg = (size = 5000, name = 'IMG_1.JPG') =>
  new File(['x'.repeat(size)], name, { type: 'image/jpeg' })

describe('fitWithin / webpName', () => {
  it('scales the long edge down and never up', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ w: 1600, h: 1200 })
    expect(fitWithin(3000, 4000, 1600)).toEqual({ w: 1200, h: 1600 })
    expect(fitWithin(800, 600, 1600)).toEqual({ w: 800, h: 600 })
  })
  it('swaps the extension', () => {
    expect(webpName('IMG_1.JPG')).toBe('IMG_1.webp')
    expect(webpName('photo-20261215-101010.jpg')).toBe('photo-20261215-101010.webp')
    expect(webpName('noext')).toBe('noext.webp')
  })
})

describe('compressPhoto', () => {
  it('re-encodes a large photo to a resized WebP', async () => {
    const out = await compressPhoto(jpeg())
    expect(out.type).toBe('image/webp')
    expect(out.name).toBe('IMG_1.webp')
    expect(drawn).toEqual({ w: 1600, h: 1200 })
    // Decoded straight at the target size, not at full resolution.
    expect(createImageBitmap).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({ imageOrientation: 'from-image', resizeWidth: 1600, resizeHeight: 1200 }),
    )
    expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledWith(
      expect.any(Function),
      'image/webp',
      0.7,
    )
    expect(bitmapClose).toHaveBeenCalled()
  })

  it('does not upscale or pass resize options for a small photo', async () => {
    header = { w: 800, h: 600 }
    await compressPhoto(jpeg())
    expect(drawn).toEqual({ w: 800, h: 600 })
    expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), {
      imageOrientation: 'from-image',
    })
  })

  it('keeps the original when the header cannot be read', async () => {
    header = null
    const f = jpeg()
    expect(await compressPhoto(f)).toBe(f)
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('keeps the original when the webview cannot encode WebP', async () => {
    encoded = new Blob(['p'], { type: 'image/png' })
    const f = jpeg()
    expect(await compressPhoto(f)).toBe(f)
  })

  it('keeps the original when WebP would not be smaller', async () => {
    const f = jpeg(1)
    encoded = new Blob(['bigger'], { type: 'image/webp' })
    expect(await compressPhoto(f)).toBe(f)
  })

  it('keeps the original when decoding fails', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => Promise.reject(new Error('heic'))))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = jpeg()
    expect(await compressPhoto(f)).toBe(f)
  })

  it('leaves GIF, APNG, SVG, WebP and non-images alone', async () => {
    for (const type of ['image/gif', 'image/apng', 'image/svg+xml', 'image/webp', 'application/pdf']) {
      const f = new File(['x'.repeat(5000)], 'a', { type })
      expect(await compressPhoto(f)).toBe(f)
    }
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('compressPhotos converts images and passes other files through', async () => {
    const pdf = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })
    const [img, doc] = await compressPhotos([jpeg(), pdf])
    expect(img.type).toBe('image/webp')
    expect(doc).toBe(pdf)
  })
})
