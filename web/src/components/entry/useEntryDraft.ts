import { useRef, type RefObject } from 'react'
import { useUnmounted } from '../../composables/useMounted'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useUiStore } from '../../stores/ui'

/**
 * Crash-recovery draft (spec §9 ED11) of the journal editor.
 *
 * Same contract as the notes editor's crash mirror: a debounced localStorage
 * mirror, restore/discard prompt, encrypted bodies never mirrored, clean
 * saves/closes discard the draft — only unclean exits offer restore. It is not
 * useDraftRecovery because the journal editor stays mounted across entries: the
 * mirror is per-entry, rescan runs on every load, and the close path here must
 * suppress the unmount flush.
 */
const ENTRY_DRAFTS_KEY = 'lifelogr-entry-drafts'
const MIRROR_DELAY_MS = 1000

export interface EntryDraft {
  title: string
  body: string
  savedAt: number
}

function draftId(): string {
  return String(useUiStore.getState().editingEntryId ?? -1)
}

function readDrafts(): Record<string, EntryDraft> {
  try {
    const raw = localStorage.getItem(ENTRY_DRAFTS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, EntryDraft>) : {}
  } catch {
    return {} // corrupt/unavailable storage must never block the editor
  }
}

function writeDraft(id: string, draft: EntryDraft | null) {
  try {
    const all = readDrafts()
    if (draft) all[id] = draft
    else delete all[id]
    localStorage.setItem(ENTRY_DRAFTS_KEY, JSON.stringify(all))
  } catch {
    /* quota / privacy mode — keep writing */
  }
}

type Live<T> = Readonly<RefObject<T>>

export function useEntryDraft(buffers: {
  title: string
  body: string
  titleRef: Live<string>
  bodyRef: Live<string>
  isEncryptedRef: Live<boolean>
}) {
  const { titleRef, bodyRef, isEncryptedRef } = buffers
  const [pendingDraft, setPendingDraft, pendingDraftRef] = useStateRef<EntryDraft | null>(null)
  /** What is persisted: the differ compares the buffers against this. */
  const baseline = useRef({ title: '', body: '' })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** Set by a clean close so the unmount flush can't resurrect a discarded draft. */
  const cleanExit = useRef(false)

  const isUnsaved = () =>
    titleRef.current !== baseline.current.title || bodyRef.current !== baseline.current.body

  /** Mirror the buffers now (no debounce) — before a buffer swap / unmount.
   *  Takes the id explicitly: callers that flush a *switching-out* entry run
   *  after ui.editingEntryId already moved, so the default would misfile the
   *  outgoing buffers under the incoming entry's key. */
  const flushDraft = useStableCallback((id: string = draftId()) => {
    if (isEncryptedRef.current || !isUnsaved()) return
    if (!titleRef.current && !bodyRef.current) return
    writeDraft(id, { title: titleRef.current, body: bodyRef.current, savedAt: Date.now() })
  })

  /** Record what just got persisted as the new baseline. */
  const setDraftBaseline = useStableCallback((saved: { title: string; body: string }) => {
    baseline.current = saved
  })

  /** Called after the buffers are (re)loaded — this is the baseline the differ
   *  compares against, so a stored draft that matches it is not a loss. */
  const rescanDraft = useStableCallback(() => {
    baseline.current = { title: titleRef.current, body: bodyRef.current }
    if (isEncryptedRef.current) {
      discardDraft()
      return
    }
    const stored = readDrafts()[draftId()]
    // Against the stored draft, not the buffers: those were just loaded, so
    // they always equal the baseline.
    const differs =
      !!stored &&
      (stored.title !== baseline.current.title || stored.body !== baseline.current.body)
    setPendingDraft(stored && (stored.title || stored.body) && differs ? stored : null)
  })

  const discardDraft = useStableCallback(() => {
    setPendingDraft(null)
    writeDraft(draftId(), null)
  })

  /** Discard for a deliberate close: also silences the unmount flush. */
  const closeDraft = useStableCallback(() => {
    cleanExit.current = true
    discardDraft()
  })

  // Debounced mirror while typing (covers the autosave window — a crash between
  // keystroke and persisted entry must not lose more than a few seconds).
  function arm() {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (pendingDraftRef.current) return // prompt unresolved — don't overwrite it
      if (isUnsaved()) flushDraft()
      else writeDraft(draftId(), null) // saved/undone → mirror obsolete
    }, MIRROR_DELAY_MS)
  }
  useWatch(buffers.title, arm)
  useWatch(buffers.body, arm)

  useUnmounted(() => {
    clearTimeout(timer.current)
    // Unclean exit → keep the mirror fresh.
    if (!cleanExit.current) flushDraft()
  })

  return { pendingDraft, flushDraft, setDraftBaseline, rescanDraft, discardDraft, closeDraft }
}
