import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import CalendarGrid from './CalendarGrid'

/**
 * Mount smoke test for CalendarGrid — setup-order / mount-crash guard.
 */

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore)
})

async function mountGrid() {
  const view = render(<CalendarGrid />)
  await act(async () => {})
  return view
}

describe('CalendarGrid mount', () => {
  it('mounts an empty month without throwing during setup', async () => {
    const { container } = await mountGrid()
    expect(container.firstElementChild).toBeTruthy()
    // The month grid always lays out all 42 cells, even when empty.
    expect(container.querySelectorAll('.grid.gap-px > *')).toHaveLength(42)
  })

  it('mounts with month entries and renders them in their cells', async () => {
    const now = new Date()
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
      {
        id: 7,
        title: 'Beach day',
        body: '',
        entry_date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-04`,
        tags: [],
      },
    ] as never)

    const { container } = await mountGrid()
    expect(container.textContent).toContain('Beach day')
  })
})
