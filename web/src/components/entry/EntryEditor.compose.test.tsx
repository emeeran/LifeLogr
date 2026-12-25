/**
 * Desktop compose streamlining: new entries start blank (no silent template),
 * a "Start from a template" chip is offered instead, the header's calendar
 * button opens a month picker that sets the date, an explicit new entry puts
 * the caret in the body, and there is no Save button (entries autosave).
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { templatesApi } from '../../api/templates'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { live, resetStores } from '../../test/stores'
import EntryEditor from './EntryEditor'

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/media', async () => {
  const { makeMediaApiMock } = await import('../../test/apiMocks')
  return { mediaApi: makeMediaApiMock() }
})
vi.mock('../../api/ai', async () => {
  const { makeAiMocks } = await import('../../test/apiMocks')
  return makeAiMocks()
})
vi.mock('../../api/encryption', async () => {
  const { makeEncryptionMocks } = await import('../../test/apiMocks')
  return makeEncryptionMocks({ encryptionStatus: vi.fn(async () => ({ is_encrypted: false })) })
})
vi.mock('../../api/recordings', async () => {
  const { makeRecordingsApiMock } = await import('../../test/apiMocks')
  return { recordingsApi: makeRecordingsApiMock() }
})
const TEMPLATES = vi.hoisted(() => [
  { id: 7, name: 'Daily reflection', body: '## Today\n', is_builtin: true },
  { id: 9, name: 'Gratitude', body: '- \n', is_builtin: true },
])
vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test/apiMocks')
  return { templatesApi: makeTemplatesApiMock({ list: vi.fn(async () => TEMPLATES) }) }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})

const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore, useTemplatesStore)
})

async function mountNew(date = '2026-12-15') {
  act(() => void ui.requestNewEntry(date))
  const view = render(<EntryEditor />)
  await act(async () => {})
  return view
}

const textarea = () => screen.getByPlaceholderText<HTMLTextAreaElement>('Write your thoughts...')
const dateField = () => screen.getByLabelText<HTMLInputElement>('Entry date (dd-mm-yyyy)')
const pickerButton = () => screen.getByRole('button', { name: 'Pick a date' })
const picker = () => screen.queryByRole('dialog', { name: 'Pick a date' })

describe('EntryEditor desktop compose', () => {
  it('starts blank and offers a template chip', async () => {
    await mountNew()
    expect(textarea().value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>('Entry title').value).toBe('')
    expect(localStorage.getItem('lifelogr-default-template')).not.toBe('7')
    expect(screen.queryByRole('button', { name: 'Start from a template' })).not.toBeNull()
  })

  it('clears an old auto-picked default once, keeps a deliberate one', async () => {
    localStorage.setItem('lifelogr-default-template', '7') // first built-in
    const { unmount } = await mountNew()
    expect(textarea().value).toBe('')
    // Storing null removes the key.
    expect(localStorage.getItem('lifelogr-default-template')).toBeNull()
    unmount()

    localStorage.clear()
    localStorage.setItem('lifelogr-default-template', '9') // user's own pick
    await mountNew()
    expect(textarea().value).toBe('- \n')
  })

  it('the calendar button opens a picker that sets the date', async () => {
    const { container } = await mountNew('2026-12-15')
    fireEvent.click(pickerButton())
    fireEvent.click(screen.getByRole('button', { name: '2026-12-03' }))
    expect(dateField().value).toBe('03-12-2026')
    expect(container.textContent).toContain('Thursday')
    expect(picker()).toBeNull()
  })

  it('a typed date on an existing entry autosaves it', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(entriesApi.get).mockResolvedValue({
        id: 42, entry_date: '2026-12-15', title: 't', body: 'b', tags: [],
        mood: null, is_encrypted: false, template_id: null,
      } as never)
      act(() => ui.startEditing(42))
      render(<EntryEditor />)
      await act(async () => {})
      fireEvent.change(dateField(), { target: { value: '01-12-2026' } })
      await act(() => vi.advanceTimersByTimeAsync(5000))
      expect(entriesApi.update).toHaveBeenCalledWith(
        42,
        expect.objectContaining({ entry_date: '2026-12-01' }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('Escape closes only the date picker, not the editor', async () => {
    await mountNew('2026-12-15')
    fireEvent.click(pickerButton())
    expect(picker()).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(picker()).toBeNull()
    expect(ui.editingEntryId).toBe(-1)
  })

  it('keeps the template cleanup pending when templates failed to load', async () => {
    vi.mocked(templatesApi.list).mockRejectedValueOnce(new Error('offline'))
    localStorage.setItem('lifelogr-default-template', '7')
    await mountNew()
    expect(localStorage.getItem('lifelogr-template-autopick-cleared')).not.toBe('true')
  })

  it('focuses the body on an explicit new entry and has no Save button', async () => {
    await mountNew()
    expect(document.activeElement).toBe(textarea())
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
})
