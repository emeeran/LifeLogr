import { mediaApi } from '../api/media'
import { useToastStore } from '../stores/toast'
import type { MediaResponse } from '../types'
import { errorMessage } from '../utils/errorMessage'
import { isImageType } from './useFormat'
import { useStableCallback } from './useStableCallback'
import { useStateRef } from './useStateRef'

/** The getters run after awaits: read a ref or a store, not a render variable. */
export function useAttachments(
  hasEntry: () => boolean,
  editingEntryId: () => number | null,
  refreshAll: () => void,
) {
  const [attachments, setAttachments] = useStateRef<MediaResponse[]>([])

  const loadAttachments = useStableCallback(async () => {
    if (!hasEntry()) {
      setAttachments([])
      return
    }
    try {
      // Images live inline in the entry body (see EntryEditor's media embed);
      // the side panel/grid surfaces only non-image attachments.
      const all = await mediaApi.listByEntry(editingEntryId()!)
      setAttachments(all.filter((m) => !isImageType(m.media_type)))
    } catch (e: unknown) {
      // Best-effort load (the attachments panel is secondary to the editor),
      // but never silent — an empty panel should be traceable in the console.
      console.warn('[useAttachments] failed to load attachments:', e)
    }
  })

  /** Accepts a FileList (the <input>) or a plain File[] (drop / paste). */
  const handleFileUpload = useStableCallback(async (files: File[] | FileList | null) => {
    if (!files?.length || !hasEntry()) return
    for (const file of Array.from(files)) {
      try {
        const m = await mediaApi.upload(editingEntryId()!, file)
        setAttachments((list) => [...list, m])
      } catch (e: unknown) {
        useToastStore.getState().error(`Upload failed: ${errorMessage(e)}`)
      }
    }
    refreshAll()
  })

  const removeAttachment = useStableCallback(async (id: number) => {
    try {
      await mediaApi.delete(id)
      setAttachments((list) => list.filter((m) => m.id !== id))
      refreshAll()
    } catch (e: unknown) {
      useToastStore.getState().error(`Delete failed: ${errorMessage(e)}`)
    }
  })

  return { attachments, loadAttachments, handleFileUpload, removeAttachment }
}
