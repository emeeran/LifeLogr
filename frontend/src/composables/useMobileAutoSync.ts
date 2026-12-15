// Mobile auto-sync — keeps the phone and the paired desktop in step without
// tapping "Sync". One app-wide scheduler (started by MobileShell) runs a
// cycle:
//   • when the app opens and whenever it comes back to the foreground,
//   • every `interval` seconds while it stays in the foreground,
//   • a few seconds after a local edit (debounced, so typing doesn't spam),
//   • when the network comes back.
// Android pauses the webview in the background, so there is no background
// sync — the resume trigger covers it. A failed run (desktop off, phone off
// the LAN) backs off exponentially up to MAX_BACKOFF_MS and stays silent;
// the Sync panel shows the last result. Manual "Sync" goes through the same
// `syncNow` so a tap and a timer never run two cycles at once.

import { ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import { runNow, status, type SyncRunResult } from '../api/mobile/sync'
import { useEntriesStore } from '../stores/entries'
import { useNotesStore } from '../stores/notes'
import { useTagsStore } from '../stores/tags'

/** Fired by the mobile transport after every successful local write. */
export const LOCAL_CHANGE_EVENT = 'lifelogr-local-change'
/** Fired after every finished cycle (manual or automatic), detail = result. */
export const SYNC_DONE_EVENT = 'lifelogr-sync-done'

export const INTERVAL_CHOICES = [30, 60, 120, 300, 900] as const
export const DEFAULT_INTERVAL_S = 60
/** Push this long after the last local write. */
export const CHANGE_DEBOUNCE_MS = 5_000
/** A resume within this long of the last attempt doesn't sync again. */
export const RESUME_MIN_GAP_MS = 15_000
export const MAX_BACKOFF_MS = 15 * 60_000

export const autoSyncEnabled = useLocalStorage<boolean>('lifelogr-sync-auto', true)
export const autoSyncInterval = useLocalStorage<number>(
  'lifelogr-sync-interval',
  DEFAULT_INTERVAL_S,
)
export const syncing = ref(false)

let inflight: Promise<SyncRunResult | null> | null = null
let lastAttempt = 0
let failures = 0
let tickTimer: ReturnType<typeof setTimeout> | null = null
let changeTimer: ReturnType<typeof setTimeout> | null = null
let started = false

function intervalMs(): number {
  const s = Number(autoSyncInterval.value)
  return (Number.isFinite(s) && s >= 15 ? s : DEFAULT_INTERVAL_S) * 1000
}

/** Next scheduled delay: the interval, doubled per consecutive failure. */
export function nextDelayMs(base: number, failCount: number): number {
  return Math.min(base * 2 ** Math.min(failCount, 10), Math.max(base, MAX_BACKOFF_MS))
}

function refreshStores(r: SyncRunResult) {
  if (!r.pulled && !r.tombstones) return
  useEntriesStore().refreshAll()
  const notes = useNotesStore()
  if (notes.notes.length || notes.folders.length) {
    void notes.fetchNotes()
    void notes.fetchFolders()
  }
  void useTagsStore().fetchTree()
}

/**
 * Run one sync cycle unless one is already running (then join it).
 * `auto` runs skip unpaired devices and swallow errors (returning null);
 * manual runs throw so the caller can toast.
 */
export function syncNow(opts: { auto?: boolean } = {}): Promise<SyncRunResult | null> {
  if (inflight) return inflight
  const auto = opts.auto === true
  inflight = (async () => {
    lastAttempt = Date.now()
    try {
      if (auto) {
        const st = await status()
        if (!st.paired) return null
      }
      syncing.value = true
      const r = await runNow()
      failures = 0
      refreshStores(r)
      window.dispatchEvent(new CustomEvent(SYNC_DONE_EVENT, { detail: r }))
      return r
    } catch (e) {
      failures += 1
      window.dispatchEvent(new CustomEvent(SYNC_DONE_EVENT, { detail: null }))
      if (!auto) throw e
      console.warn('[auto-sync] failed', e)
      return null
    } finally {
      syncing.value = false
      inflight = null
    }
  })()
  return inflight
}

function visible(): boolean {
  return document.visibilityState !== 'hidden'
}

function schedule() {
  if (tickTimer) clearTimeout(tickTimer)
  tickTimer = null
  if (!started || !autoSyncEnabled.value || !visible()) return
  tickTimer = setTimeout(tick, nextDelayMs(intervalMs(), failures))
}

async function tick() {
  if (autoSyncEnabled.value && visible()) await syncNow({ auto: true })
  schedule()
}

function onVisibility() {
  if (!visible()) {
    schedule() // clears the timer while hidden
    return
  }
  if (Date.now() - lastAttempt >= RESUME_MIN_GAP_MS) void tick()
  else schedule()
}

function onLocalChange() {
  if (!autoSyncEnabled.value) return
  if (changeTimer) clearTimeout(changeTimer)
  changeTimer = setTimeout(() => {
    changeTimer = null
    if (visible()) void tick()
  }, CHANGE_DEBOUNCE_MS)
}

function onOnline() {
  failures = 0
  void tick()
}

/** Start the scheduler (idempotent). Returns a stop function. */
export function startAutoSync(): () => void {
  if (!started) {
    started = true
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener(LOCAL_CHANGE_EVENT, onLocalChange)
    window.addEventListener('online', onOnline)
    void tick()
  }
  return stopAutoSync
}

export function stopAutoSync() {
  if (!started) return
  started = false
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener(LOCAL_CHANGE_EVENT, onLocalChange)
  window.removeEventListener('online', onOnline)
  if (tickTimer) clearTimeout(tickTimer)
  if (changeTimer) clearTimeout(changeTimer)
  tickTimer = changeTimer = null
}

/** Re-arm after the toggle or interval changes (SyncPanel calls this). */
export function rescheduleAutoSync() {
  if (autoSyncEnabled.value) failures = 0
  schedule()
}

/** Test hook: reset module state between cases. */
export function _resetAutoSyncForTests() {
  stopAutoSync()
  inflight = null
  lastAttempt = 0
  failures = 0
  syncing.value = false
}
