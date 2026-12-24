/** Entry tags are explicit: the chip row edits them, saves send `tag_ids`, and
 *  a #token in the body stays plain text. */
import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { makeEntryMock } from '../../test/apiMocks'
import { live, resetStores } from '../../test/stores'
import EntryEditor from './EntryEditor'
import type { EntryEditorHandle } from './entryEditorHandle'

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
vi.mock('../../api/templates', async () => {
  const { makeTemplatesApiMock } = await import('../../test/apiMocks')
  return { templatesApi: makeTemplatesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return {
    tagsApi: makeTagsApiMock({
      listAll: vi.fn(async () => [
        { id: 1, name: 'beach' },
        { id: 2, name: 'work' },
      ]),
    }),
  }
})

const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore, useTemplatesStore)
  vi.clearAllMocks()
})

it('adds and removes chips and sends tag_ids on save', async () => {
  vi.mocked(entriesApi.get).mockResolvedValue(
    makeEntryMock({ title: 't', body: 'see #beach', mood: 'calm', tags: [{ id: 2, name: 'work' }] }) as never,
  )
  vi.mocked(entriesApi.update).mockResolvedValue(makeEntryMock() as never)
  act(() => ui.startEditing(42))
  const handle = createRef<EntryEditorHandle>()
  render(<EntryEditor ref={handle} />)
  await act(async () => {})
  expect(screen.queryByRole('button', { name: 'Remove tag beach' })).toBeNull()

  const input = screen.getByLabelText<HTMLInputElement>('Add tag')
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: 'bea' } })
  await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }))
  expect(input.value).toBe('')
  expect(screen.queryByRole('button', { name: 'Remove tag beach' })).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove tag work' }))

  await act(async () => void (await handle.current!.save()))
  expect(entriesApi.update).toHaveBeenCalledWith(
    42,
    expect.objectContaining({ tag_ids: [1], body: 'see #beach', mood: 'calm' }),
  )
})
