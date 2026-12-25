import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { resetStores } from '../../test/stores'
import { saveFile } from '../../utils/fileDialog'
import NoteEditor from './NoteEditor'
import { flushPromises, makeNote, stubBrowser } from './testNotes'

/**
 * NoteEditor single-note Markdown export (T32): the export must go through
 * the shared API client (blobRequest), not a raw fetch — i.e. the request
 * carries the /api/v1 base path of the client, and a non-2xx response
 * surfaces as a toast built from ApiError's parsed `detail`, not a bare
 * status code.
 */

vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../entry/AiDrawerPanel', () => ({ default: () => null }))
vi.mock('../../utils/fileDialog', () => ({ saveFile: vi.fn(async () => true) }))

const fetchMock = vi.fn()

beforeEach(() => {
  resetStores(useNotesStore, useToastStore)
  fetchMock.mockReset()
  vi.mocked(saveFile).mockClear()
  stubBrowser(fetchMock)
})

async function clickExport() {
  render(<NoteEditor note={makeNote()} folders={[]} allTags={[]} />)
  await flushPromises()
  // Export lives in the header's "⋯" note menu.
  fireEvent.click(screen.getByLabelText('More note actions'))
  fireEvent.click(screen.getByRole('menuitem', { name: /Export as Markdown/ }))
  await flushPromises()
}

describe('NoteEditor exportMarkdown (T32)', () => {
  it('downloads the blob fetched through the shared client path', async () => {
    const blob = new Blob(['---\ntitle: Hello\n---\n\n# Hi'])
    fetchMock.mockResolvedValue({ ok: true, status: 200, blob: async () => blob })

    await clickExport()

    // blobRequest prefixes the client's /api/v1 base.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls).toContain('/api/v1/notes/1/export/markdown')
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(saveFile).toHaveBeenCalledWith(
      expect.objectContaining({ data: blob, defaultName: 'hello.md' }),
    )
  })

  it('surfaces a non-2xx export as a toast built from the backend detail', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ detail: 'Note not found' }),
    })

    await clickExport()

    const { toasts } = useToastStore.getState()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('error')
    // ApiError.message, not the old bare `Export failed (404)`.
    expect(toasts[0].message).toBe('Export failed: Note not found')
    expect(saveFile).not.toHaveBeenCalled()
  })
})
