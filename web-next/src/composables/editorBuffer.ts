import type { RefObject } from 'react'

/**
 * What the shell (EntryEditor, NoteEditor) shares with the editing hooks:
 *
 *   const [body, setBody, bodyRef] = useStateRef('')
 *   const textarea = useRef<HTMLTextAreaElement>(null)
 *   const buffer = { body: bodyRef, setBody, textarea }
 *
 * `body` must be the ref (up to date right after `setBody`), never the
 * rendered string, and must be owned by the component that calls the hooks.
 */
export interface EditorBuffer {
  body: Readonly<RefObject<string>>
  setBody: (next: string) => void
  textarea: Readonly<RefObject<HTMLTextAreaElement | null>>
}

/** Accepts React's synthetic event and the native one. */
export type EditorKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopPropagation'
>
