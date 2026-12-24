import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { todayIsoKey } from '../../composables/useFormat'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useUiStore } from '../../stores/ui'
import { live, resetStores } from '../../test/stores'
import CalendarGrid from './CalendarGrid'

/**
 * "Write today" / "Continue today": today's entry is looked up independently
 * of the displayed month, an existing entry is opened (never duplicated), and
 * a failed lookup starts nothing.
 */

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})

const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore)
})

async function mountGrid() {
  render(<CalendarGrid />)
  await act(async () => {})
}

const writeButton = () => screen.getByRole('button', { name: /(Write|Continue) today/ })
async function clickWrite() {
  await act(async () => void fireEvent.click(writeButton()))
}

describe('CalendarGrid write today', () => {
  it("opens today's latest entry and labels the button Continue", async () => {
    const today = todayIsoKey()
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
      { id: 3, entry_date: today, title: 'a' },
      { id: 9, entry_date: today, title: 'b' },
    ] as never)
    await mountGrid()
    expect(writeButton().textContent).toContain('Continue today')
    await clickWrite()
    expect(ui.editingEntryId).toBe(9)
  })

  it('starts a new entry for today when there is none', async () => {
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([])
    await mountGrid()
    expect(writeButton().textContent).toContain('Write today')
    await clickWrite()
    expect(ui.editingEntryId).toBe(-1)
    expect(ui.newEntryDate).toBe(todayIsoKey())
  })

  it('starts nothing when the lookup fails', async () => {
    vi.mocked(entriesApi.calendarMonth).mockResolvedValue([])
    await mountGrid()
    ui.editingEntryId = 5
    vi.mocked(entriesApi.calendarMonth).mockRejectedValue(new Error('offline'))
    await clickWrite()
    expect(ui.editingEntryId).toBe(5)
  })
})
