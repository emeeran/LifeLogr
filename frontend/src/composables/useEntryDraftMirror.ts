/**
 * Crash-recovery draft mirror for the journal editor (spec §9 ED11).
 *
 * Same contract as the notes editor's mirror (useDraftRecovery): a debounced
 * localStorage copy of the buffers, a restore/discard prompt, encrypted bodies
 * never mirrored, and clean saves/closes discard the draft so only unclean
 * exits offer a restore. It is separate from useDraftRecovery because the
 * journal editor stays mounted across entries: the mirror is per-entry, rescan
 * runs on every load, and a deliberate close must suppress the unmount flush.
 */
import { ref, watch, type Ref } from 'vue'

const ENTRY_DRAFTS_KEY = 'lifelogr-entry-drafts'

export interface EntryDraft {
  title: string
  body: string
  savedAt: number
}

export interface EntryDraftMirrorOptions {
  /** The entry being edited (-1 / null = new, unsaved entry). */
  entryId: () => number | null
  title: Ref<string>
  body: Ref<string>
  /** True while the entry is encrypted — its plaintext is never mirrored. */
  encrypted: () => boolean
}

function readDrafts(): Record<string, EntryDraft> {
  try {
    const raw = localStorage.getItem(ENTRY_DRAFTS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, EntryDraft>)
      : {}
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

export function useEntryDraftMirror(opts: EntryDraftMirrorOptions) {
  const { title, body } = opts
  const pendingDraft = ref<EntryDraft | null>(null)
  let baseline = { title: '', body: '' }
  let timer: ReturnType<typeof setTimeout> | null = null
  /** Set by markCleanExit() so the unmount flush can't resurrect a discarded draft. */
  let cleanExit = false

  function draftId(): string {
    return String(opts.entryId() ?? -1)
  }
  function isUnsaved(): boolean {
    return title.value !== baseline.title || body.value !== baseline.body
  }

  /** Record what actually persisted — the new crash-recovery baseline. */
  function setBaseline(savedTitle: string, savedBody: string) {
    baseline = { title: savedTitle, body: savedBody }
  }

  /** Mirror the buffers now (no debounce) — before a buffer swap / unmount.
   *  Takes the id explicitly: callers that flush a *switching-out* entry run
   *  after the editing id already moved, so the default would misfile the
   *  outgoing buffers under the incoming entry's key. */
  function flush(id: string = draftId()) {
    if (opts.encrypted() || !isUnsaved()) return
    if (!title.value && !body.value) return
    writeDraft(id, { title: title.value, body: body.value, savedAt: Date.now() })
  }

  /** Called after the buffers are (re)loaded — this is the baseline the differ
   *  compares against, so a stored draft that matches it is not a loss. */
  function rescan() {
    baseline = { title: title.value, body: body.value }
    if (opts.encrypted()) {
      writeDraft(draftId(), null)
      pendingDraft.value = null
      return
    }
    const stored = readDrafts()[draftId()]
    // Offer the draft only when it differs from what was just loaded. (This
    // used to call isUnsaved(), which compares the live buffers to the
    // baseline set two lines up — always equal — so no draft was ever offered.)
    const differs =
      !!stored && (stored.title !== baseline.title || stored.body !== baseline.body)
    pendingDraft.value = stored && (stored.title || stored.body) && differs ? stored : null
  }

  function discard() {
    pendingDraft.value = null
    writeDraft(draftId(), null)
  }

  /** A deliberate close: the unmount flush must not write the draft back. */
  function markCleanExit() {
    cleanExit = true
  }

  /** Unmount hook: drop the debounce and, on an unclean exit, flush now. */
  function dispose() {
    if (timer) clearTimeout(timer)
    if (!cleanExit) flush()
  }

  // Debounced mirror while typing (covers the autosave window — a crash between
  // keystroke and persisted entry must not lose more than a few seconds).
  watch([title, body], () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (pendingDraft.value) return // prompt unresolved — don't overwrite it
      if (isUnsaved()) flush()
      else writeDraft(draftId(), null) // saved/undone → mirror obsolete
    }, 1000)
  })

  return { pendingDraft, setBaseline, flush, rescan, discard, markCleanExit, dispose }
}
