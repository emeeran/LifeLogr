import { create } from 'zustand'
import type { CalendarEntryResponse, EntryResponse } from '../types'
import { entriesApi } from '../api/entries'
import { errorMessage } from '../utils/errorMessage'

interface EntriesState {
  calendarEntries: CalendarEntryResponse[]
  currentEntry: EntryResponse | null
  loading: boolean
  error: string | null
  lastUpdated: number
  fetchCalendarMonth: (year: number, month: number) => Promise<void>
  fetchEntry: (id: number) => Promise<EntryResponse | null>
  createEntry: (data: {
    entry_date: string
    title?: string | null
    body: string
    tag_ids?: number[]
    template_id?: number | null
  }) => Promise<EntryResponse>
  updateEntry: (
    id: number,
    data: {
      entry_date?: string
      title?: string | null
      body?: string | null
      tag_ids?: number[] | null
    },
  ) => Promise<EntryResponse>
  deleteEntry: (id: number) => Promise<void>
  mergeEntries: (ids: number[]) => Promise<EntryResponse>
  refreshAll: () => void
}

export const useEntriesStore = create<EntriesState>()((set, get) => {
  // Invalidates a month response that resolves after a newer month was
  // requested — prev/next navigation fires rapid fetches, and a slow older
  // one used to settle last and render the wrong month.
  let monthSeq = 0
  // Same guard for single-entry loads: the editor fires fetchEntry on every
  // switch, and a slow older fetch settling after a newer one would leave
  // currentEntry on the wrong entry — a value read by the reading pane and
  // the AI tool context, not just the editor's own (already-guarded) buffers.
  let entrySeq = 0

  return {
    calendarEntries: [],
    currentEntry: null,
    loading: false,
    error: null,
    lastUpdated: Date.now(),

    async fetchCalendarMonth(year, month) {
      const seq = ++monthSeq
      set({ loading: true, error: null })
      try {
        const monthEntries = await entriesApi.calendarMonth(year, month)
        if (seq !== monthSeq) return // a newer month already superseded this
        set({ calendarEntries: monthEntries })
      } catch (e: unknown) {
        if (seq !== monthSeq) return // a newer month already superseded this
        set({ error: errorMessage(e) || 'Failed to load entries' })
      } finally {
        // Only the newest request owns the shared flags — a stale response
        // settling late must not clear the loading state of one still in flight.
        if (seq === monthSeq) set({ loading: false })
      }
    },

    async fetchEntry(id) {
      const seq = ++entrySeq
      set({ loading: true, error: null })
      try {
        const entry = await entriesApi.get(id)
        if (seq !== entrySeq) return null // a newer switch already superseded this
        set({ currentEntry: entry })
        return entry
      } catch (e: unknown) {
        if (seq !== entrySeq) return null // a newer switch already superseded this
        set({ error: errorMessage(e) || 'Failed to load entry' })
        return null
      } finally {
        if (seq === entrySeq) set({ loading: false })
      }
    },

    async createEntry(data) {
      set({ error: null })
      try {
        return await entriesApi.create(data)
      } catch (e: unknown) {
        set({ error: errorMessage(e) || 'Failed to create entry' })
        throw e
      }
    },

    async updateEntry(id, data) {
      set({ error: null })
      try {
        const entry = await entriesApi.update(id, data)
        if (get().currentEntry?.id === id) set({ currentEntry: entry })
        return entry
      } catch (e: unknown) {
        set({ error: errorMessage(e) || 'Failed to update entry' })
        throw e
      }
    },

    async deleteEntry(id) {
      set({ error: null })
      try {
        await entriesApi.delete(id)
        if (get().currentEntry?.id === id) set({ currentEntry: null })
      } catch (e: unknown) {
        set({ error: errorMessage(e) || 'Failed to delete entry' })
        throw e
      }
    },

    async mergeEntries(ids) {
      set({ error: null })
      try {
        const merged = await entriesApi.merge(ids)
        // A merged source may be the entry open in the editor — the caller
        // opens the survivor, so drop any stale current entry.
        const current = get().currentEntry
        if (current && ids.includes(current.id)) set({ currentEntry: null })
        return merged
      } catch (e: unknown) {
        set({ error: errorMessage(e) || 'Failed to merge entries' })
        throw e
      }
    },

    refreshAll() {
      // Two refreshes in the same millisecond must still change the value, or
      // the views watching it miss one.
      const now = Date.now()
      set((s) => ({ lastUpdated: now === s.lastUpdated ? now + 1 : now }))
    },
  }
})
