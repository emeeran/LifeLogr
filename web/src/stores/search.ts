import { create } from 'zustand'
import { globalSearch, type SearchMode } from '../api/search'
import type { SearchResultEntry } from '../types'
import { errorMessage } from '../utils/errorMessage'
import { persistFields, readPersisted } from './lib'
import { useToastStore } from './toast'

const MAX_HISTORY = 10

const PERSISTED = {
  searchMode: { key: 'lifelogr-search-mode', default: 'hybrid' as SearchMode },
  searchHistory: { key: 'lifelogr-search-history', default: [] as string[] },
}

interface SearchState {
  results: SearchResultEntry[]
  total: number
  loading: boolean
  error: string | null
  /** Persisted. Assign with `useSearchStore.setState({ searchMode })`. */
  searchMode: SearchMode
  searchHistory: string[]
  queryDuration: number
  search: (
    query: string,
    params?: { mood?: string; offset?: number; limit?: number },
  ) => Promise<void>
  /** Record a query in the persisted history. Called on EXPLICIT user intent
   *  only (opening a result / pressing Enter in the palette) — never from
   *  `search()`, which fires on every debounced keystroke and used to flood
   *  the history with half-typed fragments. */
  addToHistory: (query: string) => void
  clear: () => void
}

export const useSearchStore = create<SearchState>()((set, get) => {
  // Invalidates a response that resolves after a newer request — mode-toggle
  // clicks re-fire search() undebounced while a slower semantic request is
  // still in flight, and the older (slower) response used to resolve last and
  // overwrite the newer one's results.
  let searchSeq = 0

  return {
    results: [],
    total: 0,
    loading: false,
    error: null,
    ...readPersisted(PERSISTED),
    queryDuration: 0,

    async search(query, params) {
      if (!query.trim()) {
        get().clear()
        return
      }
      const seq = ++searchSeq
      set({ loading: true, error: null })
      const startTime = performance.now()
      try {
        const res = await globalSearch(query, { ...params, mode: get().searchMode })
        if (seq !== searchSeq) return // a newer query already superseded this
        set({ results: res.items, total: res.total })
      } catch (e: unknown) {
        if (seq !== searchSeq) return // a newer query already superseded this
        const message = errorMessage(e) || 'Search failed'
        // Stale results from a previous query must not linger behind an error.
        set({ results: [], total: 0, error: message })
        useToastStore.getState().error(`Search failed: ${message}`)
      } finally {
        // Only the newest request owns the shared flags — a stale response
        // settling late must not clear the loading state of one still in flight.
        if (seq === searchSeq) {
          set({
            queryDuration: Math.round(performance.now() - startTime),
            loading: false,
          })
        }
      }
    },

    addToHistory(query) {
      const q = query.trim()
      if (!q) return
      set((s) => ({
        searchHistory: [q, ...s.searchHistory.filter((h) => h !== q)].slice(0, MAX_HISTORY),
      }))
    },

    clear() {
      // A clear (empty query) invalidates any in-flight response too — without
      // the bump, a slow request fired before the clear would land afterwards
      // and repopulate results the user just emptied.
      searchSeq++
      set({ results: [], total: 0, queryDuration: 0, error: null, loading: false })
    },
  }
})
persistFields(useSearchStore, PERSISTED)
