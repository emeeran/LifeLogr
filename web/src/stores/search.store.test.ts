/**
 * Search store beyond the stale-response guard — search.seq.test.ts owns
 * `searchSeq` (concurrent queries, clear() invalidation). This file covers
 * the rest: blank-query short-circuit, result/total/duration state, the
 * persisted mode + params passed to the API, error surfacing (error ref +
 * toast, stale results dropped behind an error), retry recovery, and the
 * persisted search history (dedupe, front-insert, 10-entry cap).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { GlobalSearchResponse, SearchResultEntry } from '../types'

const { globalSearch } = vi.hoisted(() => ({ globalSearch: vi.fn() }))
vi.mock('../api/search', () => ({ globalSearch }))

import { useSearchStore } from './search'
import { useToastStore } from './toast'

function item(id: number, title: string): SearchResultEntry {
  return {
    id,
    type: 'entry',
    entry_date: '2026-01-01',
    title,
    snippet: `snippet ${id}`,
    rank: 0,
  }
}

function response(items: SearchResultEntry[]): GlobalSearchResponse {
  return { items, total: items.length, offset: 0, limit: 20 }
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
  globalSearch.mockReset()
  // searchMode/searchHistory persist via useLocalStorage — start every test clean.
  localStorage.clear()
})

describe('search store search', () => {
  it('stores results, total and the query duration on success', async () => {
    globalSearch.mockResolvedValue(response([item(1, 'beach day'), item(2, 'beach sunset')]))

    const store = useSearchStore()
    await store.search('beach')

    expect(globalSearch).toHaveBeenCalledWith('beach', { mode: 'hybrid' })
    expect(store.results.map((r) => r.title)).toEqual(['beach day', 'beach sunset'])
    expect(store.total).toBe(2)
    expect(store.queryDuration).toBeGreaterThanOrEqual(0)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('skips the API and clears state for a blank query', async () => {
    globalSearch.mockResolvedValue(response([item(1, 'old')]))

    const store = useSearchStore()
    await store.search('beach')
    expect(store.results).toHaveLength(1)

    globalSearch.mockClear()
    await store.search('   ')

    expect(globalSearch).not.toHaveBeenCalled()
    expect(store.results).toEqual([])
    expect(store.total).toBe(0)
    expect(store.queryDuration).toBe(0)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('passes the persisted mode and pagination params to the API', async () => {
    globalSearch.mockResolvedValue(response([]))

    const store = useSearchStore()
    store.searchMode = 'keyword'
    await store.search('term', { offset: 20, limit: 5 })

    expect(globalSearch).toHaveBeenCalledWith('term', { offset: 20, limit: 5, mode: 'keyword' })
  })

  it('toggles loading while a request is in flight', async () => {
    const pending = deferred<GlobalSearchResponse>()
    globalSearch.mockImplementationOnce(() => pending.promise)

    const store = useSearchStore()
    const p = store.search('beach')
    expect(store.loading).toBe(true)

    pending.resolve(response([]))
    await p
    expect(store.loading).toBe(false)
  })

  it('drops stale results and surfaces the error when the search fails', async () => {
    globalSearch
      .mockResolvedValueOnce(response([item(1, 'old result')]))
      .mockRejectedValueOnce(new Error('backend down'))

    const store = useSearchStore()
    await store.search('first')

    // The store swallows the failure (the palette doesn't rethrow) — but no
    // old results may linger behind the error.
    await store.search('second')

    expect(store.results).toEqual([])
    expect(store.total).toBe(0)
    expect(store.error).toBe('backend down')
    expect(store.loading).toBe(false)
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Search failed: backend down')
  })

  it('clears the error once a retry succeeds', async () => {
    globalSearch
      .mockRejectedValueOnce(new Error('backend down'))
      .mockResolvedValueOnce(response([item(2, 'hit')]))

    const store = useSearchStore()
    await store.search('first')
    expect(store.error).toBe('backend down')

    await store.search('retry')
    expect(store.error).toBeNull()
    expect(store.results.map((r) => r.title)).toEqual(['hit'])
  })
})

describe('search store addToHistory', () => {
  it('records queries newest-first', () => {
    const store = useSearchStore()
    store.addToHistory('beach')
    store.addToHistory('hike')

    expect(store.searchHistory).toEqual(['hike', 'beach'])
  })

  it('moves a repeated query to the front without duplicates', () => {
    const store = useSearchStore()
    store.addToHistory('beach')
    store.addToHistory('hike')
    store.addToHistory('beach')

    expect(store.searchHistory).toEqual(['beach', 'hike'])
  })

  it('ignores blank queries', () => {
    const store = useSearchStore()
    store.addToHistory('')
    store.addToHistory('   ')

    expect(store.searchHistory).toEqual([])
  })

  it('caps the history at ten entries, evicting the oldest', () => {
    const store = useSearchStore()
    for (let i = 1; i <= 12; i++) store.addToHistory(`query ${i}`)

    expect(store.searchHistory).toHaveLength(10)
    expect(store.searchHistory[0]).toBe('query 12')
    expect(store.searchHistory).not.toContain('query 1')
    expect(store.searchHistory).not.toContain('query 2')
  })
})

describe('search store clear', () => {
  it('resets results, total, duration, error and loading', async () => {
    globalSearch.mockResolvedValue(response([item(1, 'hit')]))

    const store = useSearchStore()
    await store.search('beach')
    expect(store.results).toHaveLength(1)

    store.clear()

    expect(store.results).toEqual([])
    expect(store.total).toBe(0)
    expect(store.queryDuration).toBe(0)
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})

describe('search store flow', () => {
  it('search → record → re-search ends with the newest results and history', async () => {
    globalSearch
      .mockResolvedValueOnce(response([item(1, 'beach partial')]))
      .mockResolvedValueOnce(response([item(2, 'beach day'), item(3, 'beach sunset')]))

    const store = useSearchStore()
    await store.search('bea')
    store.addToHistory('beach')

    await store.search('beach')

    expect(store.results.map((r) => r.title)).toEqual(['beach day', 'beach sunset'])
    expect(store.total).toBe(2)
    expect(store.searchHistory).toEqual(['beach'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})
