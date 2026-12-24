/**
 * Stale-response guard in the entries store (`monthSeq`).
 *
 * Calendar prev/next navigation fires rapid `fetchCalendarMonth` calls; a
 * slower older month used to settle last and render the wrong month.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { live, resetStores } from '../test/stores'
import type { CalendarEntryResponse } from '../types'

const { calendarMonth } = vi.hoisted(() => ({ calendarMonth: vi.fn() }))
vi.mock('../api/entries', () => ({ entriesApi: { calendarMonth } }))

import { useEntriesStore } from './entries'

function entry(id: number, title: string, date: string): CalendarEntryResponse {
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
})

describe('entries store fetchCalendarMonth stale-response guard', () => {
  it('keeps the newest month when a slower older fetch settles last', async () => {
    const jan = deferred<CalendarEntryResponse[]>()
    const feb = deferred<CalendarEntryResponse[]>()
    calendarMonth
      .mockImplementationOnce(() => jan.promise)
      .mockImplementationOnce(() => feb.promise)

    const store = live(useEntriesStore)
    const p1 = store.fetchCalendarMonth(2026, 0)
    const p2 = store.fetchCalendarMonth(2026, 1)

    feb.resolve([entry(2, 'Feb entry', '2026-02-04')])
    await p2
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['Feb entry'])

    jan.resolve([entry(1, 'Jan entry', '2026-01-04')])
    await p1
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['Feb entry'])
    expect(store.loading).toBe(false)
  })

  it('drops a stale failure instead of setting the newer month error', async () => {
    const slow = deferred<CalendarEntryResponse[]>()
    calendarMonth
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() =>
        Promise.resolve([entry(3, 'Fresh', '2026-03-02')]),
      )

    const store = live(useEntriesStore)
    const p1 = store.fetchCalendarMonth(2026, 0)
    const p2 = store.fetchCalendarMonth(2026, 1)
    await p2
    expect(store.calendarEntries).toHaveLength(1)

    slow.reject(new Error('boom'))
    await p1
    expect(store.calendarEntries.map((e) => e.title)).toEqual(['Fresh'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('keeps loading true while the newest month fetch is in flight', async () => {
    const slowOld = deferred<CalendarEntryResponse[]>()
    const slowNew = deferred<CalendarEntryResponse[]>()
    calendarMonth
      .mockImplementationOnce(() => slowOld.promise)
      .mockImplementationOnce(() => slowNew.promise)

    const store = live(useEntriesStore)
    const p1 = store.fetchCalendarMonth(2026, 0)
    const p2 = store.fetchCalendarMonth(2026, 1)

    slowOld.resolve([entry(1, 'Old', '2026-01-04')])
    await p1
    expect(store.loading).toBe(true)

    slowNew.resolve([entry(2, 'New', '2026-02-04')])
    await p2
    expect(store.loading).toBe(false)
  })
})
