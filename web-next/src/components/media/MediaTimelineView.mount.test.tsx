import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { mediaApi } from '../../api/media'
import MediaTimelineView from './MediaTimelineView'

/** Mount smoke test for MediaTimelineView — mount-crash guard. */
vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})
vi.mock('./MediaViewer', () => ({ default: () => null }))

beforeEach(() => {
  vi.clearAllMocks()
})

async function mount() {
  const { container } = render(<MediaTimelineView />)
  await act(async () => {})
  return container
}

const item = (over: object) => ({
  items: [
    {
      id: 5,
      entry_id: 11,
      entry_date: '2026-01-02',
      entry_title: null,
      size: 2048,
      ...over,
    },
  ],
  total: 1,
})

describe('MediaTimelineView mount', () => {
  it('mounts with no media and shows the empty state', async () => {
    const container = await mount()
    expect(container.textContent).toContain('All')
    expect(container.textContent).toContain('No media yet')
  })

  it('mounts with media grouped by entry date', async () => {
    vi.mocked(mediaApi.listAll).mockResolvedValue(
      item({ entry_title: 'Beach day', filename: 'photo.jpg', media_type: 'image' }) as never,
    )
    const container = await mount()
    expect(container.textContent).toContain('photo.jpg')
    // Tiles are ≤ ~130px square: they ask for the small thumbnail variant.
    expect(mediaApi.thumbUrl).toHaveBeenLastCalledWith(5, 320)
  })

  it('shows video tiles as the poster image, without mounting decoding <video> elements (LW-6.2)', async () => {
    vi.mocked(mediaApi.listAll).mockResolvedValue(
      item({ filename: 'clip.mp4', media_type: 'video' }) as never,
    )
    const container = await mount()
    // The actual frame-decoding element only mounts when there is no poster
    // AND VideoThumb's observer fires — which never happens without a real
    // viewport.
    expect(container.textContent).toContain('clip.mp4')
    expect(mediaApi.thumbUrl).toHaveBeenLastCalledWith(5, 320)
    const img = container.querySelector('img')!
    expect(img.getAttribute('alt')).toBe('')
    expect(container.querySelector('video')).toBeNull()
  })
})
