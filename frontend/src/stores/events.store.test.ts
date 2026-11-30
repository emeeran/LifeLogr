/**
 * Events store beyond the stale-response guard — events.seq.test.ts owns
 * `windowSeq` (concurrent window fetches). This file covers the occurrence
 * mapping (date keys, full map replacement), error surfacing (error ref +
 * toast), mutation bumping (lastUpdated), cached-occurrence pruning on
 * delete, the trash listing, and failure no-op guarantees.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { EventOccurrence, EventResponse } from '../types'

const { createEvent, getEvent, updateEvent, deleteEvent, restoreEvent, listEventOccurrences, listDeletedEvents } =
  vi.hoisted(() => ({
    createEvent: vi.fn(),
    getEvent: vi.fn(),
    updateEvent: vi.fn(),
    deleteEvent: vi.fn(),
    restoreEvent: vi.fn(),
    listEventOccurrences: vi.fn(),
    listDeletedEvents: vi.fn(),
  }))
vi.mock('../api/events', () => ({
  createEvent,
  getEvent,
  updateEvent,
  deleteEvent,
  restoreEvent,
  listEventOccurrences,
  listDeletedEvents,
}))

import { useEventsStore } from './events'
import { useToastStore } from './toast'

function occurrence(
  eventId: number,
  date: string,
  title: string,
  time = '00:00:00',
): EventOccurrence {
  return {
    event_id: eventId,
    title,
    color: null,
    all_day: true,
    occurrence_start: `${date}T${time}`,
    occurrence_end: null,
  }
}

function event(id: number, title: string, isDeleted = false): EventResponse {
  return {
    id,
    uuid: null,
    title,
    description: null,
    start_at: '2026-11-07T09:00:00',
    end_at: null,
    all_day: false,
    color: null,
    recurrence: null,
    interval: 1,
    weekdays: null,
    until: null,
    notify_at: null,
    notified_at: null,
    is_deleted: isDeleted,
    created_at: '2026-11-01T09:00:00',
    updated_at: '2026-11-01T09:00:00',
  }
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setActivePinia(createPinia())
  createEvent.mockReset()
  getEvent.mockReset()
  updateEvent.mockReset()
  deleteEvent.mockReset()
  restoreEvent.mockReset()
  listEventOccurrences.mockReset()
  listDeletedEvents.mockReset()
})

describe('events store fetchWindow', () => {
  it('groups occurrences into per-date buckets, timed ones keyed by their date', async () => {
    listEventOccurrences.mockResolvedValue([
      occurrence(1, '2026-11-07', 'Morning run'),
      occurrence(1, '2026-11-07', 'Morning run (rerun)', '18:30:00'),
      occurrence(2, '2026-11-09', 'Dentist', '09:00:00'),
    ])

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')

    expect(listEventOccurrences).toHaveBeenCalledWith('2026-11-01', '2026-12-01')
    expect(Object.keys(store.occurrencesByDate).sort()).toEqual(['2026-11-07', '2026-11-09'])
    expect(store.occurrencesByDate['2026-11-07']?.map((o) => o.title)).toEqual([
      'Morning run',
      'Morning run (rerun)',
    ])
    expect(store.occurrencesByDate['2026-11-09']?.map((o) => o.event_id)).toEqual([2])
    expect(store.windowStart).toBe('2026-11-01')
    expect(store.windowEnd).toBe('2026-12-01')
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('replaces the whole map between windows — old dates never linger', async () => {
    listEventOccurrences
      .mockResolvedValueOnce([occurrence(1, '2026-10-31', 'Halloween')])
      .mockResolvedValueOnce([])

    const store = useEventsStore()
    await store.fetchWindow('2026-10-01', '2026-11-01')
    expect(store.occurrencesByDate['2026-10-31']).toHaveLength(1)

    await store.fetchWindow('2026-11-01', '2026-12-01')
    expect(store.occurrencesByDate).toEqual({})
  })

  it('toggles loading while the fetch is in flight', async () => {
    const pending = deferred<EventOccurrence[]>()
    listEventOccurrences.mockImplementationOnce(() => pending.promise)

    const store = useEventsStore()
    const p = store.fetchWindow('2026-11-01', '2026-12-01')
    expect(store.loading).toBe(true)

    pending.resolve([])
    await p
    expect(store.loading).toBe(false)
  })

  it('sets the error and keeps the previous map when the API fails', async () => {
    listEventOccurrences
      .mockResolvedValueOnce([occurrence(1, '2026-11-07', 'Standing meeting')])
      .mockRejectedValueOnce(new Error('network down'))

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')
    await store.fetchWindow('2026-12-01', '2027-01-01')

    expect(store.error).toBe('network down')
    // A failed window must not half-write — the older window's cells survive.
    expect(store.occurrencesByDate['2026-11-07']?.map((o) => o.title)).toEqual([
      'Standing meeting',
    ])
    expect(store.loading).toBe(false)
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain(
      'Failed to load calendar events: network down',
    )
  })

  it('clears the error once the next window loads', async () => {
    listEventOccurrences
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([occurrence(2, '2026-12-05', 'Market')])

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')
    expect(store.error).toBe('network down')

    await store.fetchWindow('2026-12-01', '2027-01-01')
    expect(store.error).toBeNull()
    expect(store.occurrencesByDate['2026-12-05']).toHaveLength(1)
  })
})

describe('events store create/update', () => {
  it('creates an event and bumps lastUpdated so the grid refetches', async () => {
    createEvent.mockResolvedValue(event(7, 'Concert'))

    const store = useEventsStore()
    const created = await store.create({ title: 'Concert', start_at: '2026-11-20T20:00:00' })

    expect(createEvent).toHaveBeenCalledWith({ title: 'Concert', start_at: '2026-11-20T20:00:00' })
    expect(created.id).toBe(7)
    expect(store.lastUpdated).toBe(1)
    expect(store.error).toBeNull()
  })

  it('sets the error and does not bump lastUpdated when create fails', async () => {
    createEvent.mockRejectedValue(new Error('validation failed'))

    const store = useEventsStore()
    await expect(
      store.create({ title: '', start_at: '2026-11-20T20:00:00' }),
    ).rejects.toThrow('validation failed')

    expect(store.error).toBe('validation failed')
    expect(store.lastUpdated).toBe(0)
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain(
      'Failed to create event: validation failed',
    )
  })

  it('updates an event and bumps lastUpdated', async () => {
    updateEvent.mockResolvedValue(event(7, 'Concert (moved)'))

    const store = useEventsStore()
    const updated = await store.update(7, { title: 'Concert (moved)' })

    expect(updateEvent).toHaveBeenCalledWith(7, { title: 'Concert (moved)' })
    expect(updated.title).toBe('Concert (moved)')
    expect(store.lastUpdated).toBe(1)
  })

  it('rethrows and does not bump lastUpdated when update fails', async () => {
    updateEvent.mockRejectedValue(new Error('conflict'))

    const store = useEventsStore()
    await expect(store.update(7, { title: 'x' })).rejects.toThrow('conflict')

    expect(store.error).toBe('conflict')
    expect(store.lastUpdated).toBe(0)
  })
})

describe('events store remove', () => {
  it('drops a deleted event from every cached date and bumps lastUpdated', async () => {
    listEventOccurrences.mockResolvedValue([
      occurrence(1, '2026-11-07', 'Gym', '07:00:00'),
      occurrence(1, '2026-11-08', 'Gym', '07:00:00'),
      occurrence(2, '2026-11-07', 'Standup', '09:00:00'),
    ])
    deleteEvent.mockResolvedValue(undefined)

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')
    await store.remove(1)

    expect(deleteEvent).toHaveBeenCalledWith(1)
    expect(store.lastUpdated).toBe(1)
    // Event 2 survives on the shared date; event 1 is gone from both of its dates.
    expect(store.occurrencesByDate['2026-11-07']?.map((o) => o.event_id)).toEqual([2])
    expect(store.occurrencesByDate['2026-11-08']).toEqual([])
    expect(store.error).toBeNull()
  })

  it('rethrows and keeps the cached map when the delete fails', async () => {
    listEventOccurrences.mockResolvedValue([occurrence(1, '2026-11-07', 'Gym', '07:00:00')])
    deleteEvent.mockRejectedValue(new Error('forbidden'))

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')
    await expect(store.remove(1)).rejects.toThrow('forbidden')

    expect(store.error).toBe('forbidden')
    expect(store.lastUpdated).toBe(0)
    expect(store.occurrencesByDate['2026-11-07']?.map((o) => o.event_id)).toEqual([1])
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Failed to delete event: forbidden')
  })
})

describe('events store get', () => {
  it('delegates to the API (deleted events too — editor details)', async () => {
    getEvent.mockResolvedValue(event(7, 'Concert', true))

    const store = useEventsStore()
    const fetched = await store.get(7)

    expect(getEvent).toHaveBeenCalledWith(7)
    expect(fetched.id).toBe(7)
    expect(fetched.is_deleted).toBe(true)
  })
})

describe('events store trash', () => {
  it('loads the trash listing and counts it', async () => {
    listDeletedEvents.mockResolvedValue([event(3, 'Old meeting', true), event(4, 'Dentist', true)])

    const store = useEventsStore()
    await store.fetchTrash()

    expect(store.trash.map((e) => e.id)).toEqual([3, 4])
    expect(store.trashCount).toBe(2)
    expect(store.error).toBeNull()
  })

  it('rethrows, sets the error and keeps the previous trash when the listing fails', async () => {
    listDeletedEvents
      .mockResolvedValueOnce([event(3, 'Old meeting', true)])
      .mockRejectedValueOnce(new Error('network down'))

    const store = useEventsStore()
    await store.fetchTrash()
    await expect(store.fetchTrash()).rejects.toThrow('network down')

    expect(store.error).toBe('network down')
    expect(store.trash.map((e) => e.id)).toEqual([3])
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Failed to load event trash: network down')
  })

  it('restore removes the event from trash and bumps lastUpdated', async () => {
    listDeletedEvents.mockResolvedValue([event(3, 'Old meeting', true), event(4, 'Dentist', true)])
    restoreEvent.mockResolvedValue(event(3, 'Old meeting'))

    const store = useEventsStore()
    await store.fetchTrash()
    await store.restore(3)

    expect(restoreEvent).toHaveBeenCalledWith(3)
    expect(store.trash.map((e) => e.id)).toEqual([4])
    expect(store.trashCount).toBe(1)
    expect(store.lastUpdated).toBe(1)
  })

  it('restore propagates API failures to the caller (TrashView catches them)', async () => {
    restoreEvent.mockRejectedValue(new Error('gone for good'))

    const store = useEventsStore()
    await expect(store.restore(3)).rejects.toThrow('gone for good')
  })
})

describe('events store flow', () => {
  it('load window → create → delete → reload ends with the new event only', async () => {
    listEventOccurrences
      .mockResolvedValueOnce([occurrence(1, '2026-11-07', 'Gym', '07:00:00')])
      .mockResolvedValueOnce([occurrence(7, '2026-11-21', 'Concert', '20:00:00')])
    createEvent.mockResolvedValue(event(7, 'Concert'))
    deleteEvent.mockResolvedValue(undefined)

    const store = useEventsStore()
    await store.fetchWindow('2026-11-01', '2026-12-01')
    expect(store.occurrencesByDate['2026-11-07']).toHaveLength(1)

    await store.create({ title: 'Concert', start_at: '2026-11-21T20:00:00' })
    expect(store.lastUpdated).toBe(1)

    await store.remove(1)
    expect(store.occurrencesByDate['2026-11-07']).toEqual([])

    await store.fetchWindow('2026-11-01', '2026-12-01')
    expect(Object.keys(store.occurrencesByDate)).toEqual(['2026-11-21'])
    expect(store.occurrencesByDate['2026-11-21']?.map((o) => o.title)).toEqual(['Concert'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})
