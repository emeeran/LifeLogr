/**
 * Literal `\n` rendering in calendar day cells (T38a).
 *
 * Day-cell titles come from the entry body's first line and can carry the
 * two-character backslash-n sequence (AI output, pasted JSON, imports);
 * CalendarCell renders `title` verbatim, so the grid normalizes it in its
 * entry view model.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../api/entries', () => ({
  entriesApi: {
    calendarMonth: vi.fn(async () => []),
    list: vi.fn(async () => ({ items: [], total: 0 })),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../../api/tags', () => ({
  tagsApi: {
    list: vi.fn(async () => []),
    tree: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../../api/events', () => ({
  createEvent: vi.fn(),
  listEventOccurrences: vi.fn(async () => []),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  restoreEvent: vi.fn(),
  listDeletedEvents: vi.fn(async () => []),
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

describe('CalendarGrid day-cell title normalization', () => {
  it('renders a title containing the literal \\n sequence as a space', async () => {
    const { entriesApi } = await import('../../api/entries')
    const now = new Date()
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-04`
    // '\\n' in TS source = the two-character sequence backslash + n.
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
      {
        id: 7,
        title: 'Beach\\nday',
        entry_date: date,
        mood: null,
        is_encrypted: false,
        word_count: 2,
        tags: [],
      },
    ])

    const { default: CalendarGrid } = await import('./CalendarGrid.vue')
    const wrapper = mount(CalendarGrid, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Beach day')
    expect(wrapper.text()).not.toContain('\\n')
    wrapper.unmount()
  })

  it('keeps the untitled fallback for null titles', async () => {
    const { entriesApi } = await import('../../api/entries')
    const now = new Date()
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-05`
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
      {
        id: 8,
        title: null,
        entry_date: date,
        mood: null,
        is_encrypted: false,
        word_count: 0,
        tags: [],
      },
    ])

    const { default: CalendarGrid } = await import('./CalendarGrid.vue')
    const wrapper = mount(CalendarGrid, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Journal entry')
    wrapper.unmount()
  })
})
