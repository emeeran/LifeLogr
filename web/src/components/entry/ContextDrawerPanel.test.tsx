import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { contextApi } from '../../api/context'
import ContextDrawerPanel from './ContextDrawerPanel'

/**
 * ContextDrawerPanel in the browser: both sources (photo folder, .ics file) are
 * local paths only the desktop app could pick, so it explains that and never
 * asks the backend — not even with paths left over from the desktop app.
 */
vi.mock('../../api/context', () => ({
  contextApi: { listPhotos: vi.fn(), listCalendar: vi.fn() },
}))

beforeEach(() => localStorage.clear())

function mountPanel() {
  return render(<ContextDrawerPanel entryDate="2026-10-25" entryId={7} />).container
}

describe('ContextDrawerPanel', () => {
  it('makes no API calls when no folder/file is configured', () => {
    mountPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(contextApi.listPhotos).not.toHaveBeenCalled()
    expect(contextApi.listCalendar).not.toHaveBeenCalled()
  })

  it('shows the desktop-only notice in browser builds', () => {
    localStorage.setItem('lifelogr-context-photos-dir', '/home/em/Pictures/roll')
    const panel = mountPanel()
    expect(panel.textContent).toContain('desktop app')
    expect(contextApi.listPhotos).not.toHaveBeenCalled()
  })
})
