import { createRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { useNotesStore } from '../../stores/notes'
import { resetStores } from '../../test/stores'
import type { NoteListItem } from '../../types'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import { flushPromises, makeNote, stubBrowser } from './testNotes'

/**
 * NoteEditor preview interactions: GFM task boxes tick in place, [[links]]
 * open (or offer to create) notes, split view shows both panes, and the
 * outline lists headings.
 */

vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../entry/AiDrawerPanel', () => ({ default: () => null }))

const note = makeNote({
  folder_id: 3,
  body: '# Plan\n\n- [ ] first\n- [x] second\n\nSee [[Other Note]] and [[Missing]].',
})

beforeEach(() => {
  resetStores(useNotesStore)
  localStorage.clear()
  localStorage.setItem('lifelogr-notes-view', 'preview')
  stubBrowser()
  vi.mocked(notesApi.create).mockReset()
})

async function mountEditor() {
  useNotesStore.setState({
    notes: [
      { id: 1, title: 'Hello' },
      { id: 7, title: 'Other Note' },
    ] as unknown as NoteListItem[],
  })
  const editor = createRef<NoteEditorHandle>()
  const onOpenNote = vi.fn()
  const { container } = render(
    <NoteEditor ref={editor} note={note} folders={[]} allTags={[]} onOpenNote={onOpenNote} />,
  )
  await flushPromises()
  return {
    editor,
    onOpenNote,
    textarea: container.querySelector('textarea')!,
    preview: container.querySelector<HTMLElement>('.preview')!,
    links: () => Array.from(container.querySelectorAll('.preview a.wikilink')),
  }
}

describe('NoteEditor preview', () => {
  it('ticks a task box by rewriting the matching line', async () => {
    const { editor, preview, textarea } = await mountEditor()
    const boxes = preview.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    expect(boxes).toHaveLength(2)
    expect(boxes[0].disabled).toBe(false)
    fireEvent.click(boxes[0])
    await flushPromises()
    expect(textarea.value).toContain('- [x] first')
    expect(editor.current?.isDirty).toBe(true)
  })

  it('opens a resolved [[link]] and marks unresolved ones', async () => {
    const { links, onOpenNote } = await mountEditor()
    expect(links().map((l) => l.textContent)).toEqual(['Other Note', 'Missing'])
    expect(links()[1].classList.contains('missing')).toBe(true)
    fireEvent.click(links()[0])
    expect(onOpenNote.mock.calls).toEqual([[7]])
  })

  it('offers to create the note behind an unresolved link', async () => {
    vi.mocked(notesApi.create).mockResolvedValue(makeNote({ id: 9, title: 'Missing', body: '' }))
    const { links, onOpenNote } = await mountEditor()
    fireEvent.click(links()[1])
    await flushPromises()
    expect(screen.getByText('Create linked note?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Create note' }))
    await flushPromises()
    expect(notesApi.create).toHaveBeenCalledWith({ title: 'Missing', body: '', folder_id: 3 })
    expect(onOpenNote.mock.calls).toEqual([[9]])
  })

  it('split view shows editor and preview side by side', async () => {
    const { preview, textarea } = await mountEditor()
    expect(textarea.style.display).toBe('none')
    fireEvent.click(screen.getByLabelText('Side-by-side preview'))
    await flushPromises()
    expect(textarea.style.display).toBe('')
    expect(preview.style.display).toBe('')
    expect(preview.classList.contains('half')).toBe(true)
  })

  it('lists headings in the outline', async () => {
    localStorage.setItem('lifelogr-notes-outline', 'true')
    await mountEditor()
    expect(document.querySelector('aside[aria-label="Outline"]')?.textContent).toContain('Plan')
  })
})
