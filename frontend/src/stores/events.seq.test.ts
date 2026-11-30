/**
 * Stale-response guard in the events store (`windowSeq`).
 *
 * The calendar grid fetches a ±6-day bleed window per month (plus immediate
 * refetches on every event mutation) — a slower older window used to settle
 * last and overwrite the newer window's occurrences.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { EventOccurrence } from '../types'

const { listEventOccurrences } = vi.hoisted(() => ({
  listEventOccurrences: vi.fn(),
}))
vi.mock('../api/events', () => ({ listEventOccurrences }))

import { useEventsStore } from './events'

function occurrence(
  eventId: number,
  date: string,
  title: string,
): EventOccurrence {
  return {
    event_id: eventId,
    title,
    color: null,
    all_day: true,
    occurrence_start: `${date}T00:00:00`,
    occurrence_end: null,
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
  listEventOccurrences.mockReset()
})

describe('events store fetchWindow stale-response guard', () => {
  it('keeps the newest window when a slower older fetch settles last', async () => {
    const march = deferred<EventOccurrence[]>()
    const april = deferred<EventOccurrence[]>()
    listEventOccurrences
      .mockImplementationOnce(() => march.promise)
      .mockImplementationOnce(() => april.promise)

    const store = useEventsStore()
    const p1 = store.fetchWindow('2026-03-01', '2026-04-01')
    const p2 = store.fetchWindow('2026-04-01', '2026-05-01')

    april.resolve([occurrence(2, '2026-04-10', 'April event')])
    await p2
    expect(store.occurrencesByDate['2026-04-10']?.map((o) => o.title)).toEqual([
      'April event',
    ])

    march.resolve([occurrence(1, '2026-03-10', 'March event')])
    await p1
    // The stale March response must not leak into the April window's map.
    expect(store.occurrencesByDate['2026-03-10']).toBeUndefined()
    expect(store.occurrencesByDate['2026-04-10']?.map((o) => o.title)).toEqual([
      'April event',
    ])
    expect(store.loading).toBe(false)
  })

  it('drops a stale failure instead of setting the newer window error', async () => {
    const slow = deferred<EventOccurrence[]>()
    listEventOccurrences
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() =>
        Promise.resolve([occurrence(3, '2026-05-05', 'Fresh')]),
      )

    const store = useEventsStore()
    const p1 = store.fetchWindow('2026-04-01', '2026-05-01')
    const p2 = store.fetchWindow('2026-05-01', '2026-06-01')
    await p2
    expect(store.occurrencesByDate['2026-05-05']).toHaveLength(1)

    slow.reject(new Error('boom'))
    await p1
    expect(store.occurrencesByDate['2026-05-05']).toHaveLength(1)
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('tracks the newest requested window bounds', async () => {
    const first = deferred<EventOccurrence[]>()
    const second = deferred<EventOccurrence[]>()
    listEventOccurrences
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const store = useEventsStore()
    const p1 = store.fetchWindow('2026-01-01', '2026-02-01')
    const p2 = store.fetchWindow('2026-02-01', '2026-03-01')
    expect(store.windowStart).toBe('2026-02-01')
    expect(store.windowEnd).toBe('2026-03-01')

    first.resolve([])
    second.resolve([])
    await Promise.all([p1, p2])
    expect(store.windowStart).toBe('2026-02-01')
  })
})
