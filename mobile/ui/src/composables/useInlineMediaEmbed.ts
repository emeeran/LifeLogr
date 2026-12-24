/**
 * useInlineMediaEmbed — the inline-media embed pipeline shared by the journal
 * (EntryEditor) and notes (NoteEditor) editors.
 *
 * Both editors used to carry near-copies of: the embeddable-extension tables,
 * the markdown shape per media family, the File-embed flow (upload → initial
 * size cap → embed → gated auto-OCR) and the Tauri dropped-path flow (path →
 * extension classification → upload → embed → gated OCR). This composable owns
 * all of it; the editor supplies its own upload/URL/OCR/insert callbacks
 * (journal and notes media live behind different API surfaces).
 *
 * Two policies genuinely drifted between the editors and stay per-editor via
 * options:
 *  • `showPreview(kind)` — the journal switches to preview after ANY embed;
 *    notes only after an image (the notes dropped-path wrapper additionally
 *    flips preview once the batch is done — it keeps that line itself).
 *  • `embedUnknownPaths` — for a dropped path with an unknown extension the
 *    journal uploads it and embeds a plain link; notes upload it but embed
 *    nothing. In both cases the upload still happens.
 *
 * Reconciled drift: the notes dropped-path flow used to emit audio/video tags
 * without `preload="metadata"` while every other embed path (both editors) had
 * it — the shared markup now always carries it.
 *
 * Error toasts are owned here: both editors used identical strings.
 */
import { useLocalStorage } from '@vueuse/core'

import { useToastStore } from '../stores/toast'
import { errorMessage } from '../utils/errorMessage'
import { initialMediaSize, withSizeParams } from '../utils/markdownMedia'

/** Embeddable media families. `'file'` = anything else → plain markdown link. */
export type InlineMediaKind = 'image' | 'audio' | 'video' | 'file'

/** Extensions both editors accept for inline embedding. The Tauri dropped-path
 *  flow has no MIME type to branch on, so the extension is the classifier. */
const IMAGE_EXTS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'tiff',
  'tif',
  'svg',
]
const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus']
const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'mkv', 'avi']

/** Inline-media cap both editors pass to `useResizableMedia` (LW-6.4): past
 *  this many embeds the preview swaps the rest for placeholder boxes that
 *  load on scroll. Defined here so the journal and notes can't drift apart. */
export const MAX_INLINE_MEDIA = 12

/** Map a MIME type to its embed family (non-media → `'file'`, a plain link). */
export function kindForMime(mime: string): InlineMediaKind {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'file'
}

/** Map a dropped file path to its embed family by extension. null = not an
 *  embeddable extension (the caller's `embedUnknownPaths` policy decides). */
export function kindForPath(path: string): InlineMediaKind | null {
  const name = path.split(/[\\/]/).pop() || path
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (IMAGE_EXTS.includes(ext)) return 'image'
  if (AUDIO_EXTS.includes(ext)) return 'audio'
  if (VIDEO_EXTS.includes(ext)) return 'video'
  return null
}

export interface InlineMediaEmbedOptions<T> {
  /** Insert markdown at the cursor — the shared editor core's
   *  `applyToSelection`. */
  applyText: (markdown: string) => void
  /** Upload a File for inline embedding (the editor's own API + entity).
   *  Throws on failure — the composable toasts "Media upload failed: …". */
  upload: (file: File) => Promise<T>
  /** Import an absolute dropped path (Tauri) — same contract as `upload`. */
  uploadFromPath: (path: string) => Promise<T>
  /** Canonical file URL for an uploaded media row. */
  fileUrl: (media: T) => string
  /** OCR an embedded image; the editor owns the API call, busy flag, and
   *  where the extracted text lands. Called with the UNCAPPED file URL. */
  runOcr: (mediaId: number, url: string) => Promise<void>
  /** Switch the editor to preview after an embed. The journal flips on any
   *  embed; notes only for images — genuine drift, preserved per editor. */
  showPreview: (kind: InlineMediaKind) => void
  /** Embed a plain link for a dropped path with an unknown extension (the
   *  journal does; notes upload it but embed nothing). Default true. */
  embedUnknownPaths?: boolean
  /** Focus the editor textarea before embedding dropped paths (caret
   *  target). */
  focusEditor?: () => void
}

export function useInlineMediaEmbed<T extends { id: number }>(
  opts: InlineMediaEmbedOptions<T>,
) {
  const {
    applyText,
    upload,
    uploadFromPath,
    fileUrl,
    runOcr,
    showPreview,
    embedUnknownPaths = true,
    focusEditor,
  } = opts

  // Auto-OCR images on embed (Settings → Appearance). Off = embed image only.
  // Both editors read this same key, so it lives here now.
  const autoOcr = useLocalStorage<boolean>('lifelogr-auto-ocr-images', false)

  /** Insert the right markdown for a media kind at the cursor. */
  function embedMarkdownFor(
    filename: string,
    kind: InlineMediaKind,
    url: string,
  ) {
    const name = filename.replace(/\.[^.]+$/, '') || 'media'
    if (kind === 'image') {
      applyText(`![${name}](${url})`)
    } else if (kind === 'video') {
      applyText(
        `\n<video controls preload="metadata" src="${url}" style="max-width:100%"></video>\n`,
      )
    } else if (kind === 'audio') {
      applyText(`\n<audio controls preload="metadata" src="${url}"></audio>\n`)
    } else {
      applyText(`[${name}](${url})`)
    }
    showPreview(kind)
  }

  /** Cap a large photo's initial width so it does not arrive at full bleed
   *  (and does not decode at full resolution in the preview). */
  async function cappedImageSrc(file: File, url: string): Promise<string> {
    const size = await initialMediaSize(file)
    return size ? withSizeParams(url, size.w, size.h) : url
  }

  /** Upload a media File, embed it inline, and run gated auto-OCR for images.
   *  Returns the uploaded row, or null when the upload failed. */
  async function embedFile(file: File): Promise<T | null> {
    const kind = kindForMime(file.type)
    try {
      const media = await upload(file)
      const url = fileUrl(media)
      const src = kind === 'image' ? await cappedImageSrc(file, url) : url
      embedMarkdownFor(file.name, kind, src)
      // OCR anchors below the embedded markdown, so it gets the plain file
      // URL — not the `?w=&h=`-capped embed src.
      if (kind === 'image' && autoOcr.value) await runOcr(media.id, url)
      return media
    } catch (e: unknown) {
      useToastStore().error(`Media upload failed: ${errorMessage(e)}`)
      return null
    }
  }

  /** Tauri dropped-paths flow (WebKitGTK delivers no HTML5 file drops): each
   *  path is imported by the backend and embedded inline. Editor-level gates
   *  (save-first, encrypted fallback) live in the caller. */
  async function handleDroppedPaths(paths: string[]) {
    if (!paths.length) return
    focusEditor?.()
    for (const path of paths) {
      const name = path.split(/[\\/]/).pop() || path
      const kind = kindForPath(name)
      try {
        const media = await uploadFromPath(path)
        if (!kind && !embedUnknownPaths) continue
        const url = fileUrl(media)
        embedMarkdownFor(name, kind ?? 'file', url)
        if (kind === 'image' && autoOcr.value) await runOcr(media.id, url)
      } catch (e: unknown) {
        useToastStore().error(`Media import failed: ${errorMessage(e)}`)
      }
    }
  }

  return { embedMarkdownFor, embedFile, handleDroppedPaths }
}
