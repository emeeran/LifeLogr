import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as eventsApi from '../api/events'
import type { EventCreate, EventOccurrence, EventResponse, EventUpdate } from '../types'
import { failStoreError } from './storeError'

/**
 * Events store — occurrence-based view state for the calendar grid.
 *
 * The grid fetches a month window (with ±6-day bleed so partial weeks at
 * the edges render), keyed by ISO date for O(1) cell lookups. The trash
 * listing is separate: deleted events don't materialise occurrences.
 */
export const useEventsStore = defineStore('events', () => {
  const occurrencesByDate = ref<Record<string, EventOccurrence[]>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  /** Bumps on every mutation so the grid can refetch its window cheaply. */
  const lastUpdated = ref(0)

  const windowStart = ref<string>('')
  const windowEnd = ref<string>('')
  // Invalidates a window response that resolves after a newer window was
  // requested (month navigation bumps the grid's ±6-day bleed window), so a
  // slow older fetch cannot overwrite the newer window's occurrences. Same
  // pattern as NotesView's searchSeq.
  let windowSeq = 0

  async function fetchWindow(from: string, to: string) {
    const seq = ++windowSeq
    windowStart.value = from
    windowEnd.value = to
    loading.value = true
    try {
      const occ = await eventsApi.listEventOccurrences(from, to)
      if (seq !== windowSeq) return // a newer window already superseded this
      const map: Record<string, EventOccurrence[]> = {}
      for (const o of occ) {
        const key = o.occurrence_start.slice(0, 10)
        ;(map[key] ??= []).push(o)
      }
      occurrencesByDate.value = map
      error.value = null
    } catch (e: unknown) {
      if (seq !== windowSeq) return // a newer window already superseded this
      failStoreError(error, 'Failed to load calendar events', e)
    } finally {
      // Only the newest request owns the shared flags — a stale response
      // settling late must not clear the loading state of one still in flight.
      if (seq === windowSeq) loading.value = false
    }
  }

  async function create(data: EventCreate): Promise<EventResponse> {
    try {
      const ev = await eventsApi.createEvent(data)
      lastUpdated.value++
      return ev
    } catch (e: unknown) {
      failStoreError(error, 'Failed to create event', e)
      throw e
    }
  }

  async function update(id: number, data: EventUpdate): Promise<EventResponse> {
    try {
      const ev = await eventsApi.updateEvent(id, data)
      lastUpdated.value++
      return ev
    } catch (e: unknown) {
      failStoreError(error, 'Failed to update event', e)
      throw e
    }
  }

  async function remove(id: number): Promise<void> {
    try {
      await eventsApi.deleteEvent(id)
      lastUpdated.value++
      dropCachedEvent(id)
    } catch (e: unknown) {
      failStoreError(error, 'Failed to delete event', e)
      throw e
    }
  }

  function dropCachedEvent(id: number) {
    for (const key of Object.keys(occurrencesByDate.value)) {
      occurrencesByDate.value[key] = occurrencesByDate.value[key].filter(
        (o) => o.event_id !== id,
      )
    }
  }

  /** Editor-facing details: fetch a single event (deleted ones too). */
  async function get(id: number): Promise<EventResponse> {
    return eventsApi.getEvent(id)
  }

  const trash = ref<EventResponse[]>([])

  async function fetchTrash() {
    try {
      trash.value = await eventsApi.listDeletedEvents()
    } catch (e: unknown) {
      failStoreError(error, 'Failed to load event trash', e)
      throw e
    }
  }

  async function restore(id: number) {
    await eventsApi.restoreEvent(id)
    trash.value = trash.value.filter((e) => e.id !== id)
    lastUpdated.value++
  }

  const trashCount = computed(() => trash.value.length)

  return {
    occurrencesByDate,
    loading,
    error,
    lastUpdated,
    windowStart,
    windowEnd,
    fetchWindow,
    create,
    update,
    remove,
    get,
    trash,
    trashCount,
    fetchTrash,
    restore,
  }
})
