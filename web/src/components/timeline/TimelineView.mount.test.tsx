import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { mediaApi } from '../../api/media'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import TimelineView from './TimelineView'

/**
 * Mount smoke test for TimelineView — setup-order / mount-crash guard.
 */

// A minimal virtualizer double, derived from the options' count so the
// view renders one row per loaded entry: the REAL measureElement is
// captured — the row contract (data-index, no forced height, the
// measurement ref wired) is assertable without happy-dom layout.
const measureElementMock = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({ key: i, index: i, start: i * 100, size: 100 })),
    getTotalSize: () => count * 100,
    measureElement: measureElementMock,
  }),
}))

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  // get/create/update stay unresolved: nothing in this view should wait on them.
  return {
    entriesApi: makeEntriesApiMock({ get: vi.fn(), create: vi.fn(), update: vi.fn() }),
  }
})

vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})

vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})

vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test/apiMocks')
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
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore, useTemplatesStore)
  vi.clearAllMocks()
})

async function mountView() {
  const view = render(<TimelineView />)
  await act(async () => {})
  return view
}

describe('TimelineView mount', () => {
  it('mounts with an empty entry list', async () => {
    vi.mocked(entriesApi.list).mockResolvedValue({ items: [], total: 0 } as never)
    const { container } = await mountView()
    expect(container.textContent).toContain('No entries yet.')
  })

  it('mounts with entries and resolves the first page', async () => {
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [makeEntry(), makeEntry({ id: 2, title: 'Second entry' })],
      total: 2,
    } as never)
    const { container } = await mountView()
    expect(container.textContent).not.toContain('Failed to load')
    expect(container.textContent).toContain('Second entry')
  })

  it('renders virtualized rows with measured (not forced) heights', async () => {
    // The overlap regression: rows used a fixed 100px estimate with no
    // measurement — taller rows clipped and painted over their neighbours.
    // The virtualizer double exposes one row; the contract under test is
    // what the VIEW does with it.
    vi.mocked(entriesApi.list).mockResolvedValue({ items: [makeEntry()], total: 1 } as never)
    const { container } = await mountView()

    const rows = container.querySelectorAll('[data-index]')
    expect(rows.length).toBe(1)
    // The measurement hook's key source — measureElement reads it.
    expect(rows[0].getAttribute('data-index')).toBe('0')
    // No forced height: the measured height IS the row's height (the bug
    // forced `height: 100px` and taller rows painted over neighbours).
    expect(rows[0].getAttribute('style')).not.toContain('height')
    expect(rows[0].getAttribute('style')).toContain('translateY')
    // The row's ref forwards to the virtualizer's measureElement.
    expect(measureElementMock).toHaveBeenCalled()
  })

  it('lazy-loads entry thumbnails via /thumb, never the full file', async () => {
    // A truthy src: the row only renders its <img> once a thumbnail resolved.
    vi.mocked(mediaApi.thumbUrl).mockReturnValue('/api/v1/media/101/thumb?max=320')
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [makeEntry({ id: 7, media_count: 2 })],
      total: 1,
    } as never)
    vi.mocked(mediaApi.listByEntry).mockResolvedValue([
      { id: 101, media_type: 'image' },
      { id: 102, media_type: 'video' },
    ] as never)
    const { container } = await mountView()

    // Full originals decoded gigabytes in WebKit and OOM-killed the machine —
    // the timeline must request a cached thumbnail, sized for its 56px row.
    expect(mediaApi.thumbUrl).toHaveBeenCalledWith(101, 320)
    expect(mediaApi.fileUrl).not.toHaveBeenCalled()
    // Off the main thread: the row image must not block a scroll frame.
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe('/api/v1/media/101/thumb?max=320')
    expect(img.getAttribute('decoding')).toBe('async')
  })

  it('takes thumb_media_id from the list without a per-row request', async () => {
    vi.mocked(mediaApi.thumbUrl).mockImplementation((id) => `/thumb/${id}`)
    vi.mocked(entriesApi.list).mockResolvedValue({
      items: [
        makeEntry({ id: 7, media_count: 2, thumb_media_id: 55 }),
        // null = the backend says there is no image; not a missing field.
        makeEntry({ id: 8, media_count: 1, thumb_media_id: null }),
      ],
      total: 2,
    } as never)
    const { container } = await mountView()

    const imgs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))
    expect(imgs).toEqual(['/thumb/55'])
    expect(mediaApi.listByEntry).not.toHaveBeenCalled()
  })
})
