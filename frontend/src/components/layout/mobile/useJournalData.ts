// Shared data layer for the phone's journal surfaces: a per-month cache of
// entry list items (snippet, tags, media count), lazily-loaded cover
// thumbnails, and "open this entry" into the read sheet.
//
// Module-level state on purpose: Today, Timeline and Calendar are separate
// routes, and swiping back to a month just seen should not refetch it.
// `entries.lastUpdated` (bumped on every save/delete) drops the cache.
import { effectScope, reactive, ref, watch, type EffectScope } from 'vue'
import { entriesApi } from '../../../api/entries'
import { mediaApi } from '../../../api/media'
import { useEntriesStore } from '../../../stores/entries'
import { useUiStore } from '../../../stores/ui'
import { errorMessage } from '../../../utils/errorMessage'
import type { EntryListItem } from '../../../types'

/** Page size for a month's entries: the most the phone store and the
 *  desktop API accept (`limit` 1..=100). A busier month takes several pages. */
export const MONTH_PAGE = 100

interface MonthSlot {
  items: EntryListItem[]
  loading: boolean
  error: string | null
}

const months = reactive(new Map<string, MonthSlot>())
const inflight = new Map<string, Promise<void>>()
const thumbs = reactive(new Map<number, string | null>())
let generation = 0
// The cache-dropping watcher lives in a detached scope: created inside the
// first view's setup it would stop when that view unmounts, and every later
// save would leave the cache stale. Re-created only for a new store
// instance (a fresh Pinia, as in tests).
let watchedStore: ReturnType<typeof useEntriesStore> | null = null
let watchScope: EffectScope | null = null
/** Reactive twin of `generation`: views that keep months on screen watch it
 *  to refetch after a save/delete dropped the cache (see keepMonthsLoaded). */
const version = ref(0)

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

function invalidate() {
  generation++
  version.value++
  months.clear()
  inflight.clear()
  thumbs.clear()
}

async function loadMonth(year: number, month: number, key: string): Promise<void> {
  const gen = generation
  const slot: MonthSlot = months.get(key) ?? { items: [], loading: true, error: null }
  slot.loading = true
  months.set(key, slot)
  try {
    const items: EntryListItem[] = []
    for (;;) {
      const res = await entriesApi.list({ year, month, offset: items.length, limit: MONTH_PAGE })
      if (gen !== generation) return
      items.push(...res.items)
      if (!res.items.length || items.length >= res.total) break
    }
    months.set(key, { items, loading: false, error: null })
  } catch (e: unknown) {
    if (gen !== generation) return
    months.set(key, { items: [], loading: false, error: errorMessage(e) || 'Failed to load entries' })
  } finally {
    inflight.delete(key)
  }
}

export function useJournalData() {
  const entries = useEntriesStore()
  const ui = useUiStore()

  if (watchedStore !== entries) {
    watchScope?.stop()
    watchedStore = entries
    watchScope = effectScope(true)
    watchScope.run(() => watch(() => entries.lastUpdated, invalidate))
  }

  /** Fetch a month once (deduped); a no-op when cached or in flight. */
  function ensureMonth(year: number, month: number): Promise<void> {
    const key = monthKey(year, month)
    if (months.has(key) && !months.get(key)!.loading) return Promise.resolve()
    let p = inflight.get(key)
    if (!p) {
      p = loadMonth(year, month, key)
      inflight.set(key, p)
    }
    return p
  }

  /** Keep the months a view shows loaded: fetch them now, whenever the
   *  list changes, AND after every invalidation. A save/delete drops the
   *  cache while the view stays on screen with the same months — watching
   *  only the month list left it showing an empty day ("How was your day?")
   *  until the user switched tabs. */
  function keepMonthsLoaded(source: () => ReadonlyArray<readonly [number, number]>) {
    watch(
      [source, version],
      ([list]) => {
        for (const [y, m] of list) void ensureMonth(y, m)
      },
      { immediate: true },
    )
  }

  function monthSlot(year: number, month: number): MonthSlot | undefined {
    return months.get(monthKey(year, month))
  }

  /** Cached entries on a date key, oldest first (the order they were lived). */
  function entriesOn(dateKey: string): EntryListItem[] {
    const slot = months.get(dateKey.slice(0, 7))
    if (!slot) return []
    return slot.items
      .filter((e) => e.entry_date === dateKey)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
  }

  /** Look up cover thumbnails for entries with media (once per entry).
   *  Call from a watcher, never from render: it writes reactive state. */
  function loadThumbs(list: readonly { id: number; media_count: number }[]) {
    for (const entry of list) {
      if (entry.media_count <= 0 || thumbs.has(entry.id)) continue
      thumbs.set(entry.id, null)
      const gen = generation
      void mediaApi.listByEntry(entry.id).then(
        (media) => {
          if (gen !== generation) return
          const img = media.find((m) => m.media_type === 'image' || m.media_type.startsWith('image/'))
          if (img) thumbs.set(entry.id, mediaApi.thumbUrl(img.id, 320))
        },
        (e: unknown) => console.warn('[journal] thumbnail lookup failed for entry', entry.id, e),
      )
    }
  }

  /** First image of an entry as a ≤320px thumbnail URL (null when none yet). */
  function thumbOf(id: number): string | null {
    return thumbs.get(id) ?? null
  }

  /** Open an entry in the full-screen read sheet (pencil there edits it). */
  async function openEntry(id: number) {
    const loaded = await entries.fetchEntry(id)
    if (loaded) ui.detailPanelOpen = true
  }

  return {
    ensureMonth,
    keepMonthsLoaded,
    monthSlot,
    entriesOn,
    loadThumbs,
    thumbOf,
    openEntry,
    invalidate,
  }
}
