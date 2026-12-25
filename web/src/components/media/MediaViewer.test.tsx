import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { API_BASE_PATH } from '../../api/client'
import type { MediaResponse } from '../../types'
import MediaViewer from './MediaViewer'

/**
 * LW-6.1 — the viewer decodes the cached ≤640px /thumb while the display is
 * within ~2× the viewport and only swaps to the full /file original once the
 * user zooms past that; download always points at the full original.
 */

const item: MediaResponse = {
  id: 7,
  entry_id: 1,
  filename: 'photo.jpg',
  media_type: 'image',
  file_size: 2048,
  caption: null,
  created_at: '',
}
const src = (selector: string) => document.querySelector(selector)?.getAttribute('src')

describe('MediaViewer thumbnail-first display', () => {
  it('renders a fit-to-screen image from the thumb endpoint', () => {
    render(<MediaViewer items={[item]} index={0} />)
    expect(src('img')).toBe(`${API_BASE_PATH}/media/7/thumb`)
  })

  it('keeps the download link on the full original', () => {
    render(<MediaViewer items={[item]} index={0} />)
    expect(screen.getByLabelText('Download').getAttribute('href')).toBe(
      `${API_BASE_PATH}/media/7/file`,
    )
  })

  it('swaps to the full original once zoom passes ~2× viewport', () => {
    render(<MediaViewer items={[item]} index={0} />)
    const zoomIn = screen.getByLabelText('Zoom in')
    // zoom steps 0.25 from 1; 1.75 still uses the thumb, 2.25 does not.
    for (let i = 0; i < 3; i += 1) fireEvent.click(zoomIn)
    expect(src('img')).toBe(`${API_BASE_PATH}/media/7/thumb`)
    for (let i = 0; i < 2; i += 1) fireEvent.click(zoomIn)
    expect(src('img')).toBe(`${API_BASE_PATH}/media/7/file`)
    // Zooming back out to fit returns to the cheap decode.
    fireEvent.click(screen.getByLabelText('Reset zoom'))
    expect(src('img')).toBe(`${API_BASE_PATH}/media/7/thumb`)
  })

  it('always streams the full file for video (no thumb endpoint)', () => {
    render(
      <MediaViewer
        items={[{ ...item, id: 9, media_type: 'video', filename: 'clip.mp4' }]}
        index={0}
      />,
    )
    expect(src('video')).toBe(`${API_BASE_PATH}/media/9/file`)
  })
})
