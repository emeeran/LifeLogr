/**
 * MediaGrid failure states (T30).
 *
 * `remove()` used to await `mediaApi.delete` unguarded (failed delete =
 * unhandled rejection, no feedback) and `load()` swallowed errors, rendering
 * an empty grid indistinguishable from "no attachments". Both now surface:
 * a toast on delete failure and an inline error banner on load failure —
 * the same contracts as the twin MediaTimelineView.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import type { MediaResponse } from '../../types'
import { useToastStore } from '../../stores/toast'
import { useConfirm } from '../../composables/useConfirm'

const { listByEntry, deleteMedia, fileUrl, thumbUrl } = vi.hoisted(() => ({
  listByEntry: vi.fn(),
  deleteMedia: vi.fn(),
  fileUrl: vi.fn(() => ''),
  thumbUrl: vi.fn((id: number, max?: number) => `/thumb/${id}?max=${max}`),
}))
vi.mock('../../api/media', () => ({
  mediaApi: { listByEntry, delete: deleteMedia, fileUrl, thumbUrl },
}))

function audio(id: number): MediaResponse {
  return {
    id,
    entry_id: 5,
    filename: `memo-${id}.webm`,
    media_type: 'audio',
    file_size: 1024,
    caption: null,
    created_at: '2026-01-02T10:00:00',
  }
}

function video(id: number): MediaResponse {
  return {
    id,
    entry_id: 5,
    filename: `clip-${id}.mp4`,
    media_type: 'video',
    file_size: 4096,
    caption: null,
    created_at: '2026-01-02T10:00:00',
  }
}

let pinia: Pinia

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  listByEntry.mockReset()
  deleteMedia.mockReset()
  // Keep the (intentional) warning out of the test output, but keep it assertable.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

async function mountGrid() {
  const { default: MediaGrid } = await import('./MediaGrid.vue')
  const wrapper = mount(MediaGrid, {
    props: { entryId: 5, mediaCount: 1 },
    global: { plugins: [pinia] },
  })
  await flushPromises()
  return wrapper
}

describe('MediaGrid load failure', () => {
  it('shows an error banner instead of a silently empty grid', async () => {
    listByEntry.mockRejectedValue(new Error('backend down'))

    const wrapper = await mountGrid()

    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.text()).toContain("Couldn't load attachments")
    expect(wrapper.text()).toContain('backend down')
    // The silent `catch { /* ignore */ }` became a traced warning.
    expect(console.warn).toHaveBeenCalledWith(
      '[MediaGrid] failed to load attachments:',
      expect.any(Error),
    )
    wrapper.unmount()
  })

  it('clears the banner once a later load succeeds', async () => {
    listByEntry.mockRejectedValueOnce(new Error('backend down'))
    const wrapper = await mountGrid()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)

    listByEntry.mockResolvedValue([audio(11)])
    await wrapper.setProps({ mediaCount: 2 }) // watch() refetches
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('memo-11.webm')
    wrapper.unmount()
  })
})

describe('MediaGrid delete failure', () => {
  it('toasts instead of throwing an unhandled rejection, keeping the tile', async () => {
    listByEntry.mockResolvedValue([audio(11)])
    deleteMedia.mockRejectedValue(new Error('media in use'))
    const wrapper = await mountGrid()

    const { settle } = useConfirm()
    await wrapper
      .find('button[aria-label="Remove attachment"]')
      .trigger('click')
    settle(true) // confirm the removal
    await flushPromises()

    const toast = useToastStore()
    expect(toast.toasts).toHaveLength(1)
    expect(toast.toasts[0].type).toBe('error')
    expect(toast.toasts[0].message).toContain('Failed to delete media')
    expect(toast.toasts[0].message).toContain('media in use')
    // The tile is still there — the grid state was not mutated on failure.
    expect(wrapper.text()).toContain('memo-11.webm')
    expect(wrapper.emitted('deleted')).toBeUndefined()
    wrapper.unmount()
  })

  it('still removes the tile and emits when the delete succeeds', async () => {
    listByEntry.mockResolvedValue([audio(11)])
    deleteMedia.mockResolvedValue(undefined)
    const wrapper = await mountGrid()

    const { settle } = useConfirm()
    await wrapper
      .find('button[aria-label="Remove attachment"]')
      .trigger('click')
    settle(true)
    await flushPromises()

    expect(wrapper.text()).not.toContain('memo-11.webm')
    expect(wrapper.emitted('deleted')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('MediaGrid video tile', () => {
  it('renders the poster thumbnail and mounts no <video> while the poster holds', async () => {
    // An ungated <video preload="metadata"> here loaded the whole GStreamer
    // stack into the page (+75 MiB per entry) and downloaded the full file
    // just to draw the tile.
    listByEntry.mockResolvedValue([video(9)])
    const wrapper = await mountGrid()

    expect(thumbUrl).toHaveBeenCalledWith(9, 320)
    const img = wrapper.find('img')
    expect(img.attributes('src')).toBe('/thumb/9?max=320')
    expect(wrapper.find('video').exists()).toBe(false)

    // No poster (ffmpeg missing, older backend): VideoThumb's viewport-gated
    // <video> takes over — offscreen that is still only the icon.
    await img.trigger('error')
    await flushPromises()
    expect(fileUrl).toHaveBeenCalledWith(9)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('video').exists()).toBe(false)
    wrapper.unmount()
  })
})
