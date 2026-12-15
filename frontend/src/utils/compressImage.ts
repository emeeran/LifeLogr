/**
 * compressPhoto: shrink a photo to a small WebP before it is uploaded.
 *
 * Used by "Take photo" and "Insert image" in both editors. A phone camera
 * shot is 3–6 MB of JPEG; at 1600 px on the long edge and WebP quality 0.7
 * it is usually 150–400 KB and still sharp on any screen LifeLogr shows it
 * on. Re-encoding also drops EXIF metadata (GPS location included).
 *
 * The phone stores uploads as-is, so this is the only compression a phone
 * photo gets. On desktop the backend also re-encodes images to WebP
 * (`MediaService._compress_to_webp`), so a webview that cannot encode WebP
 * (the blob comes back as PNG) just hands the original over and the backend
 * still shrinks it.
 *
 * Never throws: anything that can't be decoded or encoded, or would not get
 * smaller, is returned unchanged.
 */

export const PHOTO_MAX_EDGE = 1600
export const PHOTO_WEBP_QUALITY = 0.7

/** Left alone: animation (GIF, possibly WebP) or vectors would be lost, and
 *  a WebP is already in the target format. */
const SKIP_TYPES = new Set(['image/gif', 'image/svg+xml', 'image/webp'])

export interface CompressOptions {
  maxEdge?: number
  quality?: number
}

/** Fit `w`×`h` inside a `max`-pixel square, never upscaling. */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number } {
  const scale = Math.min(1, max / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) }
}

/** `IMG_1234.JPG` → `IMG_1234.webp`. */
export function webpName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '') || 'photo'
  return `${base}.webp`
}

export async function compressPhoto(file: File, opts: CompressOptions = {}): Promise<File> {
  const { maxEdge = PHOTO_MAX_EDGE, quality = PHOTO_WEBP_QUALITY } = opts
  if (!file.type.startsWith('image/') || SKIP_TYPES.has(file.type)) return file
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file

  let bitmap: ImageBitmap | null = null
  try {
    // Applies the EXIF orientation, so portrait phone shots stay upright once
    // the metadata is gone.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const { w, h } = fitWithin(bitmap.width, bitmap.height, maxEdge)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    )
    // A webview without a WebP encoder returns PNG instead: keep the original.
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file
    return new File([blob], webpName(file.name), {
      type: 'image/webp',
      lastModified: file.lastModified,
    })
  } catch (e: unknown) {
    console.warn('[compressPhoto] keeping the original image:', e)
    return file
  } finally {
    bitmap?.close()
  }
}

/** Compress every image in a picked batch; other files pass through. */
export async function compressPhotos(files: Iterable<File>): Promise<File[]> {
  const out: File[] = []
  // One at a time: a multi-select of phone photos must not decode them all at once.
  for (const f of files) out.push(await compressPhoto(f))
  return out
}
