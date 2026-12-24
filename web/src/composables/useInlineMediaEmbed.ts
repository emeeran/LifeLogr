/**
 * useInlineMediaEmbed — the inline-media embed pipeline shared by the journal
 * (EntryEditor) and notes (NoteEditor) editors.
 *
 * Both editors used to carry near-copies of: the embeddable-extension tables,
 * the markdown shape per media family, and the File-embed flow (upload → initial
 * size cap → embed → gated auto-OCR). This hook owns all of it;
 * the editor supplies its own upload/URL/OCR/insert callbacks (journal and
 * notes media live behind different API surfaces).
 *
 * One policy genuinely differs per editor: `showPreview(kind)` — the journal
 * switches to preview after ANY embed, notes only after an image.
 *
 * Error toasts are owned here: both editors used identical strings.
 */
import { useToastStore } from '../stores/toast'
import { errorMessage } from '../utils/errorMessage'
import { initialMediaSize, withSizeParams } from '../utils/markdownMedia'
import { readStorage } from '../utils/storage'
import { useStableCallback } from './useStableCallback'

/** Embeddable media families. `'file'` = anything else → plain markdown link. */
export type InlineMediaKind = 'image' | 'audio' | 'video' | 'file'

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

export interface InlineMediaEmbedOptions<T> {
  /** Insert markdown at the cursor — the shared editor core's
   *  `applyToSelection`. */
  applyText: (markdown: string) => void
  /** Upload a File for inline embedding (the editor's own API + entity).
   *  Throws on failure — the hook toasts "Media upload failed: …". */
  upload: (file: File) => Promise<T>
  /** Canonical file URL for an uploaded media row. */
  fileUrl: (media: T) => string
  /** OCR an embedded image; the editor owns the API call, busy flag, and
   *  where the extracted text lands. Called with the UNCAPPED file URL. */
  runOcr: (mediaId: number, url: string) => Promise<void>
  /** Switch the editor to preview after an embed. The journal flips on any
   *  embed; notes only for images — genuine drift, preserved per editor. */
  showPreview: (kind: InlineMediaKind) => void
}

// Auto-OCR images on embed (Settings → Appearance). Off = embed image only.
const autoOcrOn = () => readStorage('lifelogr-auto-ocr-images', false)

export function useInlineMediaEmbed<T extends { id: number }>(
  opts: InlineMediaEmbedOptions<T>,
) {
  // Uploads and OCR take seconds: always reach the latest render's callbacks.
  const applyText = useStableCallback(opts.applyText)
  const upload = useStableCallback(opts.upload)
  const fileUrl = useStableCallback(opts.fileUrl)
  const runOcr = useStableCallback(opts.runOcr)
  const showPreview = useStableCallback(opts.showPreview)

  /** Insert the right markdown for a media kind at the cursor. */
  const embedMarkdownFor = useStableCallback(
    (filename: string, kind: InlineMediaKind, url: string) => {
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
    },
  )

  /** Cap a large photo's initial width so it does not arrive at full bleed
   *  (and does not decode at full resolution in the preview). */
  async function cappedImageSrc(file: File, url: string): Promise<string> {
    const size = await initialMediaSize(file)
    return size ? withSizeParams(url, size.w, size.h) : url
  }

  /** Upload a media File, embed it inline, and run gated auto-OCR for images.
   *  Returns the uploaded row, or null when the upload failed. */
  const embedFile = useStableCallback(async (file: File): Promise<T | null> => {
    const kind = kindForMime(file.type)
    try {
      const media = await upload(file)
      const url = fileUrl(media)
      const src = kind === 'image' ? await cappedImageSrc(file, url) : url
      embedMarkdownFor(file.name, kind, src)
      // OCR anchors below the embedded markdown, so it gets the plain file
      // URL — not the `?w=&h=`-capped embed src.
      if (kind === 'image' && autoOcrOn()) await runOcr(media.id, url)
      return media
    } catch (e: unknown) {
      useToastStore.getState().error(`Media upload failed: ${errorMessage(e)}`)
      return null
    }
  })

  return { embedMarkdownFor, embedFile }
}
