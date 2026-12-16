import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runNowSpy, statusSpy, refreshAll, fetchNotes, fetchFolders, fetchTree } = vi.hoisted(
  () => ({
    runNowSpy: vi.fn(async () => ({ pulled: 0, pushed: 0, tombstones: 0, media: 0 })),
    statusSpy: vi.fn(async () => ({ paired: true })),
    refreshAll: vi.fn(),
    fetchNotes: vi.fn(async () => undefined),
    fetchFolders: vi.fn(async () => undefined),
    fetchTree: vi.fn(async () => undefined),
  }),
)
const editors = vi.hoisted(() => ({ entryOpen: false, note: null as null | { id: number } }))

vi.mock('../api/mobile/sync', () => ({ runNow: runNowSpy, status: statusSpy }))
vi.mock('../stores/entries', () => ({ useEntriesStore: () => ({ refreshAll }) }))
vi.mock('../stores/notes', async () => {
  const { reactive } = await import('vue')
  const state = reactive({ currentNote: null as null | { id: number } })
  return {
    useNotesStore: () => {
      state.currentNote = editors.note
      return { get currentNote() { return state.currentNote }, fetchNotes, fetchFolders }
    },
  }
})
vi.mock('../stores/tags', () => ({ useTagsStore: () => ({ fetchTree }) }))
vi.mock('../stores/ui', () => ({
  useUiStore: () => ({ get showEditor() { return editors.entryOpen }, activeView: 'notes' }),
}))

import {
  CHANGE_DEBOUNCE_MS,
  LOCAL_CHANGE_EVENT,
  MAX_BACKOFF_MS,
  _resetAutoSyncForTests,
  lastError,
  autoSyncEnabled,
  autoSyncInterval,
  nextDelayMs,
  startAutoSync,
  syncNow,
} from './useMobileAutoSync'

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  _resetAutoSyncForTests()
  runNowSpy.mockClear()
  statusSpy.mockClear()
  refreshAll.mockClear()
  fetchNotes.mockClear()
  fetchTree.mockClear()
  statusSpy.mockResolvedValue({ paired: true })
  runNowSpy.mockResolvedValue({ pulled: 0, pushed: 0, tombstones: 0, media: 0 })
  autoSyncEnabled.value = true
  autoSyncInterval.value = 60
  editors.entryOpen = false
  editors.note = null
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

afterEach(() => {
  _resetAutoSyncForTests()
  vi.useRealTimers()
})

describe('mobile auto-sync', () => {
  it('syncs on start and then every interval while visible', async () => {
    startAutoSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runNowSpy).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runNowSpy).toHaveBeenCalledTimes(3)
  })

  it('does nothing when the phone is not paired', async () => {
    statusSpy.mockResolvedValue({ paired: false })
    startAutoSync()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(runNowSpy).not.toHaveBeenCalled()
  })

  it('stops while hidden and syncs again on resume', async () => {
    startAutoSync()
    await vi.advanceTimersByTimeAsync(0)
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(runNowSpy).toHaveBeenCalledTimes(2)
  })

  it('pushes shortly after local edits, debounced', async () => {
    startAutoSync()
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS)
    expect(runNowSpy).toHaveBeenCalledTimes(2)
  })

  it('honours the off switch', async () => {
    autoSyncEnabled.value = false
    startAutoSync()
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(runNowSpy).not.toHaveBeenCalled()
  })

  it('never runs two cycles at once (manual joins the running one)', async () => {
    let release!: () => void
    runNowSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ pulled: 0, pushed: 0, tombstones: 0, media: 0 })
        }),
    )
    const a = syncNow({ auto: true })
    await vi.advanceTimersByTimeAsync(0)
    const b = syncNow()
    expect(b).toBe(a)
    release()
    await a
    expect(runNowSpy).toHaveBeenCalledTimes(1)
  })

  it('refreshes the views only when something was pulled', async () => {
    await syncNow()
    expect(refreshAll).not.toHaveBeenCalled()
    runNowSpy.mockResolvedValueOnce({ pulled: 3, pushed: 0, tombstones: 0, media: 0 })
    await syncNow()
    expect(refreshAll).toHaveBeenCalledTimes(1)
    expect(fetchNotes).toHaveBeenCalledTimes(1)
    expect(fetchTree).toHaveBeenCalledTimes(1)
  })

  it('auto runs swallow errors; manual runs throw', async () => {
    runNowSpy.mockRejectedValueOnce(new Error('desktop offline'))
    await expect(syncNow({ auto: true })).resolves.toBeNull()
    runNowSpy.mockRejectedValueOnce(new Error('desktop offline'))
    await expect(syncNow()).rejects.toThrow('desktop offline')
  })

  it('runs once more when an edit lands during a cycle', async () => {
    let release!: () => void
    runNowSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ pulled: 0, pushed: 0, tombstones: 0, media: 0 })
        }),
    )
    startAutoSync()
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(runNowSpy).toHaveBeenCalledTimes(2)
  })

  it('edits during failure backoff do not retry early', async () => {
    runNowSpy.mockRejectedValue(new Error('desktop offline'))
    startAutoSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000) // 2× interval after one failure
    expect(runNowSpy).toHaveBeenCalledTimes(2)
  })

  it('keeps ticking after joining a manual run that failed', async () => {
    runNowSpy.mockRejectedValueOnce(new Error('desktop offline'))
    const manual = syncNow().catch(() => undefined)
    startAutoSync() // its first tick joins the failing manual run
    await manual
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(runNowSpy).toHaveBeenCalledTimes(2)
  })

  it('waits while an editor is open and syncs when it closes', async () => {
    editors.entryOpen = true
    startAutoSync()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(runNowSpy).not.toHaveBeenCalled()
    editors.entryOpen = false
    editors.note = null
    // The watcher is driven by the notes store's reactive state; nudge it.
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS)
    expect(runNowSpy).toHaveBeenCalledTimes(1)
  })

  it('records the last automatic failure and clears it on success', async () => {
    runNowSpy.mockRejectedValueOnce(new Error('desktop offline'))
    await syncNow({ auto: true })
    expect(lastError.value).toContain('desktop offline')
    await syncNow({ auto: true })
    expect(lastError.value).toBeNull()
  })

  it('refreshes the views after a failed cycle (pages may have landed)', async () => {
    runNowSpy.mockRejectedValueOnce(new Error('push failed'))
    await syncNow({ auto: true })
    expect(refreshAll).toHaveBeenCalledTimes(1)
  })

  it('backs off exponentially on failure, capped', () => {
    expect(nextDelayMs(60_000, 0)).toBe(60_000)
    expect(nextDelayMs(60_000, 1)).toBe(120_000)
    expect(nextDelayMs(60_000, 3)).toBe(480_000)
    expect(nextDelayMs(60_000, 20)).toBe(MAX_BACKOFF_MS)
  })
})
