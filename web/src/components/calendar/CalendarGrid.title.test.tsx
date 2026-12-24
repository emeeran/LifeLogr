/**
 * Literal `\n` rendering in calendar day cells (T38a).
 *
 * Day-cell titles come from the entry body's first line and can carry the
 * two-character backslash-n sequence (AI output, pasted JSON, imports);
 * CalendarCell renders `title` verbatim, so the grid normalizes it in its
 * entry view model.
 */
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import CalendarGrid from './CalendarGrid'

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

async function mountWith(entry: { id: number; title: string | null; day: string }) {
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  vi.mocked(entriesApi.calendarMonth).mockResolvedValue([
    {
      id: entry.id,
      title: entry.title,
      entry_date: `${month}-${entry.day}`,
      mood: null,
      is_encrypted: false,
      word_count: 2,
      tags: [],
    },
  ])
  const view = render(<CalendarGrid />)
  await act(async () => {})
  return view.container
}

describe('CalendarGrid day-cell title normalization', () => {
  it('renders a title containing the literal \\n sequence as a space', async () => {
    // '\\n' in TS source = the two-character sequence backslash + n.
    const grid = await mountWith({ id: 7, title: 'Beach\\nday', day: '04' })
    expect(grid.textContent).toContain('Beach day')
    expect(grid.textContent).not.toContain('\\n')
  })

  it('keeps the untitled fallback for null titles', async () => {
    const grid = await mountWith({ id: 8, title: null, day: '05' })
    expect(grid.textContent).toContain('Journal entry')
  })
})
