import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { EntryListItem, EntryListResponse } from '../../../types'

const list = vi.fn<(p: { year: number; month: number; offset: number; limit: number }) => Promise<EntryListResponse>>()
vi.mock('../../../api/entries', () => ({ entriesApi: { list: (p: never) => list(p) } }))
vi.mock('../../../api/media', () => ({ mediaApi: { listByEntry: vi.fn(), thumbUrl: vi.fn() } }))

import { MONTH_PAGE, useJournalData } from './useJournalData'
import { useEntriesStore } from '../../../stores/entries'

function item(id: number, day = 1): EntryListItem {
  return {
    id,
    entry_date: `2026-12-${String(day).padStart(2, '0')}`,
    created_at: `2026-12-01T00:00:${String(id % 60).padStart(2, '0')}`,
  } as EntryListItem
}

/** Fake store: `total` entries, answering pages like the phone's
 *  `entries_list`, including its 1..=100 limit check. */
function serve(total: number) {
  const all = Array.from({ length: total }, (_, i) => item(i + 1))
  list.mockImplementation(async ({ offset, limit }) => {
    if (limit < 1 || limit > 100) throw new Error('limit must be between 1 and 100')
    return { items: all.slice(offset, offset + limit), total, offset, limit }
  })
}

describe('useJournalData month loading', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    list.mockReset()
    useJournalData().invalidate()
  })

  it('never asks the store for more than it accepts', async () => {
    serve(3)
    const j = useJournalData()
    await j.ensureMonth(2026, 12)
    expect(MONTH_PAGE).toBeLessThanOrEqual(100)
    expect(list).toHaveBeenCalledTimes(1)
    expect(list.mock.calls[0][0]).toMatchObject({ year: 2026, month: 12, offset: 0, limit: MONTH_PAGE })
    const slot = j.monthSlot(2026, 12)!
    expect(slot.error).toBeNull()
    expect(slot.items).toHaveLength(3)
  })

  it('pages through a busy month', async () => {
    serve(MONTH_PAGE * 2 + 5)
    const j = useJournalData()
    await j.ensureMonth(2026, 12)
    expect(list.mock.calls.map((c) => c[0].offset)).toEqual([0, MONTH_PAGE, MONTH_PAGE * 2])
    expect(j.monthSlot(2026, 12)!.items).toHaveLength(MONTH_PAGE * 2 + 5)
  })

  it('reports a failed load on the slot', async () => {
    list.mockRejectedValue(new Error('boom'))
    const j = useJournalData()
    await j.ensureMonth(2026, 11)
    const slot = j.monthSlot(2026, 11)!
    expect(slot.loading).toBe(false)
    expect(slot.error).toContain('boom')
  })

  it('keepMonthsLoaded refetches the visible months after a save drops the cache', async () => {
    // A save/delete invalidates the cache while Today/Calendar stay on
    // screen with the SAME months; they used to show an empty day until the
    // user switched tabs.
    serve(2)
    const j = useJournalData()
    const scope = effectScope()
    scope.run(() => j.keepMonthsLoaded(() => [[2026, 12] as const]))
    await vi.waitFor(() => expect(j.monthSlot(2026, 12)?.items).toHaveLength(2))
    expect(list).toHaveBeenCalledTimes(1)

    serve(3) // the save added an entry
    j.invalidate()
    await nextTick()
    await vi.waitFor(() => expect(j.monthSlot(2026, 12)?.items).toHaveLength(3))
    expect(list).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('a save still drops the cache after the first view unmounted', async () => {
    serve(1)
    // A fresh store, so the watcher is created inside the first view's
    // scope (the one from beforeEach would otherwise be reused).
    setActivePinia(createPinia())
    const first = effectScope()
    first.run(() => useJournalData()) // the first view to use the cache...
    first.stop() // ...unmounts
    const j = useJournalData()
    await j.ensureMonth(2026, 12)
    expect(j.monthSlot(2026, 12)).toBeDefined()

    useEntriesStore().refreshAll()
    useEntriesStore().refreshAll() // same millisecond: still a change
    await nextTick()
    expect(j.monthSlot(2026, 12)).toBeUndefined()
  })
})
