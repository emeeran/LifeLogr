/**
 * useScreenSnip — desktop screen clipping shared by the journal (EntryEditor)
 * and notes (NoteEditor) editors.
 *
 * Flow: the Tauri shell captures the screen → SnipOverlay crops a region
 * (skipped when GNOME's own screenshot UI already did the selection) →
 * the crop is uploaded → it is ALWAYS OCR'd (independent of the auto-OCR
 * setting — OCR is the point of a snip) → one block is inserted at the caret:
 * the recognised text as a blockquote, with the clipped image embedded below
 * it. When OCR finds no text (or fails) only the image is inserted.
 *
 * The global Ctrl+Shift+S shortcut emits one `snip-requested` event; only the
 * most recently mounted editor handles it, so a journal editor open over the
 * notes view doesn't race the notes editor for the same snip.
 */
import { onMounted, onUnmounted, ref } from 'vue'

import { useToastStore } from '../stores/toast'
import { createTrackedObjectUrl, revokeTrackedObjectUrl } from '../utils/blobUrl'
import { errorMessage } from '../utils/errorMessage'
import {
  initialMediaSize,
  ocrBlockquote,
  withSizeParams,
} from '../utils/markdownMedia'

export interface ScreenSnipOptions<T extends { id: number }> {
  /** Desktop shell present (screen capture + shortcut available). */
  enabled: boolean
  /** OCR engine available; false = embed the image only. */
  ocrEnabled: boolean
  /** Gate run before capture (encrypted body, …). false = abort. */
  canStart?: () => boolean
  /** Gate run after cropping, before upload (e.g. save a new entry first). */
  prepareInsert?: () => Promise<boolean>
  upload: (file: File) => Promise<T>
  fileUrl: (media: T) => string
  /** Run OCR on the uploaded media; returns the recognised text. */
  extractText: (mediaId: number) => Promise<string>
  /** Insert markdown at the caret. */
  applyText: (markdown: string) => void
  setOcrBusy?: (busy: boolean) => void
  /** Called after the block was inserted (preview flip, dirty flag, …). */
  afterInsert?: () => void
  focusEditor?: () => void
}

/** The inserted block: OCR text first, the clipped image embedded below. */
export function snipMarkdown(imageSrc: string, ocrText: string): string {
  const image = `![Screen clip](${imageSrc})`
  const text = ocrText.trim()
  return text
    ? `\n\n${ocrBlockquote(text)}\n\n${image}\n\n`
    : `\n\n${image}\n\n`
}

// ── One Tauri listener, routed to the topmost mounted editor ─────────────────
const handlers: Array<() => void> = []
let listening: Promise<void> | null = null

function ensureListener() {
  if (listening) return
  listening = (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event')
      await listen('snip-requested', () => {
        handlers[handlers.length - 1]?.()
      })
    } catch (e) {
      listening = null
      console.warn('Tauri snip shortcut unavailable', e)
    }
  })()
}

/** Test hook: forget the routing stack and the cached listener. */
export function _resetSnipRouting() {
  handlers.length = 0
  listening = null
}

export function useScreenSnip<T extends { id: number }>(
  opts: ScreenSnipOptions<T>,
) {
  const snipping = ref(false)
  const snipSrc = ref('')

  async function startSnip() {
    if (!opts.enabled || snipping.value) return
    if (opts.canStart && !opts.canStart()) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      // The Rust command hides the window, captures the screen, restores it,
      // and returns a full-screen PNG.
      const data = await invoke<ArrayBuffer>('capture_screen')
      const blob = new Blob([new Uint8Array(data)], { type: 'image/png' })
      // GNOME Wayland may fall back to its own interactive screenshot UI, where
      // the user has already picked the region — don't ask a second time.
      if (await wasPrecropped(invoke)) {
        await onSnipCropped(new File([blob], 'snip.png', { type: 'image/png' }))
        return
      }
      snipSrc.value = createTrackedObjectUrl(blob)
      snipping.value = true
    } catch (e: unknown) {
      // The backend names the failing path (portal denied / missing / X11).
      useToastStore().error(`Screen capture failed: ${errorMessage(e)}`)
    }
  }

  async function wasPrecropped(
    invoke: <R>(cmd: string) => Promise<R>,
  ): Promise<boolean> {
    try {
      return await invoke<boolean>('last_capture_precropped')
    } catch (e: unknown) {
      // An older shell without the command: always show the crop overlay.
      console.warn('last_capture_precropped unavailable', e)
      return false
    }
  }

  function endSnip() {
    snipping.value = false
    if (snipSrc.value) revokeTrackedObjectUrl(snipSrc.value)
    snipSrc.value = ''
  }

  async function onSnipCropped(file: File) {
    endSnip()
    opts.focusEditor?.()
    if (opts.prepareInsert && !(await opts.prepareInsert())) return
    let media: T
    try {
      media = await opts.upload(file)
    } catch (e: unknown) {
      useToastStore().error(`Media upload failed: ${errorMessage(e)}`)
      return
    }
    const url = opts.fileUrl(media)
    const size = await initialMediaSize(file)
    const src = size ? withSizeParams(url, size.w, size.h) : url

    let text = ''
    if (opts.ocrEnabled) {
      opts.setOcrBusy?.(true)
      try {
        text = await opts.extractText(media.id)
        if (!text.trim()) useToastStore().info('No text found in the clip.')
      } catch (e: unknown) {
        // Keep the clip: the image is still embedded without text.
        useToastStore().error(`OCR failed: ${errorMessage(e)}`)
      } finally {
        opts.setOcrBusy?.(false)
      }
    }
    opts.focusEditor?.()
    opts.applyText(snipMarkdown(src, text))
    opts.afterInsert?.()
  }

  const handler = () => void startSnip()
  onMounted(() => {
    if (!opts.enabled) return
    handlers.push(handler)
    ensureListener()
  })
  onUnmounted(() => {
    const i = handlers.lastIndexOf(handler)
    if (i !== -1) handlers.splice(i, 1)
    // A crop overlay left open would otherwise pin the captured PNG blob.
    endSnip()
  })

  return { snipping, snipSrc, startSnip, endSnip, onSnipCropped }
}
