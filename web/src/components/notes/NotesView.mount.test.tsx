import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { useNotesStore } from '../../stores/notes'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import NotesView from './NotesView'
import { flushPromises, stubBrowser } from './testNotes'

vi.mock('@tanstack/react-virtual', async () => (await import('./testNotes')).virtualAllRows())
vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return { tagsApi: makeTagsApiMock() }
})
vi.mock('../../utils/fileDialog', () => ({ pickFile: vi.fn(async () => null) }))
vi.mock('./NoteEditor', () => ({ default: () => null }))

const note = {
  id: 1,
  folder_id: 3,
  parent_note_id: null,
  title: 'Pinned note',
  is_pinned: true,
  is_encrypted: false,
  color: null,
  sort_order: 0,
  tags: [],
  body_snippet: '',
  updated_at: '2026-01-02T00:00:00',
  created_at: '2026-01-02T00:00:00',
}
function withLibrary() {
  vi.mocked(notesApi.list).mockResolvedValue({ items: [note], total: 1 } as never)
  vi.mocked(notesApi.listFolders).mockResolvedValue([
    { id: 3, name: 'Work', parent_id: null, note_count: 1 },
  ] as never)
}

beforeEach(() => {
  resetStores(useNotesStore, useUiStore)
  localStorage.clear()
  stubBrowser()
  vi.mocked(notesApi.list).mockResolvedValue({ items: [], total: 0 } as never)
  vi.mocked(notesApi.listFolders).mockResolvedValue([])
  vi.mocked(notesApi.get).mockResolvedValue({ ...note, body: '', pages: [] } as never)
})

async function mountView() {
  const { container } = render(<NotesView />)
  await flushPromises()
  return container
}

describe('NotesView mount', () => {
  it('mounts with an empty notebook store and renders the tree rail', async () => {
    const container = await mountView()
    // With zero notebooks a note can still be created (it lands in Unfiled), so
    // both CTAs are offered — never a dead end.
    expect(container.textContent).toContain('No note selected')
    expect(container.textContent).toContain('New note')
    expect(container.textContent).toContain('New notebook')
    expect(screen.getByRole('tree')).toBeTruthy()
  })

  it('mounts with notes + folders returned by the API and opens the first note', async () => {
    withLibrary()
    const container = await mountView()
    expect(notesApi.get).toHaveBeenCalledWith(1)
    // The open note's notebook springs open: the leaf shows under All Notes too.
    expect(container.querySelectorAll('.note-leaf.active')).toHaveLength(2)
  })

  it('switches to List mode and opens a row menu with every note action', async () => {
    withLibrary()
    const container = await mountView()
    fireEvent.click(screen.getByLabelText('List with previews'))
    expect(container.querySelector('#notes-sort')).toBeTruthy()

    fireEvent.contextMenu(container.querySelector('.note-card')!, { clientX: 10, clientY: 10 })
    await flushPromises()
    const labels = screen.getAllByRole('menuitem').map((b) => b.textContent)
    expect(labels).toEqual(['Open', 'Rename…', 'Unpin', 'Move to notebook…', 'Delete note'])
  })

  it('moves a note through the row menu’s notebook list', async () => {
    withLibrary()
    const container = await mountView()
    fireEvent.contextMenu(container.querySelector('.note-leaf')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to notebook…' }))
    const choices = screen.getAllByRole('menuitem').map((b) => b.textContent)
    expect(choices).toEqual(['Unfiled', 'Work'])
    vi.mocked(notesApi.update).mockResolvedValue({ ...note, body: '', folder_id: null } as never)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unfiled' }))
    await flushPromises()
    expect(notesApi.update).toHaveBeenCalledWith(1, { clear_folder: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renames a leaf inline: Enter commits once, Escape cancels', async () => {
    withLibrary()
    const container = await mountView()
    vi.mocked(notesApi.update).mockClear()
    const edit = () => {
      fireEvent.doubleClick(container.querySelector('.note-leaf-main')!)
      const input = container.querySelector('.rename-note-input')!
      fireEvent.change(input, { target: { value: 'Renamed' } })
      return input
    }
    fireEvent.keyDown(edit(), { key: 'Escape' })
    await flushPromises()
    expect(notesApi.update).not.toHaveBeenCalled()

    vi.mocked(notesApi.update).mockResolvedValue({ ...note, body: '', title: 'Renamed' } as never)
    fireEvent.keyDown(edit(), { key: 'Enter' })
    await flushPromises()
    expect(vi.mocked(notesApi.update).mock.calls).toEqual([[1, { title: 'Renamed' }]])
    expect(container.querySelector('.note-leaf')?.textContent).toContain('Renamed')
  })
})
