import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { EntryListItem, EntryListResponse } from '../../../types'

const list = vi.fn<(p: { year: number; month: number; offset: number; limit: number }) => Promise<EntryListResponse>>()
vi.mock('../../../api/entries', () => ({ entriesApi: { list: (p: never) => list(p) } }))
vi.mock('../../../api/media', () => ({ mediaApi: { listByEntry: vi.fn(), thumbUrl: vi.fn() } }))

import { MONTH_PAGE, useJournalData } from './useJournalData'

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
})
