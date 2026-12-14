import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

/**
 * Mount smoke test for TimelineView — setup-order / mount-crash guard.
 */

// A minimal virtualizer double, derived from the options' count so the
// template renders one row per loaded entry: the REAL measureElement is
// captured — the row contract (data-index, no forced height, the
// measurement ref wired) is assertable without happy-dom layout.
const measureElementMock = vi.fn()
vi.mock('@tanstack/vue-virtual', async () => {
  const { computed, unref } = await import('vue')
  return {
    useVirtualizer: (options: unknown) =>
      computed(() => {
        const count = (unref(options) as { count?: number } | undefined)?.count ?? 0
        const items = Array.from({ length: count }, (_, i) => ({
          key: i,
          index: i,
          start: i * 100,
          size: 100,
        }))
        return {
          getVirtualItems: () => items,
          getTotalSize: () => count * 100,
          measureElement: measureElementMock,
        }
      }),
  }
})

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test-utils/apiMocks')
  // get/create/update stay unresolved: nothing in this view should wait on them.
  return {
    entriesApi: makeEntriesApiMock({ get: vi.fn(), create: vi.fn(), update: vi.fn() }),
  }
})

vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test-utils/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})

vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test-utils/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})

vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test-utils/apiMocks')
  return { templatesApi: makeTemplatesApiMock() }
})

function makeEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: 'A day out',
    // The list-item shape: the timeline row renders body_snippet (never the
    // full body).
    body: 'Some body text',
    body_snippet: 'Some body text',
    entry_date: '2026-01-02',
    tags: [],
    media_count: 0,
    ...overrides,
  }
}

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

describe('TimelineView mount', () => {
  it('mounts with an empty entry list', async () => {
    const { default: TimelineView } = await import('./TimelineView.vue')
    const wrapper = mount(TimelineView, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.vm).toBeTruthy()
    expect(wrapper.element).toBeTruthy()
    wrapper.unmount()
  })

  it('mounts with entries and resolves the first page', async () => {
    const { entriesApi } = await import('../../api/entries')
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [makeEntry(), makeEntry({ id: 2, title: 'Second entry' })],
      total: 2,
    } as never)

    const { default: TimelineView } = await import('./TimelineView.vue')
    const wrapper = mount(TimelineView, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.vm).toBeTruthy()
    // The list is virtualized, so happy-dom (which has no layout box) renders
    // no rows — assert the load landed in state instead of on the row text.
    expect(wrapper.text()).not.toContain('Failed to load')
    wrapper.unmount()
  })

  it('renders virtualized rows with measured (not forced) heights', async () => {
    // The overlap regression: rows used a fixed 100px estimate with no
    // measurement — taller rows clipped and painted over their neighbours.
    // The virtualizer double exposes one row; the contract under test is
    // what the TEMPLATE does with it.
    const { entriesApi } = await import('../../api/entries')
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [makeEntry()],
      total: 1,
    } as never)

    const { default: TimelineView } = await import('./TimelineView.vue')
    const wrapper = mount(TimelineView, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    const rows = wrapper.findAll('[data-index]')
    expect(rows.length).toBe(1)
    // The measurement hook's key source — measureElement reads it.
    expect(rows[0].attributes('data-index')).toBe('0')
    // No forced height: the measured height IS the row's height (the bug
    // forced `height: 100px` and taller rows painted over neighbours).
    expect(rows[0].attributes('style')).not.toContain('height')
    expect(rows[0].attributes('style')).toContain('translateY')
    // The row's ref forwards to the virtualizer's measureElement.
    expect(measureElementMock).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('lazy-loads entry thumbnails via /thumb, never the full file', async () => {
    const { mediaApi } = await import('../../api/media')
    // A truthy src: the row only renders its <img> once a thumbnail resolved.
    vi.mocked(mediaApi.thumbUrl).mockReturnValue('/api/v1/media/101/thumb?max=320')
    const { entriesApi } = await import('../../api/entries')
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [makeEntry({ id: 7, media_count: 2 })],
      total: 1,
    } as never)
    vi.mocked(mediaApi.listByEntry).mockResolvedValue([
      { id: 101, media_type: 'image' },
      { id: 102, media_type: 'video' },
    ] as never)

    const { default: TimelineView } = await import('./TimelineView.vue')
    const wrapper = mount(TimelineView, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    // Full originals decoded gigabytes in WebKit and OOM-killed the machine —
    // the timeline must request a cached thumbnail, sized for its 56px row.
    expect(mediaApi.thumbUrl).toHaveBeenCalledWith(101, 320)
    expect(mediaApi.fileUrl).not.toHaveBeenCalled()
    // Off the main thread: the row image must not block a scroll frame.
    const img = wrapper.find('img')
    expect(img.attributes('src')).toBe('/api/v1/media/101/thumb?max=320')
    expect(img.attributes('decoding')).toBe('async')
    wrapper.unmount()
  })
})
