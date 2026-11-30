import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { vi } from 'vitest'
import { useEntriesStore } from './entries'
import { useToastStore } from './toast'

/**
 * Stale-response guard for single-entry loads. `fetchEntry` fires on every
 * editor switch (ui.editingEntryId watcher); a slow older fetch settling
 * after a newer switch used to overwrite `currentEntry` with the wrong entry
 * — a value read by the reading pane, AI tool context, and NowPlayingBar,
 * not just the editor's own buffers.
 */

vi.mock('../api/entries', () => ({
  entriesApi: {
    calendarMonth: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    merge: vi.fn(),
  },
}))

import { entriesApi } from '../api/entries'

const get = vi.mocked(entriesApi.get)

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  setActivePinia(createPinia())
  useToastStore().toasts.splice(0)
  get.mockReset()
})

describe('entries store fetchEntry sequencing', () => {
  it('a slow older fetch must not overwrite a newer switch', async () => {
    const older = deferred<never>()
    const newer = deferred<{ id: number }>()
    get.mockImplementationOnce(() => older.promise as never)
    get.mockImplementationOnce(() => newer.promise as never)

    const store = useEntriesStore()
    const first = store.fetchEntry(1)
    const second = store.fetchEntry(2)

    newer.resolve({ id: 2 } as never)
    await second
    older.resolve({ id: 1 } as never)
    await first

    expect(store.currentEntry?.id).toBe(2)
    expect(store.loading).toBe(false)
  })

  it('a stale failure must not set the error state', async () => {
    const newer = deferred<{ id: number }>()
    get.mockImplementationOnce(() => Promise.reject(new Error('slow failure')) as never)
    get.mockImplementationOnce(() => newer.promise as never)

    const store = useEntriesStore()
    const first = store.fetchEntry(1).catch(() => null)
    const second = store.fetchEntry(2)

    newer.resolve({ id: 2 } as never)
    await second
    await first

    expect(store.currentEntry?.id).toBe(2)
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})
