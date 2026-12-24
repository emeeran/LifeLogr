import { useState, type RefObject } from 'react'
import { errorMessage } from '../utils/errorMessage'
import { readStorage } from '../utils/storage'
import { useLocalStorage } from './useLocalStorage'
import { useStableCallback } from './useStableCallback'
import { useStateRef } from './useStateRef'

/**
 * Hook for auto-saving journal entries with debounce.
 *
 * Exposes a tri-state ``saveState`` so the UI can show meaningful feedback:
 *   - ``idle``  — no pending changes
 *   - ``pending`` — dirty; waiting for the debounce timer to fire
 *   - ``saving`` — the network request is in flight
 *   - ``saved``  — just saved successfully (reverts to ``idle`` after 3s)
 */

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error'

const INTERVAL_KEY = 'lifelogr-autosave-interval'

function toMs(interval: number): number {
  const secs = Number(interval)
  return (Number.isFinite(secs) && secs > 0 ? secs : 2) * 1000
}

type Live<T> = Readonly<RefObject<T>>

/** The `Live` fields are refs (from `useStateRef`, or any `{ current }` that is
 *  up to date when read): the save runs from timers, long after the render that
 *  armed it, and must read what the user has typed by then. */
export interface AutoSaveOptions {
  isNew: Live<boolean>
  body: Live<string>
  title: Live<string>
  entryDate: Live<string>
  tagIds: Live<number[]>
  templateId: () => number | null
  editingEntryId: Live<number | null | undefined>
  /** Called after a successful create with the values actually sent — not the
   *  live refs, which may already hold keystrokes typed during the request. */
  snapshot: (saved?: { body: string; title: string | null; tagIds: number[] }) => void
  createEntry: (data: {
    entry_date: string
    title: string | null
    body: string
    tag_ids?: number[]
    template_id?: number | null
  }) => Promise<{ id: number }>
  updateEntry: (
    id: number,
    data: {
      entry_date: string
      title: string | null
      body: string
      tag_ids: number[]
    },
  ) => Promise<unknown>
  setEditingEntryId: (id: number) => void
}

interface Engine {
  triggerAutosave: () => void
  cancelSave: () => void
  whenIdle: () => Promise<void>
}

/** The timers and in-flight guard: one instance per mounted editor. */
function createEngine(
  options: AutoSaveOptions,
  setSaveState: (s: SaveState) => void,
  setSaveError: (e: string | null) => void,
): Engine {
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let savedTimer: ReturnType<typeof setTimeout> | null = null
  // In-flight guard: prevents a debounced autosave from racing a manual save
  // (two concurrent updateEntry calls with different snapshots = last-write-wins
  // data loss) and from overlapping itself. ``inflight`` is the same save as a
  // promise so a manual save can wait for it instead of racing it.
  let saving = false
  let inflight: Promise<void> | null = null

  // Read at arm time, so an interval change in Settings applies immediately.
  const autosaveMs = () => toMs(readStorage(INTERVAL_KEY, 2))

  // Body as of the last successful save. Emptying an entry is a legitimate edit
  // (the user deleted everything), so the autosave may persist an empty body —
  // but a genuinely empty editor (nothing saved, nothing typed) must not spam
  // the API on every keystroke of whitespace.
  let lastSavedBody = ''

  function _setSaved() {
    setSaveState('saved')
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => {
      setSaveState('idle')
    }, 3000)
  }

  function cancelSave() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  function triggerAutosave() {
    cancelSave()
    const bodyEmpty = !options.body.current.trim()
    if (bodyEmpty) {
      // Creating: an empty body AND title would spawn a blank entry — keep
      // skipping. A title alone is a real (title-only) entry, which the old
      // Save button could create; autosave covers it now that it's gone.
      if (options.isNew.current && !options.title.current.trim()) return
      if (options.isNew.current) {
        setSaveState('pending')
        saveTimer = setTimeout(runSave, autosaveMs())
        return
      }
      // Updating: emptying a previously-non-empty body is a real edit and must
      // persist (it used to be dropped here). Skip only when nothing was saved
      // before either — both empty means there is nothing to write.
      if (!lastSavedBody.trim()) return
    }

    setSaveState('pending')
    saveTimer = setTimeout(runSave, autosaveMs())
  }

  async function runSave(): Promise<void> {
    // A save is already in flight (e.g. a manual save just started): re-arm
    // instead of dropping this tick — content typed during the flight must
    // still persist once it completes, not wait for a keystroke that may
    // never come before close() discards it.
    if (saving) {
      saveTimer = setTimeout(runSave, autosaveMs())
      return
    }
    // Capture the payload up front: values read after the await are the live
    // refs, which may hold keystrokes typed while the request was in flight —
    // marking those as saved would silently drop them.
    const sent = {
      entry_date: options.entryDate.current,
      title: options.title.current || null,
      body: options.body.current,
      tag_ids: options.tagIds.current,
    }
    saving = true
    setSaveState('saving')
    inflight = (async () => {
      try {
        if (options.isNew.current) {
          const entry = await options.createEntry({
            ...sent,
            template_id: options.templateId(),
          })
          options.setEditingEntryId(entry.id)
          options.snapshot({ body: sent.body, title: sent.title, tagIds: sent.tag_ids })
        } else {
          await options.updateEntry(options.editingEntryId.current as number, {
            // The date picker / date field can move an existing entry.
            entry_date: sent.entry_date,
            title: sent.title,
            body: sent.body,
            tag_ids: sent.tag_ids,
          })
        }
        lastSavedBody = sent.body
        setSaveError(null)
        _setSaved()
      } catch (e) {
        // Surface the failure instead of silently flipping to idle — the user
        // must know their last edit didn't persist.
        setSaveError(errorMessage(e) || 'Save failed')
        setSaveState('error')
      } finally {
        saving = false
        saveTimer = null
      }
    })()
    await inflight
    inflight = null
  }

  /** Resolves once any in-flight save has finished. A manual save awaits this
   *  (after cancelling the pending timer) so it never races the autosave. */
  function whenIdle(): Promise<void> {
    return inflight ?? Promise.resolve()
  }

  return { triggerAutosave, cancelSave, whenIdle }
}

export function useAutoSave(options: AutoSaveOptions) {
  const [saveState, setSaveState, saveStateRef] = useStateRef<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [interval] = useLocalStorage<number>(INTERVAL_KEY, 2)

  // The callbacks below must reach the current render's closures.
  const snapshot = useStableCallback(options.snapshot)
  const createEntry = useStableCallback(options.createEntry)
  const updateEntry = useStableCallback(options.updateEntry)
  const templateId = useStableCallback(options.templateId)
  const setEditingEntryId = useStableCallback(options.setEditingEntryId)
  const [engine] = useState(() =>
    createEngine(
      { ...options, snapshot, createEntry, updateEntry, templateId, setEditingEntryId },
      setSaveState,
      setSaveError,
    ),
  )

  // Unmounting does not cancel a pending save: like the Vue composable, the
  // host decides (it calls cancelSave() when the edits are to be dropped).
  return { ...engine, autosaveMs: toMs(interval), saveState, saveStateRef, saveError }
}
