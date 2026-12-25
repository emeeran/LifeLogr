/**
 * MediaGrid failure states (T30).
 *
 * A failed delete toasts and a failed load shows an inline error banner — the
 * same contracts as the twin MediaTimelineView.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { settle } from '../../composables/useConfirm'
import { useToastStore } from '../../stores/toast'
import { resetStores } from '../../test/stores'
import type { MediaResponse } from '../../types'
import MediaGrid from './MediaGrid'

const { listByEntry, deleteMedia, fileUrl, thumbUrl } = vi.hoisted(() => ({
  listByEntry: vi.fn(),
  deleteMedia: vi.fn(),
  fileUrl: vi.fn(() => ''),
  thumbUrl: vi.fn((id: number, max?: number) => `/thumb/${id}?max=${max}`),
}))
vi.mock('../../api/media', () => ({
  mediaApi: { listByEntry, delete: deleteMedia, fileUrl, thumbUrl },
}))

function media(id: number, media_type: string, filename: string): MediaResponse {
  return {
    id,
    entry_id: 5,
    filename,
    media_type,
    file_size: 1024,
    caption: null,
    created_at: '2026-01-02T10:00:00',
  }
}
const audio = (id: number) => media(id, 'audio', `memo-${id}.webm`)
const video = (id: number) => media(id, 'video', `clip-${id}.mp4`)

beforeEach(() => {
  resetStores(useToastStore)
  listByEntry.mockReset()
  deleteMedia.mockReset()
  // Keep the (intentional) warning out of the test output, but keep it assertable.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

async function mountGrid() {
  const onDeleted = vi.fn()
  const view = render(<MediaGrid entryId={5} mediaCount={1} onDeleted={onDeleted} />)
  await act(async () => {})
  return { ...view, onDeleted }
}

describe('MediaGrid load failure', () => {
  it('shows an error banner instead of a silently empty grid', async () => {
    listByEntry.mockRejectedValue(new Error('backend down'))
    const { container } = await mountGrid()
    expect(screen.queryByRole('alert')).toBeTruthy()
    expect(container.textContent).toContain("Couldn't load attachments")
    expect(container.textContent).toContain('backend down')
    expect(console.warn).toHaveBeenCalledWith(
      '[MediaGrid] failed to load attachments:',
      expect.any(Error),
    )
  })

  it('clears the banner once a later load succeeds', async () => {
    listByEntry.mockRejectedValueOnce(new Error('backend down'))
    const { container, rerender } = await mountGrid()
    expect(screen.queryByRole('alert')).toBeTruthy()

    listByEntry.mockResolvedValue([audio(11)])
    rerender(<MediaGrid entryId={5} mediaCount={2} />) // refetches
    await act(async () => {})

    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.textContent).toContain('memo-11.webm')
  })
})

describe('MediaGrid delete failure', () => {
  it('toasts instead of throwing an unhandled rejection, keeping the tile', async () => {
    listByEntry.mockResolvedValue([audio(11)])
    deleteMedia.mockRejectedValue(new Error('media in use'))
    const { container, onDeleted } = await mountGrid()

    fireEvent.click(screen.getByLabelText('Remove attachment'))
    await act(async () => settle(true)) // confirm the removal

    const { toasts } = useToastStore.getState()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('error')
    expect(toasts[0].message).toContain('Failed to delete media')
    expect(toasts[0].message).toContain('media in use')
    // The tile is still there — the grid state was not mutated on failure.
    expect(container.textContent).toContain('memo-11.webm')
    expect(onDeleted).not.toHaveBeenCalled()
  })

  it('still removes the tile and emits when the delete succeeds', async () => {
    listByEntry.mockResolvedValue([audio(11)])
    deleteMedia.mockResolvedValue(undefined)
    const { container, onDeleted } = await mountGrid()

    fireEvent.click(screen.getByLabelText('Remove attachment'))
    await act(async () => settle(true))

    expect(container.textContent).not.toContain('memo-11.webm')
    expect(onDeleted).toHaveBeenCalledTimes(1)
  })
})

describe('MediaGrid video tile', () => {
  it('renders the poster thumbnail and mounts no <video> while the poster holds', async () => {
    // An ungated <video preload="metadata"> here downloaded the full file just
    // to draw the tile.
    listByEntry.mockResolvedValue([video(9)])
    const { container } = await mountGrid()

    expect(thumbUrl).toHaveBeenCalledWith(9, 320)
    const img = container.querySelector('img')!
    expect(img.getAttribute('src')).toBe('/thumb/9?max=320')
    expect(container.querySelector('video')).toBeNull()

    // No poster (ffmpeg missing, older backend): VideoThumb's viewport-gated
    // <video> takes over — offscreen that is still only the icon.
    fireEvent.error(img)
    expect(fileUrl).toHaveBeenCalledWith(9)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('video')).toBeNull()
  })
})
