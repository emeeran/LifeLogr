import { createRef } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { entriesApi } from '../../api/entries'
import { recordingsApi } from '../../api/recordings'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import { makeEntryMock } from '../../test/apiMocks'
import { live, resetStores } from '../../test/stores'
import EntryEditor from './EntryEditor'
import type { EntryEditorHandle } from './entryEditorHandle'

/** Mount smoke test for EntryEditor (journal editor). */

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
})

async function mountEditor() {
  const handle = createRef<EntryEditorHandle>()
  const view = render(<EntryEditor ref={handle} />)
  await act(async () => {})
  return { ...view, handle }
}

const textarea = () => screen.getByPlaceholderText<HTMLTextAreaElement>('Write your thoughts...')

describe('EntryEditor mount', () => {
  it('mounts a new (unsaved) entry without throwing during setup', async () => {
    act(() => void ui.requestNewEntry('2026-10-18'))
    const { container, handle } = await mountEditor()
    expect(container.firstElementChild).toBeTruthy()
    expect(textarea().value).toBe('')
    // Far enough to expose its handle.
    expect(handle.current?.save).toBeDefined()
  })

  it('mounts while loading an existing entry id', async () => {
    vi.mocked(entriesApi.get).mockResolvedValue(makeEntryMock({ body: 'stored text' }) as never)
    act(() => ui.startEditing(42))
    await mountEditor()
    expect(entriesApi.get).toHaveBeenCalledWith(42)
    expect(textarea().value).toBe('stored text')
  })

  it('drops a pending autosave when the edited entry switches (no cross-entry wipe)', async () => {
    vi.useFakeTimers()
    try {
      // Entry 43's fetch hangs: the switch's load window stays open, so a
      // stale autosave timer would fire while the buffers are cleared.
      let release43!: (v: unknown) => void
      const gate43 = new Promise((resolve) => {
        release43 = resolve
      })
      vi.mocked(entriesApi.get).mockImplementation((async (id: number) => {
        if (id === 43) await gate43
        return makeEntryMock({ id, body: id === 42 ? 'entry A text' : `entry ${id} text` })
      }) as never)
      await mountEditor()

      // Open entry 42 while the editor is mounted (the real flow) so the
      // id-switch watcher runs loadEntry.
      await act(async () => ui.startEditing(42))

      // Arm the debounced autosave with entry 42's content.
      fireEvent.change(textarea(), { target: { value: 'entry A text, edited' } })
      expect(ui.editorIsDirty).toBe(true)

      // Switch entries before the debounce fires. The pending save reads the
      // buffers and the target id at fire time — letting it run would PATCH
      // entry 43 with whatever is in the buffers (empty mid-load).
      await act(async () => ui.startEditing(43))
      await act(() => vi.advanceTimersByTimeAsync(10_000))

      expect(entriesApi.update).not.toHaveBeenCalled()
      // The outgoing edits live on in entry 42's crash draft.
      const drafts = JSON.parse(localStorage.getItem('lifelogr-entry-drafts')!)
      expect(drafts['42'].body).toBe('entry A text, edited')

      await act(async () => release43(undefined))
      expect(textarea().value).toBe('entry 43 text')
    } finally {
      vi.useRealTimers()
    }
  })

  // ── MIC-5: mic in the bottom controls bar ──
  // The FAB was removed (MIC-1): the mic trigger lives in the editor's bottom
  // controls bar; the recording pill stays a popover anchored
  // above that band (bottom-20, MIC-2).
  it('mic sits in the bottom controls bar (no Save button)', async () => {
    await mountEditor()
    await act(async () => ui.startEditing(42))

    const mic = screen.getByRole<HTMLButtonElement>('button', { name: 'Record voice memo' })
    // Same controls bar as the attach button (entries autosave — the old
    // Save button is gone).
    const attach = screen.getByRole('button', { name: 'Attach files' })
    expect(mic.parentElement).toBe(attach.parentElement)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    // With a persisted entry the mic is enabled.
    expect(mic.disabled).toBe(false)
  })

  it('clicking the mic starts a recording; the pill band anchors above', async () => {
    const { container } = await mountEditor()
    await act(async () => ui.startEditing(42))

    const mic = screen.getByRole<HTMLButtonElement>('button', { name: 'Record voice memo' })
    expect(mic.disabled).toBe(false)
    await act(async () => void fireEvent.click(mic))
    expect(recordingsApi.start).toHaveBeenCalledTimes(1)

    // The recording pill (FloatingRecorder) mounts in the bottom-20 popover
    // band — happy-dom has no layout, so the "above the button" contract
    // (MIC-2) is the anchor class, not geometry. Its Stop control carries the
    // same "Stop recording" label the toolbar mic switches to while recording.
    const pillBand = container.querySelector('.bottom-20')
    expect(pillBand).not.toBeNull()
    expect(pillBand!.textContent).toContain('Stop')
    expect(pillBand!.querySelector('button[title="Stop recording"]')).not.toBeNull()
  })
})
