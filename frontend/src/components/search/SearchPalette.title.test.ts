/**
 * Literal `\n` rendering in search result rows (T38a).
 *
 * Titles/snippets come straight from the stored body (first line / raw
 * slice) and can contain the two-character backslash-n sequence — pasted
 * JSON, AI output, imports. The palette must render it as a space, never as
 * a visible `\n`.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import router from '../../router'
import type { GlobalSearchResponse } from '../../types'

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

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
  }
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})

/** In TS source, '\\n' is the two-character sequence backslash + n. */
function results(items: GlobalSearchResponse['items']): GlobalSearchResponse {
  return { items, total: items.length, offset: 0, limit: 20 }
}

async function mountPalette() {
  const { default: SearchPalette } = await import('./SearchPalette.vue')
  const wrapper = mount(SearchPalette, {
    global: { plugins: [createPinia(), router] },
  })
  await flushPromises()
  return wrapper
}

describe('SearchPalette literal \\n normalization', () => {
  it('renders entry titles and snippets containing the literal sequence as spaces', async () => {
    const { globalSearch } = await import('../../api/search')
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

    const wrapper = await mountPalette()
    await wrapper.find('input').setValue('beach')
    // The palette debounces 200ms before firing the search.
    await new Promise((r) => setTimeout(r, 260))
    await flushPromises()

    expect(wrapper.text()).toContain('Beach day')
    expect(wrapper.text()).toContain('a beach day')
    // The two-character sequence must never reach the rendered text.
    expect(wrapper.text()).not.toContain('\\n')
    wrapper.unmount()
  })

  it('normalizes note titles too, keeping the untitled fallback', async () => {
    const { globalSearch } = await import('../../api/search')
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

    const wrapper = await mountPalette()
    await wrapper.find('input').setValue('note')
    await new Promise((r) => setTimeout(r, 260))
    await flushPromises()

    expect(wrapper.text()).toContain('Note Title')
    expect(wrapper.text()).toContain('Untitled note')
    expect(wrapper.text()).not.toContain('\\n')
    wrapper.unmount()
  })
})
