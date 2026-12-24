import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { globalSearch } from '../../api/search'
import { useNotesStore } from '../../stores/notes'
import { useSearchStore } from '../../stores/search'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import SearchPalette from './SearchPalette'

/**
 * Mount smoke test for SearchPalette — setup-order / mount-crash guard.
 */

vi.mock('../../api/search', () => ({
  globalSearch: vi.fn(async () => ({ items: [], total: 0 })),
}))

vi.mock('../../api/notes', () => ({
  notesApi: {
    list: vi.fn(async () => ({ items: [], total: 0 })),
    listFolders: vi.fn(async () => []),
    get: vi.fn(),
    search: vi.fn(async () => ({ items: [], total: 0 })),
    mediaFileUrl: vi.fn(() => ''),
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    exportPageMarkdown: vi.fn(),
  },
}))

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useNotesStore, useSearchStore)
})

async function mountPalette() {
  const view = render(<SearchPalette />)
  await act(async () => {})
  return view.container
}

async function type(container: HTMLElement, value: string) {
  fireEvent.change(container.querySelector('input')!, { target: { value } })
  // The palette debounces 200ms before firing the search.
  await act(() => new Promise((r) => setTimeout(r, 260)))
}

describe('SearchPalette mount', () => {
  it('mounts the dialog and renders the search input', async () => {
    const container = await mountPalette()
    expect(container.querySelector('input')).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('runs a debounced query end-to-end and renders the results', async () => {
    vi.mocked(globalSearch).mockResolvedValue({
      items: [
        {
          id: 3,
          type: 'entry',
          title: 'Beach day',
          snippet: 'a <mark>beach</mark> day',
          entry_date: '2026-01-02',
          updated_at: '2026-01-02T00:00:00',
          rank: 1,
        },
      ],
      total: 1,
      offset: 0,
      limit: 20,
    })
    const container = await mountPalette()
    await type(container, 'beach')
    expect(container.textContent).toContain('Beach day')
    expect(container.querySelector('mark')?.textContent).toBe('beach')
  })

  it('mounts with search history present', async () => {
    useSearchStore.setState({ searchHistory: ['beach'] })
    const container = await mountPalette()
    expect(container.textContent).toContain('Recent Searches')
  })
})
