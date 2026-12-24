import { useState } from 'react'
import type { EditorBuffer } from './editorBuffer'
import { useNextTick } from './useNextTick'
import { useStateRef } from './useStateRef'

interface HistoryEntry {
  content: string
  cursor: number
}

/** Depth cap. A journal entry's full undo history has no reason to keep 200
 *  full-body copies around. */
const MAX_ENTRIES = 60
/** Byte budget across the whole stack (~2 bytes/char for UTF-16). When the
 *  oldest snapshots would push the total past this, they are dropped first, so
 *  a handful of huge entries can't pin tens of MB of strings. Patch-based
 *  history (storing diffs instead of copies) remains the real fix. */
const MAX_BYTES = 5 * 1024 * 1024

function bytesOf(entry: HistoryEntry): number {
  return entry.content.length * 2
}

/** Keep the newest entries within the depth + byte budgets, always retaining at
 *  least one so undo still has a base to return to. */
function trimStack(stack: HistoryEntry[]): HistoryEntry[] {
  const kept = stack.length > MAX_ENTRIES ? stack.slice(-MAX_ENTRIES) : stack
  let total = 0
  let cut = kept.length // index of the oldest retained entry
  for (let i = kept.length - 1; i >= 0; i--) {
    const size = bytesOf(kept[i])
    if (total + size > MAX_BYTES && cut < kept.length) break
    total += size
    cut = i
  }
  return cut > 0 ? kept.slice(cut) : kept
}

type Stack = ReturnType<typeof useStateRef<HistoryEntry[]>>

/** One instance per mounted editor; reads refs only, so it never goes stale. */
function createHistory(
  { body, setBody, textarea }: EditorBuffer,
  setUndoStack: Stack[1],
  undoStack: Stack[2],
  setRedoStack: Stack[1],
  redoStack: Stack[2],
  nextTick: (fn: () => void) => void,
) {
  let lastPushTime = 0

  function pushHistory() {
    const el = textarea.current
    const cursor = el ? el.selectionStart : 0
    const now = Date.now()
    // Coalesce rapid edits into one undo step — but only once a base snapshot
    // AND at least one edit exist (length >= 2). Coalescing at length 1 would
    // overwrite the initial snapshot, making the first edit un-undoable.
    if (now - lastPushTime < 500 && undoStack.current.length >= 2) {
      const last = undoStack.current[undoStack.current.length - 1]
      if (last.content === body.current) return
      setUndoStack([...undoStack.current.slice(0, -1), { content: body.current, cursor }])
      return
    }
    lastPushTime = now
    setUndoStack(trimStack([...undoStack.current, { content: body.current, cursor }]))
    setRedoStack([])
  }

  function restore(entry: HistoryEntry) {
    setBody(entry.content)
    nextTick(() => {
      if (textarea.current) {
        textarea.current.selectionStart = textarea.current.selectionEnd =
          entry.cursor
      }
    })
  }

  function doUndo() {
    if (!undoStack.current.length) return
    const current = undoStack.current[undoStack.current.length - 1]
    if (current.content !== body.current) {
      // An untracked change (e.g. Enter on an empty list item, which edits
      // the body without pushHistory) sits on top of the newest snapshot:
      // step back to that snapshot and keep it on the stack, so the base the
      // entry was loaded with stays reachable.
      setRedoStack([...redoStack.current, { content: body.current, cursor: current.cursor }])
      restore(current)
      return
    }
    const prev = undoStack.current[undoStack.current.length - 2]
    // Already at the first snapshot — e.g. undo pressed right after an entry
    // was loaded. Nothing older exists, so this is a no-op rather than an
    // empty body that the next autosave would persist.
    if (!prev) return
    setRedoStack([...redoStack.current, current])
    setUndoStack(undoStack.current.slice(0, -1))
    restore(prev)
  }

  function doRedo() {
    if (!redoStack.current.length) return
    const entry = redoStack.current[redoStack.current.length - 1]
    setRedoStack(redoStack.current.slice(0, -1))
    setUndoStack(trimStack([...undoStack.current, entry]))
    restore(entry)
  }

  function resetHistory() {
    // Start a fresh undo stack (e.g. when the bound entity changes — a notes
    // sub-page switch — so undo never crosses that boundary). Zeroes the
    // coalesce timer so the next edit can't merge into a prior page's entry.
    setUndoStack([])
    setRedoStack([])
    lastPushTime = 0
    pushHistory()
  }

  return { pushHistory, doUndo, doRedo, resetHistory }
}

export function useEditorHistory(buffer: EditorBuffer) {
  const [undoStack, setUndoStack, undoStackRef] = useStateRef<HistoryEntry[]>([])
  const [redoStack, setRedoStack, redoStackRef] = useStateRef<HistoryEntry[]>([])
  const nextTick = useNextTick()
  const [engine] = useState(() =>
    createHistory(buffer, setUndoStack, undoStackRef, setRedoStack, redoStackRef, nextTick),
  )
  return { undoStack, redoStack, ...engine }
}
