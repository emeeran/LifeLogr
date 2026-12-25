/**
 * Literal `\n` rendering in search result rows (T38a).
 *
 * Titles/snippets come straight from the stored body (first line / raw
 * slice) and can contain the two-character backslash-n sequence — pasted
 * JSON, AI output, imports. The palette must render it as a space, never as
 * a visible `\n`.
 */
import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { globalSearch } from '../../api/search'
import { useNotesStore } from '../../stores/notes'
import { useSearchStore } from '../../stores/search'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import type { GlobalSearchResponse } from '../../types'
import SearchPalette from './SearchPalette'

vi.mock('../../api/search', () => ({
  globalSearch: vi.fn(async () => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 20,
  })),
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

/** In TS source, '\\n' is the two-character sequence backslash + n. */
function results(items: GlobalSearchResponse['items']): GlobalSearchResponse {
  return { items, total: items.length, offset: 0, limit: 20 }
}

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

describe('SearchPalette literal \\n normalization', () => {
  it('renders entry titles and snippets containing the literal sequence as spaces', async () => {
    vi.mocked(globalSearch).mockResolvedValue(
      results([
        {
          id: 3,
          type: 'entry',
          title: 'Beach\\nday', // stored title carries a literal backslash-n
          snippet: 'a\\nbeach day',
          entry_date: '2026-01-02',
          updated_at: null,
          rank: 1,
        },
      ]),
    )

    const container = await mountPalette()
    await type(container, 'beach')

    expect(container.textContent).toContain('Beach day')
    expect(container.textContent).toContain('a beach day')
    // The two-character sequence must never reach the rendered text.
    expect(container.textContent).not.toContain('\\n')
  })

  it('normalizes note titles too, keeping the untitled fallback', async () => {
    vi.mocked(globalSearch).mockResolvedValue(
      results([
        {
          id: 8,
          type: 'note',
          title: 'Note\\nTitle',
          snippet: 'body text',
          entry_date: null,
          updated_at: '2026-01-02T10:00:00',
          rank: 1,
        },
        {
          id: 9,
          type: 'note',
          title: null,
          snippet: 'untitled note body',
          entry_date: null,
          updated_at: null,
          rank: 2,
        },
      ]),
    )

    const container = await mountPalette()
    await type(container, 'note')

    expect(container.textContent).toContain('Note Title')
    expect(container.textContent).toContain('Untitled note')
    expect(container.textContent).not.toContain('\\n')
  })
})
