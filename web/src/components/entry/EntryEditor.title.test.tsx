import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { live, resetStores } from '../../test/stores'
import EntryEditor from './EntryEditor'
import type { EntryEditorHandle } from './entryEditorHandle'

/**
 * TITLE-7 — editor save wiring for auto-title (EntryEditor):
 * save with an empty title fills it from the body's first line; a typed
 * title is never overwritten. (The pure derivation rules live in
 * utils/autoTitle.test.ts; the maintenance mirror in the backend suite.)
 */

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
  return { tagsApi: makeTagsApiMock({ listAll: vi.fn(async () => []) }) }
})

const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore, useTemplatesStore)
  vi.clearAllMocks()
  vi.mocked(entriesApi.create).mockImplementation((async (payload: object) => ({
    id: 7,
    ...payload,
  })) as never)
  vi.mocked(entriesApi.update).mockResolvedValue({ id: 7 } as never)
})

async function mountNewEditor() {
  const handle = createRef<EntryEditorHandle>()
  render(<EntryEditor ref={handle} />)
  await act(async () => void ui.requestNewEntry('2026-11-07'))
  return handle
}

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const bodyField = () => screen.getByPlaceholderText('Write your thoughts...')

describe('EntryEditor auto-title on save (TITLE-7)', () => {
  it('save with an empty title fills it from the body first line', async () => {
    const handle = await mountNewEditor()
    type(bodyField(), '# Ridge walk\n\nNotes about the hike.')

    let saved: boolean | undefined
    await act(async () => {
      saved = await handle.current!.save()
    })
    expect(saved).toBe(true)
    expect(entriesApi.create).toHaveBeenCalledTimes(1)
    expect(vi.mocked(entriesApi.create).mock.calls[0][0].title).toBe('Ridge walk')
  })

  it('a typed title is never overwritten by the body', async () => {
    const handle = await mountNewEditor()
    type(screen.getByLabelText('Entry title'), 'My own title')
    type(bodyField(), '# Heading that must be ignored\n\nBody.')

    await act(async () => void (await handle.current!.save()))
    expect(entriesApi.create).toHaveBeenCalledTimes(1)
    expect(vi.mocked(entriesApi.create).mock.calls[0][0].title).toBe('My own title')
  })
})
