import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useUiStore } from '../../stores/ui'
import { live, resetStores } from '../../test/stores'
import CalendarGrid from './CalendarGrid'

/**
 * "Go to date" opens the entry that exists on the picked day, also in another
 * month, where moving the grid starts a competing fetch of the month list.
 */

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})
vi.mock('../common/GoToDateModal', () => ({
  default: ({ onSelect }: { onSelect: (iso: string) => void }) => (
    <button onClick={() => onSelect('2020-03-15')}>pick 15 March 2020</button>
  ),
}))

const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore)
})

async function pickDate() {
  render(<CalendarGrid />)
  await act(async () => {})
  await act(async () => void fireEvent.click(screen.getByText('pick 15 March 2020')))
}

const march2020 = (rows: object[]) =>
  vi.mocked(entriesApi.calendarMonth).mockImplementation(
    async (y, m) => (y === 2020 && m === 3 ? rows : []) as never,
  )

describe('CalendarGrid go to date', () => {
  it('opens the entry on that day in another month', async () => {
    march2020([{ id: 42, entry_date: '2020-03-15', title: 'Spring', tags: [] }])
    await pickDate()
    expect(ui.editingEntryId).toBe(42)
  })

  it('starts a new entry when the day has none', async () => {
    march2020([{ id: 42, entry_date: '2020-03-16', title: 'Other day', tags: [] }])
    await pickDate()
    expect(ui.editingEntryId).toBe(-1)
    expect(ui.newEntryDate).toBe('2020-03-15')
  })

  it('starts nothing when the lookup fails', async () => {
    vi.mocked(entriesApi.calendarMonth).mockImplementation(async (y) => {
      if (y === 2020) throw new Error('offline')
      return []
    })
    render(<CalendarGrid />)
    await act(async () => {})
    ui.editingEntryId = 5
    await act(async () => void fireEvent.click(screen.getByText('pick 15 March 2020')))
    expect(ui.editingEntryId).toBe(5)
  })
})
