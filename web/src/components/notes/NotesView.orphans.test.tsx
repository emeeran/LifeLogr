import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { useNotesStore } from '../../stores/notes'
import { resetStores } from '../../test/stores'
import NotesView from './NotesView'
import { flushPromises, stubBrowser } from './testNotes'

/**
 * Notebook deletes must never hide notes or sub-notebooks: a notebook whose
 * parent is not live is shown at the top level, and a note whose notebook is
 * not live is shown under Unfiled.
 */

vi.mock('@tanstack/react-virtual', async () => (await import('./testNotes')).virtualAllRows())
vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})
vi.mock('./NoteEditor', () => ({ default: () => null }))

beforeEach(() => {
  resetStores(useNotesStore)
  localStorage.clear()
  stubBrowser()
})

describe('NotesView tree after a notebook delete', () => {
  it('shows orphaned notebooks at the top level and orphaned notes as Unfiled', async () => {
    vi.mocked(notesApi.list).mockResolvedValue({
      items: [
        {
          id: 1,
          folder_id: 77, // notebook no longer in the live list
          parent_note_id: null,
          title: 'Stranded note',
          is_pinned: false,
          sort_order: 0,
          color: null,
          tags: [],
          updated_at: '2026-01-02T00:00:00',
        },
      ],
      total: 1,
    } as never)
    vi.mocked(notesApi.listFolders).mockResolvedValue([
      // parent 99 is deleted: this notebook must still appear, as a root.
      { id: 4, name: 'Orphan notebook', parent_id: 99, note_count: 0, color: null },
    ] as never)

    const { container } = render(<NotesView />)
    await flushPromises()

    const row = (name: string) => screen.getByRole('treeitem', { name })
    expect(row('Orphan notebook').getAttribute('aria-level')).toBe('1')
    // Close All Notes, open Unfiled: what is listed is Unfiled's.
    fireEvent.click(row('All Notes'))
    expect(container.querySelectorAll('.note-leaf')).toHaveLength(0)
    fireEvent.click(row('Unfiled'))
    expect(Array.from(container.querySelectorAll('.note-leaf'), (r) => r.textContent)).toEqual([
      'Stranded note',
    ])
  })
})
