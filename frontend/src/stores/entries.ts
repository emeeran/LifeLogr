import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { EntryResponse, CalendarEntryResponse } from '../types'
import { entriesApi } from '../api/entries'
import { errorMessage } from '../utils/errorMessage'

export const useEntriesStore = defineStore('entries', () => {
  const calendarEntries = shallowRef<CalendarEntryResponse[]>([])
  const currentEntry = ref<EntryResponse | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const lastUpdated = ref(Date.now())
  // Invalidates a month response that resolves after a newer month was
  // requested — prev/next navigation fires rapid fetches, and a slow older
  // one used to settle last and render the wrong month. Same pattern as
  // NotesView's searchSeq.
  let monthSeq = 0
  // Same guard for single-entry loads: the editor fires fetchEntry on every
  // switch (ui.editingEntryId watcher), and a slow older fetch settling after
  // a newer one would leave currentEntry on the wrong entry — a value read
  // by the reading pane and the AI tool context, not just the editor's own
  // (already-guarded) buffers.
  let entrySeq = 0

  async function fetchCalendarMonth(year: number, month: number) {
    const seq = ++monthSeq
    loading.value = true
    error.value = null
    try {
      const monthEntries = await entriesApi.calendarMonth(year, month)
      if (seq !== monthSeq) return // a newer month already superseded this
      calendarEntries.value = monthEntries
    } catch (e: unknown) {
      if (seq !== monthSeq) return // a newer month already superseded this
      error.value = errorMessage(e) || 'Failed to load entries'
    } finally {
      // Only the newest request owns the shared flags — a stale response
      // settling late must not clear the loading state of one still in flight.
      if (seq === monthSeq) loading.value = false
    }
  }

  async function fetchEntry(id: number) {
    const seq = ++entrySeq
    loading.value = true
    error.value = null
    try {
      const entry = await entriesApi.get(id)
      if (seq !== entrySeq) return null // a newer switch already superseded this
      currentEntry.value = entry
      return entry
    } catch (e: unknown) {
      if (seq !== entrySeq) return null // a newer switch already superseded this
      error.value = errorMessage(e) || 'Failed to load entry'
      return null
    } finally {
      if (seq === entrySeq) loading.value = false
    }
  }

  async function createEntry(data: {
    entry_date: string
    title?: string | null
    body: string
    tag_ids?: number[]
    template_id?: number | null
  }) {
    error.value = null
    try {
      return await entriesApi.create(data)
    } catch (e: unknown) {
      error.value = errorMessage(e) || 'Failed to create entry'
      throw e
    }
  }

  async function updateEntry(
    id: number,
    data: {
      title?: string | null
      body?: string | null
      tag_ids?: number[] | null
    },
  ) {
    error.value = null
    try {
      const entry = await entriesApi.update(id, data)
      if (currentEntry.value?.id === id) currentEntry.value = entry
      return entry
    } catch (e: unknown) {
      error.value = errorMessage(e) || 'Failed to update entry'
      throw e
    }
  }

  async function deleteEntry(id: number) {
    error.value = null
    try {
      await entriesApi.delete(id)
      if (currentEntry.value?.id === id) currentEntry.value = null
    } catch (e: unknown) {
      error.value = errorMessage(e) || 'Failed to delete entry'
      throw e
    }
  }

  async function mergeEntries(ids: number[]) {
    error.value = null
    try {
      const merged = await entriesApi.merge(ids)
      // A merged source may be the entry open in the editor — the caller
      // opens the survivor, so drop any stale current entry.
      if (currentEntry.value && ids.includes(currentEntry.value.id)) {
        currentEntry.value = null
      }
      return merged
    } catch (e: unknown) {
      error.value = errorMessage(e) || 'Failed to merge entries'
      throw e
    }
  }

  function refreshAll() {
    // Strictly increasing: two refreshes in the same millisecond must still
    // change the value, or watchers (the phone's month cache) miss one.
    lastUpdated.value = Math.max(Date.now(), lastUpdated.value + 1)
  }

  return {
    calendarEntries,
    currentEntry,
    loading,
    error,
    lastUpdated,
    fetchCalendarMonth,
    fetchEntry,
    createEntry,
    updateEntry,
    deleteEntry,
    mergeEntries,
    refreshAll,
  }
})
