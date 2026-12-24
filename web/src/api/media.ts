import { request, formDataRequest, API_ORIGIN } from './client'
import { urlOr } from '../utils/runtime'
import type { MediaResponse, MediaTimelineResponse } from '../types'

export const mediaApi = {
  upload(
    entryId: number,
    file: File,
    caption?: string,
  ): Promise<MediaResponse> {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('entry_id', String(entryId))
    if (caption) fd.append('caption', caption)
    return formDataRequest('/media', fd)
  },

  get(id: number): Promise<MediaResponse> {
    return request(`/media/${id}`)
  },

  /** Import a local file by absolute path as entry media (Tauri native
   *  drag-drop gives a path, not a File object). Sandboxed to home+temp. */
  uploadFromPath(
    entryId: number,
    path: string,
    caption?: string,
  ): Promise<MediaResponse> {
    return request('/media/from-path', {
      method: 'POST',
      body: JSON.stringify({ entry_id: entryId, path, caption }),
    })
  },

  /** Extract text from an image attachment via OCR (tesseract).
   *  `lang` is a tesseract code mirroring Settings → Appearance → "OCR language". */
  extractText(id: number, lang = 'eng'): Promise<{ text: string }> {
    return request(`/media/${id}/ocr?lang=${encodeURIComponent(lang)}`, {
      method: 'POST',
    })
  },

  fileUrl(id: number): string {
    // Mobile streams via the Rust media:// protocol (Android webview form:
    // http://media.localhost); Range requests are honored for A/V seek.
    return urlOr(
      `http://media.localhost/file/${id}`,
      `${API_ORIGIN}/api/v1/media/${id}/file`,
    )
  },

  /** Cached WebP thumbnail whose longest side is ≤ `max` px (default and
   *  max 640) — grids, timelines, and the viewer's fit-to-screen display (the
   *  viewer fetches the full /file only once the user zooms past ~2×
   *  viewport, or on download). Pass a small `max` for tiles: a 640 px
   *  thumbnail shown at ~100 px still decodes a 640 px bitmap. For a VIDEO id
   *  the backend answers with a poster frame (404 when it can't make one).
   *  On mobile: the Rust media:// protocol's /thumb route, which serves the
   *  file itself and ignores query strings — so `max` is dropped there. */
  thumbUrl(id: number, max?: number): string {
    return urlOr(
      `http://media.localhost/thumb/${id}`,
      `${API_ORIGIN}/api/v1/media/${id}/thumb${max ? `?max=${max}` : ''}`,
    )
  },

  delete(id: number): Promise<void> {
    return request(`/media/${id}`, { method: 'DELETE' })
  },

  listByEntry(entryId: number): Promise<MediaResponse[]> {
    return request(`/media/entry/${entryId}`)
  },

  listAll(params: {
    offset?: number
    limit?: number
    media_type?: string
  }): Promise<MediaTimelineResponse> {
    const qs = new URLSearchParams()
    if (params.offset !== undefined) qs.set('offset', String(params.offset))
    if (params.limit !== undefined) qs.set('limit', String(params.limit))
    if (params.media_type) qs.set('media_type', params.media_type)
    return request(`/media/all?${qs.toString()}`)
  },
}
