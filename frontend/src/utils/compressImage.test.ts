import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { compressPhoto, compressPhotos, fitWithin, webpName } from './compressImage'

/** jsdom has no image decoder or canvas encoder, so both are stubbed: the
 *  bitmap reports a size and toBlob returns whatever `encoded` holds. */
let encoded: Blob | null
let drawn: { w: number; h: number } | null
const bitmapClose = vi.fn()

beforeEach(() => {
  encoded = new Blob(['w'], { type: 'image/webp' })
  drawn = null
  bitmapClose.mockClear()
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 4000, height: 3000, close: bitmapClose })),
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
    expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledWith(
      expect.any(Function),
      'image/webp',
      0.7,
    )
    expect(bitmapClose).toHaveBeenCalled()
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

  it('leaves GIF, SVG, WebP and non-images alone', async () => {
    for (const type of ['image/gif', 'image/svg+xml', 'image/webp', 'application/pdf']) {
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
