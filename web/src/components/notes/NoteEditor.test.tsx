import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { useNotesStore } from '../../stores/notes'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import type { NoteResponse } from '../../types'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import { flushPromises, makeNote, makePage, stubBrowser } from './testNotes'

vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../entry/AiDrawerPanel', () => ({ default: () => null }))

beforeEach(() => {
  resetStores(useNotesStore, useUiStore)
  localStorage.clear()
  stubBrowser()
})

async function mountEditor(note: NoteResponse) {
  const editor = createRef<NoteEditorHandle>()
  const view = render(<NoteEditor ref={editor} note={note} folders={[]} allTags={[]} />)
  await flushPromises()
  return { ...view, editor }
}

describe('NoteEditor mount', () => {
  it('mounts a plain note without throwing during setup', async () => {
    const { editor, container } = await mountEditor(makeNote())
    // The exposed dirty flag resolves and starts clean.
    expect(editor.current?.isDirty).toBe(false)
    expect(container.querySelector('textarea')?.value).toBe('# Hi\n\nSome content')
  })

  it('mounts a multi-page note (pages render as tabs)', async () => {
    const { container } = await mountEditor(makeNote({ pages: [makePage()] }))
    expect(container.textContent).toContain('Page B')
  })

  it('draws a colour band behind the title only in band mode', async () => {
    const dot = await mountEditor(makeNote({ color: '#e11d48' }))
    expect(dot.container.querySelector('.note-header')?.classList.contains('banded')).toBe(false)
    dot.unmount()

    localStorage.setItem('lifelogr-notes-colour-style', 'band')
    const { container } = await mountEditor(makeNote({ color: '#e11d48' }))
    const header = container.querySelector('.note-header')
    expect(header?.classList.contains('banded')).toBe(true)
    expect(header?.getAttribute('style')).toContain('#e11d48')
  })

  it('keeps every page of a locked note locked, and refuses new pages', async () => {
    const { container } = await mountEditor(
      makeNote({
        is_encrypted: true,
        body: 'ciphertext-main',
        pages: [makePage({ body: 'ciphertext-page' })],
      }),
    )
    fireEvent.click(screen.getByText('Page B'))
    await flushPromises()

    expect(screen.getByLabelText<HTMLInputElement>('Page title').value).toBe('Page B')
    expect(container.textContent).toContain('This note is encrypted')
    expect(container.querySelector('textarea')).toBeNull()
    expect(container.textContent).not.toContain('ciphertext-page')
    expect(screen.getByLabelText<HTMLButtonElement>('Add page').disabled).toBe(true)
  })

  it('saves pending edits before locking, then drops the note’s drafts', async () => {
    const order: string[] = []
    useNotesStore.setState({
      updateNote: vi.fn(async () => {
        order.push('save')
        return undefined as never
      }),
      selectNote: vi.fn(async () => {}),
    })
    vi.mocked(notesApi.encrypt).mockImplementation(async () => {
      order.push('encrypt')
      return { id: 1, is_encrypted: true } as never
    })
    await mountEditor(makeNote())
    localStorage.setItem(
      'lifelogr-note-drafts',
      JSON.stringify({
        '1:main': { noteId: 1, pageId: null, title: 'x', body: 'draft', savedAt: Date.now() },
      }),
    )

    fireEvent.change(screen.getByLabelText('Note title'), {
      target: { value: 'Edited before locking' },
    })
    fireEvent.click(screen.getByTitle('Encrypt note'))
    for (const input of document.querySelectorAll('input[type="password"]')) {
      fireEvent.change(input, { target: { value: 'passphrase' } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Encrypt' }))
    await flushPromises()

    expect(order).toEqual(['save', 'encrypt'])
    expect(JSON.parse(localStorage.getItem('lifelogr-note-drafts') ?? '{}')).toEqual({})
  })
})

describe('NoteEditor pages', () => {
  it('saves the outgoing buffers to their own source on a tab switch', async () => {
    const updateNote = vi.fn(async () => undefined as never)
    const updatePage = vi.fn(async () => undefined as never)
    useNotesStore.setState({ updateNote, updatePage })
    const { container, editor } = await mountEditor(makeNote({ pages: [makePage()] }))
    const body = () => container.querySelector('textarea')!

    fireEvent.change(body(), { target: { value: 'main edit' } })
    fireEvent.click(screen.getByText('Page B'))
    await flushPromises()
    expect(updateNote).toHaveBeenCalledWith(1, { body: 'main edit' })
    expect(body().value).toBe('page body')
    expect(editor.current?.isDirty).toBe(false)

    fireEvent.change(body(), { target: { value: 'page edit' } })
    await editor.current?.flush()
    expect(updatePage).toHaveBeenCalledWith(7, { body: 'page edit' })
    expect(updateNote).toHaveBeenCalledTimes(1)
  })

  it('clears the router’s dirty flag as soon as a flush resolves', async () => {
    useNotesStore.setState({ updateNote: vi.fn(async () => undefined as never) })
    const { container } = await mountEditor(makeNote())
    fireEvent.change(container.querySelector('textarea')!, { target: { value: 'edit' } })
    expect(useUiStore.getState().notesEditorIsDirty).toBe(true)
    await useUiStore.getState().flushNotesEditor()
    expect(useUiStore.getState().notesEditorIsDirty).toBe(false)
  })
})
