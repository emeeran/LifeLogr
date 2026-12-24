/**
 * Entries store state transitions beyond the stale-response guard —
 * entries.seq.test.ts owns `monthSeq` (concurrent month fetches). This file
 * covers the rest: fetch success/failure, the `currentEntry` lifecycle
 * (load / update / delete / merge), error surfacing and clearing on retry,
 * and that failures never half-write state.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { live, resetStores } from '../test/stores'
import type { CalendarEntryResponse, EntryResponse } from '../types'

const { calendarMonth, get, create, update, del, merge } = vi.hoisted(() => ({
  calendarMonth: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  merge: vi.fn(),
}))
vi.mock('../api/entries', () => ({
  entriesApi: {
    calendarMonth,
    get,
    create,
    update,
    delete: del,
    merge,
  },
}))

import { useEntriesStore } from './entries'

function calendarEntry(id: number, title: string, date: string): CalendarEntryResponse {
  return {
    id,
    entry_date: date,
    title,
    mood: null,
    is_encrypted: false,
    word_count: 3,
    tags: [],
  }
}

function entry(id: number, title: string | null, body: string): EntryResponse {
  return {
    id,
    entry_date: '2026-11-07',
    title,
    body,
    summary: null,
    mood: null,
    is_deleted: false,
    is_encrypted: false,
    tags: [],
    events: [],
    media_count: 0,
    has_recording: false,
    created_at: '2026-11-07T10:00:00',
    updated_at: '2026-11-07T10:00:00',
    template_id: null,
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
  resetStores(useEntriesStore)
  calendarMonth.mockReset()
  get.mockReset()
  create.mockReset()
  update.mockReset()
  del.mockReset()
  merge.mockReset()
})

describe('entries store fetchCalendarMonth', () => {
  it('stores the month items and resets error/loading on success', async () => {
    calendarMonth.mockResolvedValue([
      calendarEntry(1, 'One', '2026-11-07'),
      calendarEntry(2, 'Two', '2026-11-08'),
    ])

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 11)

    expect(calendarMonth).toHaveBeenCalledWith(2026, 11)
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['One', 'Two'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('toggles loading while a single fetch is in flight', async () => {
    const pending = deferred<CalendarEntryResponse[]>()
    calendarMonth.mockImplementationOnce(() => pending.promise)

    const store = live(useEntriesStore)
    const p = store.fetchCalendarMonth(2026, 11)
    expect(store.loading).toBe(true)

    pending.resolve([calendarEntry(1, 'One', '2026-11-07')])
    await p
    expect(store.loading).toBe(false)
  })

  it('sets error and leaves the previous items untouched when the API fails', async () => {
    calendarMonth
      .mockResolvedValueOnce([calendarEntry(1, 'One', '2026-11-07')])
      .mockRejectedValueOnce(new Error('network down'))

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 10)
    await store.fetchCalendarMonth(2026, 11)

    expect(store.error).toBe('network down')
    // A failed month must not half-write — November's failure can't wipe October.
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['One'])
    expect(store.loading).toBe(false)
  })

  it('falls back to the generic message when the error carries none', async () => {
    calendarMonth.mockRejectedValueOnce(new Error(''))

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 11)

    expect(store.error).toBe('Failed to load entries')
  })

  it('clears the error once a retry succeeds', async () => {
    calendarMonth
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([calendarEntry(3, 'Three', '2026-11-09')])

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 11)
    expect(store.error).toBe('network down')

    await store.fetchCalendarMonth(2026, 11)
    expect(store.error).toBeNull()
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['Three'])
  })

  it('clears the error the moment a new fetch starts, not just on success', async () => {
    calendarMonth.mockRejectedValueOnce(new Error('network down'))
    const pending = deferred<CalendarEntryResponse[]>()
    calendarMonth.mockImplementationOnce(() => pending.promise)

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 11)
    expect(store.error).toBe('network down')

    const p = store.fetchCalendarMonth(2026, 12)
    // error is reset synchronously before the response lands.
    expect(store.error).toBeNull()
    pending.resolve([])
    await p
  })
})

describe('entries store fetchEntry', () => {
  it('loads the entry into currentEntry and returns it', async () => {
    const loaded = entry(5, 'Five', 'body v1')
    get.mockResolvedValue(loaded)

    const store = live(useEntriesStore)
    const result = await store.fetchEntry(5)

    expect(get).toHaveBeenCalledWith(5)
    expect(result).toEqual(loaded)
    expect(store.currentEntry).toEqual(loaded)
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('toggles loading while the fetch is in flight', async () => {
    const pending = deferred<EntryResponse>()
    get.mockImplementationOnce(() => pending.promise)

    const store = live(useEntriesStore)
    const p = store.fetchEntry(5)
    expect(store.loading).toBe(true)

    pending.resolve(entry(5, 'Five', 'body v1'))
    await p
    expect(store.loading).toBe(false)
  })

  it('sets error and returns null when the API fails, without clobbering the open entry', async () => {
    get
      .mockResolvedValueOnce(entry(5, 'Five', 'body v1'))
      .mockRejectedValueOnce(new Error('not found'))

    const store = live(useEntriesStore)
    await store.fetchEntry(5)

    const result = await store.fetchEntry(6)

    expect(result).toBeNull()
    expect(store.error).toBe('not found')
    // The failed load must not blank or replace the entry already open.
    expect(store.currentEntry?.id).toBe(5)
    expect(store.loading).toBe(false)
  })
})

describe('entries store createEntry', () => {
  it('returns the created entry and leaves the calendar list alone', async () => {
    const created = entry(9, 'New', 'fresh body')
    create.mockResolvedValue(created)
    calendarMonth.mockResolvedValue([calendarEntry(1, 'One', '2026-11-07')])

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 11)
    const result = await store.createEntry({ entry_date: '2026-11-07', body: 'fresh body' })

    expect(result).toBe(created)
    // Refreshing the grid is refreshAll()'s job — create never edits it directly.
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['One'])
    expect(store.error).toBeNull()
  })

  it('sets error and rethrows when the create fails', async () => {
    create.mockRejectedValue(new Error('409 conflict'))

    const store = live(useEntriesStore)
    await expect(
      store.createEntry({ entry_date: '2026-11-07', body: 'fresh body' }),
    ).rejects.toThrow('409 conflict')

    expect(store.error).toBe('409 conflict')
    expect(store.calendarEntries).toEqual([])
  })
})

describe('entries store updateEntry', () => {
  it('replaces currentEntry when the updated entry is the open one', async () => {
    const saved = entry(5, 'Five', 'body v2')
    update.mockResolvedValue(saved)

    const store = live(useEntriesStore)
    store.currentEntry = entry(5, 'Five', 'body v1')

    const result = await store.updateEntry(5, { body: 'body v2' })

    expect(update).toHaveBeenCalledWith(5, { body: 'body v2' })
    expect(result).toBe(saved)
    expect(store.currentEntry).toEqual(saved)
    expect(store.error).toBeNull()
  })

  it('leaves currentEntry alone when a different entry is updated', async () => {
    update.mockResolvedValue(entry(7, 'Seven', 'other body'))

    const store = live(useEntriesStore)
    const open = entry(5, 'Five', 'body v1')
    store.currentEntry = open

    await store.updateEntry(7, { body: 'other body' })

    expect(store.currentEntry?.id).toBe(5)
    expect(store.currentEntry?.body).toBe('body v1')
  })

  it('sets error, rethrows and keeps the open entry when the update fails', async () => {
    update.mockRejectedValue(new Error('validation failed'))

    const store = live(useEntriesStore)
    const open = entry(5, 'Five', 'body v1')
    store.currentEntry = open

    await expect(store.updateEntry(5, { body: '' })).rejects.toThrow('validation failed')

    expect(store.error).toBe('validation failed')
    expect(store.currentEntry?.id).toBe(5)
    expect(store.currentEntry?.body).toBe('body v1')
  })
})

describe('entries store deleteEntry', () => {
  it('clears currentEntry when the deleted entry is the open one', async () => {
    del.mockResolvedValue(undefined)

    const store = live(useEntriesStore)
    store.currentEntry = entry(5, 'Five', 'body v1')

    await store.deleteEntry(5)

    expect(del).toHaveBeenCalledWith(5)
    expect(store.currentEntry).toBeNull()
    expect(store.error).toBeNull()
  })

  it('keeps currentEntry when another entry is deleted', async () => {
    del.mockResolvedValue(undefined)

    const store = live(useEntriesStore)
    const open = entry(5, 'Five', 'body v1')
    store.currentEntry = open

    await store.deleteEntry(7)

    expect(store.currentEntry?.id).toBe(5)
    expect(store.currentEntry?.body).toBe('body v1')
  })

  it('sets error, rethrows and keeps currentEntry when the delete fails', async () => {
    del.mockRejectedValue(new Error('forbidden'))

    const store = live(useEntriesStore)
    const open = entry(5, 'Five', 'body v1')
    store.currentEntry = open

    await expect(store.deleteEntry(5)).rejects.toThrow('forbidden')

    expect(store.error).toBe('forbidden')
    expect(store.currentEntry?.id).toBe(5)
  })
})

describe('entries store mergeEntries', () => {
  it('returns the survivor and drops currentEntry when it was merged away', async () => {
    const survivor = entry(1, 'One', 'merged bodies')
    merge.mockResolvedValue(survivor)

    const store = live(useEntriesStore)
    store.currentEntry = entry(2, 'Two', 'body v2')

    const result = await store.mergeEntries([1, 2])

    expect(merge).toHaveBeenCalledWith([1, 2])
    expect(result).toBe(survivor)
    // The editor's open entry moved to trash — showing it would render a ghost.
    expect(store.currentEntry).toBeNull()
    expect(store.error).toBeNull()
  })

  it('keeps currentEntry when it was not part of the merge', async () => {
    merge.mockResolvedValue(entry(1, 'One', 'merged bodies'))

    const store = live(useEntriesStore)
    const open = entry(3, 'Three', 'body v3')
    store.currentEntry = open

    await store.mergeEntries([1, 2])

    expect(store.currentEntry?.id).toBe(3)
  })

  it('sets error, rethrows and keeps currentEntry when the merge fails', async () => {
    merge.mockRejectedValue(new Error('server error'))

    const store = live(useEntriesStore)
    const open = entry(2, 'Two', 'body v2')
    store.currentEntry = open

    await expect(store.mergeEntries([1, 2])).rejects.toThrow('server error')

    expect(store.error).toBe('server error')
    expect(store.currentEntry?.id).toBe(2)
  })
})

describe('entries store refreshAll', () => {
  it('bumps lastUpdated so dependent views refetch', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-30T08:00:00Z'))
      const store = live(useEntriesStore)
      store.lastUpdated = Date.now()
      const before = store.lastUpdated

      vi.setSystemTime(new Date('2026-11-30T08:00:05Z'))
      store.refreshAll()

      expect(store.lastUpdated).toBe(before + 5000)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('entries store flow', () => {
  it('load → edit → delete → reload ends with consistent state', async () => {
    calendarMonth
      .mockResolvedValueOnce([
        calendarEntry(1, 'One', '2026-11-07'),
        calendarEntry(2, 'Two', '2026-11-08'),
      ])
      .mockResolvedValueOnce([calendarEntry(1, 'One (edited)', '2026-11-07')])
    get.mockResolvedValue(entry(1, 'One', 'body v1'))
    update.mockImplementation((_id: number, data: { body?: string | null }) =>
      Promise.resolve(entry(1, 'One', data.body ?? 'body v1')),
    )
    del.mockResolvedValue(undefined)

    const store = live(useEntriesStore)
    await store.fetchCalendarMonth(2026, 10)
    expect(store.calendarEntries).toHaveLength(2)

    await store.fetchEntry(1)
    expect(store.currentEntry?.body).toBe('body v1')

    await store.updateEntry(1, { body: 'body v2' })
    expect(store.currentEntry?.body).toBe('body v2')

    await store.deleteEntry(2)
    expect(store.currentEntry?.id).toBe(1)

    await store.fetchCalendarMonth(2026, 10)
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['One (edited)'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})
