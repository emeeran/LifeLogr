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
/** Quiet period before the mirror is written… */
const DEBOUNCE_MS = 1000
/** …but never longer than this during continuous typing (same as useDraftRecovery). */
const MAX_WAIT_MS = 3000

export interface EntryDraft {
  title: string
  body: string
  savedAt: number
}

/** A stored record is only usable when both buffers are strings: restoring
 *  anything else into the editor would break later `.trim()` calls on save. */
function isDraft(v: unknown): v is EntryDraft {
  if (!v || typeof v !== 'object') return false
  const d = v as Record<string, unknown>
  return typeof d.title === 'string' && typeof d.body === 'string'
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
  /** When the current burst of edits started (for MAX_WAIT_MS); 0 = idle. */
  let burstStart = 0
  /** Set by markCleanExit() so the unmount flush can't resurrect a discarded draft. */
  let cleanExit = false
  /** Set by dispose(): the editor is gone, so no late timer may write. */
  let disposed = false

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

  /** After a successful save: the persisted content is the new baseline, so a
   *  mirror written before the save is stale and must not be offered later.
   *  Keystrokes typed while the request was in flight are still unsaved and
   *  stay mirrored. */
  function syncAfterSave() {
    if (isUnsaved()) flush()
    else writeDraft(draftId(), null)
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
    const raw: unknown = readDrafts()[draftId()]
    const stored = isDraft(raw) ? raw : null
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
    timer = null
    if (!cleanExit) flush()
    disposed = true
  }

  function mirrorNow() {
    timer = null
    burstStart = 0
    if (cleanExit || disposed) return // closed — never resurrect the draft
    if (pendingDraft.value) return // prompt unresolved — don't overwrite it
    if (isUnsaved()) flush()
    else writeDraft(draftId(), null) // saved/undone → mirror obsolete
  }

  // Debounced mirror while typing (covers the autosave window — a crash between
  // keystroke and persisted entry must not lose more than a few seconds). The
  // max wait keeps it fresh during continuous typing, where a plain debounce
  // would never fire.
  watch([title, body], () => {
    if (cleanExit || disposed) return
    const now = Date.now()
    if (!burstStart) burstStart = now
    if (timer) clearTimeout(timer)
    const delay = Math.min(DEBOUNCE_MS, Math.max(0, burstStart + MAX_WAIT_MS - now))
    timer = setTimeout(mirrorNow, delay)
  })

  return {
    pendingDraft,
    setBaseline,
    syncAfterSave,
    flush,
    rescan,
    discard,
    markCleanExit,
    dispose,
  }
}
