/**
 * The contract between EntryEditor and its host, AppShell. AppShell is already
 * wired to it: the port of EntryEditor.vue implements both parts.
 */
import type { Ref } from 'react'
import type { MediaResponse } from '../../types'

/** Imperative handle (`defineExpose`), via `useImperativeHandle(ref, …)`.
 *  Read at call time only — never during render. */
export interface EntryEditorHandle {
  /** Resolves false when nothing was written (save failed). */
  save: () => Promise<boolean>
  /** Append OCR text through the editor's own input chain; false when empty. */
  appendTextWithOcr: (text: string) => boolean
  removeAttachment: (id: number) => void | Promise<void>
  loadAttachments: () => void | Promise<void>
  /** Open the hidden file input. */
  triggerFileInput: () => void
  /** Open the media viewer on attachment `index`. */
  openViewer: (index: number) => void
  getSelection: () => string
  applyToSelection: (text: string) => void
}

/**
 * State the tool drawer renders. Refs do not re-render their readers, so the
 * editor pushes it: `useEffect(() => onLiveChange?.({…}), [attachments, …])`.
 */
export interface EntryEditorLive {
  attachments: MediaResponse[]
  entryDate: string
  entryId: number | null
}

export interface EntryEditorProps {
  ref?: Ref<EntryEditorHandle>
  onLiveChange?: (live: EntryEditorLive) => void
}
