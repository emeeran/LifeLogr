import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

/**
 * "Write today" / "Continue today": today's entry is looked up independently
 * of the displayed month, an existing entry is opened (never duplicated), and
 * a failed lookup starts nothing.
 */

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
    listAll: vi.fn(async () => []),
    tree: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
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

async function mountGrid() {
  const { default: CalendarGrid } = await import('./CalendarGrid.vue')
  const { useUiStore } = await import('../../stores/ui')
  const pinia = createPinia()
  setActivePinia(pinia)
  const ui = useUiStore()
  const wrapper = mount(CalendarGrid, {
    global: { plugins: [pinia], stubs: { GoToDateModal: true, Teleport: true } },
  })
  await flushPromises()
  return { wrapper, ui }
}

function writeButton(w: Awaited<ReturnType<typeof mountGrid>>['wrapper']) {
  return w.findAll('button').find((b) => /(Write|Continue) today/.test(b.text()))!
}

describe('CalendarGrid write today', () => {
  it('opens today\'s latest entry and labels the button Continue', async () => {
    const { entriesApi } = await import('../../api/entries')
    const { todayIsoKey } = await import('../../composables/useFormat')
    const today = todayIsoKey()
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
      { id: 3, entry_date: today, title: 'a' },
      { id: 9, entry_date: today, title: 'b' },
    ] as never)
    const { wrapper, ui } = await mountGrid()
    expect(writeButton(wrapper).text()).toContain('Continue today')
    await writeButton(wrapper).trigger('click')
    await flushPromises()
    expect(ui.editingEntryId).toBe(9)
    wrapper.unmount()
  })

  it('starts a new entry for today when there is none', async () => {
    const { entriesApi } = await import('../../api/entries')
    const { todayIsoKey } = await import('../../composables/useFormat')
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([])
    const { wrapper, ui } = await mountGrid()
    expect(writeButton(wrapper).text()).toContain('Write today')
    await writeButton(wrapper).trigger('click')
    await flushPromises()
    expect(ui.editingEntryId).toBe(-1)
    expect(ui.newEntryDate).toBe(todayIsoKey())
    wrapper.unmount()
  })

  it('starts nothing when the lookup fails', async () => {
    const { entriesApi } = await import('../../api/entries')
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([])
    const { wrapper, ui } = await mountGrid()
    ui.editingEntryId = 5
    vi.mocked(entriesApi.calendarMonth).mockRejectedValue(new Error('offline'))
    await writeButton(wrapper).trigger('click')
    await flushPromises()
    expect(ui.editingEntryId).toBe(5)
    wrapper.unmount()
  })
})
