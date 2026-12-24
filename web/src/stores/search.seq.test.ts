/**
 * Stale-response guards in the search store (`searchSeq`).
 *
 * The palette fires a new request per debounced keystroke AND undebounced on
 * every mode-toggle click, while semantic requests are slow — a slower older
 * response used to settle last and overwrite the newer query's results.
 * These tests drive the mocked API with manually-settled promises so the
 * ordering, not the timing, is what's under test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { live, resetStores } from '../test/stores'
import type { GlobalSearchResponse, SearchResultEntry } from '../types'

const { globalSearch } = vi.hoisted(() => ({ globalSearch: vi.fn() }))
vi.mock('../api/search', () => ({ globalSearch }))

import { useSearchStore } from './search'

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
  resetStores(useSearchStore)
  globalSearch.mockReset()
})

describe('search store stale-response guard', () => {
  it('keeps the newest query results when a slower older response settles last', async () => {
    const first = deferred<GlobalSearchResponse>()
    const second = deferred<GlobalSearchResponse>()
    globalSearch
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const store = live(useSearchStore)
    const p1 = store.search('bea')
    const p2 = store.search('beach')

    // The newer (faster) response lands first.
    second.resolve(response([item(2, 'newest result')]))
    await p2
    expect(store.results.map((r) => r.title)).toEqual(['newest result'])
    expect(store.total).toBe(1)

    // …then the older, slower one settles — and must be dropped.
    first.resolve(response([item(1, 'stale result')]))
    await p1
    expect(store.results.map((r) => r.title)).toEqual(['newest result'])
    expect(store.total).toBe(1)
    expect(store.loading).toBe(false)
  })

  it('drops a stale failure instead of clobbering the newer query results', async () => {
    const slow = deferred<GlobalSearchResponse>()
    globalSearch
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() =>
        Promise.resolve(response([item(3, 'fresh result')])),
      )

    const store = live(useSearchStore)
    const p1 = store.search('old')
    const p2 = store.search('new')
    await p2
    expect(store.results).toHaveLength(1)

    slow.reject(new Error('request failed'))
    await p1
    expect(store.results.map((r) => r.title)).toEqual(['fresh result'])
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })

  it('keeps loading true while the newest request is still in flight', async () => {
    const slowOld = deferred<GlobalSearchResponse>()
    const slowNew = deferred<GlobalSearchResponse>()
    globalSearch
      .mockImplementationOnce(() => slowOld.promise)
      .mockImplementationOnce(() => slowNew.promise)

    const store = live(useSearchStore)
    const p1 = store.search('a')
    const p2 = store.search('ab')
    expect(store.loading).toBe(true)

    slowOld.resolve(response([item(1, 'old')]))
    await p1
    // A stale settle must not clear the newest request's loading state.
    expect(store.loading).toBe(true)

    slowNew.resolve(response([item(2, 'new')]))
    await p2
    expect(store.loading).toBe(false)
  })

  it('clear() invalidates an in-flight response', async () => {
    const slow = deferred<GlobalSearchResponse>()
    globalSearch.mockImplementationOnce(() => slow.promise)

    const store = live(useSearchStore)
    const p = store.search('beach')
    expect(store.loading).toBe(true)

    store.clear()
    expect(store.loading).toBe(false)

    slow.resolve(response([item(9, 'stale result')]))
    await p
    expect(store.results).toEqual([])
    expect(store.total).toBe(0)
  })
})
