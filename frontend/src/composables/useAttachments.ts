import { ref } from 'vue'
import { mediaApi } from '../api/media'
import type { MediaResponse } from '../types'
import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from '../stores/toast'

export function useAttachments(
  hasEntry: () => boolean,
  editingEntryId: () => number | null,
  refreshAll: () => void,
) {
  const attachments = ref<MediaResponse[]>([])


  function isImage(t: string) {
    return t === 'image' || t.startsWith('image/')
  }

  async function loadAttachments() {
    if (!hasEntry()) {
      attachments.value = []
      return
    }
    try {
      // Images live inline in the entry body (see EntryEditor.embedImageFile);
      // the side panel/grid surfaces only non-image attachments.
      const all = await mediaApi.listByEntry(editingEntryId()!)
      attachments.value = all.filter((m) => !isImage(m.media_type))
    } catch (e: unknown) {
      // Best-effort load (the attachments panel is secondary to the editor),
      // but never silent — an empty panel should be traceable in the console.
      console.warn('[useAttachments] failed to load attachments:', e)
    }
  }

  /** Accepts a FileList (the <input>) or a plain File[] (drop / paste paths) —
   *  callers used to build fake `FileList` objects to bridge the two. */
  async function handleFileUpload(files: File[] | FileList | null) {
    if (!files?.length || !hasEntry()) return
    for (const file of Array.from(files)) {
      try {
        const m = await mediaApi.upload(editingEntryId()!, file)
        attachments.value.push(m)
      } catch (e: unknown) {
        useToastStore().error(`Upload failed: ${errorMessage(e)}`)
      }
    }
    refreshAll()
  }

  /** Desktop-native picker flow: the file arrives as an absolute path (Tauri
   *  dialog) and imports via /media/from-path — no bytes through the webview,
   *  and the native dialog honors document filters that WebKitGTK's
   *  <input accept> drops (why the picker used to show images only). */
  async function uploadFromPath(path: string) {
    if (!hasEntry()) return
    try {
      const m = await mediaApi.uploadFromPath(editingEntryId()!, path)
      attachments.value.push(m)
      refreshAll()
    } catch (e: unknown) {
      useToastStore().error(`Upload failed: ${errorMessage(e)}`)
    }
  }

  async function removeAttachment(id: number) {
    try {
      await mediaApi.delete(id)
      attachments.value = attachments.value.filter((m) => m.id !== id)
      refreshAll()
    } catch (e: unknown) {
      useToastStore().error(`Delete failed: ${errorMessage(e)}`)
    }
  }

  return {
    attachments,
    loadAttachments,
    handleFileUpload,
    uploadFromPath,
    removeAttachment,
  }
}
