import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { notesApi } from '../../api/notes'
import { useNotesStore } from '../../stores/notes'
import { resetStores } from '../../test/stores'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import { flushPromises, makeNote, stubBrowser } from './testNotes'

/**
 * NoteEditor autosave: edits persist on their own after the Settings → Editor
 * interval (same key as the journal), with the status bar showing
 * Edited → Saved. With autosave switched off, the old explicit flow remains:
 * an "Unsaved — Ctrl+S" reminder and a Save button.
 */

vi.mock('../../api/notes', async () => {
  const { makeNotesApiMock } = await import('./testNotes')
  // The save path: doSave → store.updateNote → notesApi.update.
  return { notesApi: makeNotesApiMock() }
})
vi.mock('../entry/AiDrawerPanel', () => ({ default: () => null }))

beforeEach(() => {
  resetStores(useNotesStore)
  localStorage.clear()
  stubBrowser()
  vi.mocked(notesApi.update).mockClear()
})
afterEach(() => vi.useRealTimers())

async function mountEditor() {
  const editor = createRef<NoteEditorHandle>()
  const view = render(<NoteEditor ref={editor} note={makeNote()} folders={[]} allTags={[]} />)
  await flushPromises()
  const { container } = view
  return {
    ...view,
    editor,
    type: (value: string) =>
      fireEvent.change(container.querySelector('textarea')!, { target: { value } }),
    saveState: () => container.querySelector('.save-state')!.textContent,
  }
}
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('NoteEditor autosave', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('shows no save state for a pristine note', async () => {
    const { editor, saveState } = await mountEditor()
    expect(editor.current?.isDirty).toBe(false)
    expect(saveState()).toBe('')
  })

  it('saves on its own after the interval and reports Saved', async () => {
    const { editor, type, saveState } = await mountEditor()
    type('# Hi\n\nEdited content')
    expect(saveState()).toContain('Edited')
    expect(notesApi.update).not.toHaveBeenCalled()

    await advance(2100)

    expect(notesApi.update).toHaveBeenCalledWith(1, { body: '# Hi\n\nEdited content' })
    expect(editor.current?.isDirty).toBe(false)
    expect(saveState()).toContain('Saved')
  })

  it('debounces: keeps waiting while the user is still typing', async () => {
    const { type } = await mountEditor()
    type('a')
    await advance(1500)
    type('ab')
    await advance(1500)
    expect(notesApi.update).not.toHaveBeenCalled()
    await advance(700)
    expect(notesApi.update).toHaveBeenCalledTimes(1)
  })

  it('keeps text typed during a save dirty, and saves it next', async () => {
    let finish = () => {}
    vi.mocked(notesApi.update).mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(makeNote()))),
    )
    const { editor, type } = await mountEditor()
    type('first')
    await advance(2100)
    type('first and more')
    await act(async () => finish())
    expect(editor.current?.isDirty).toBe(true)
    await advance(2100)
    expect(vi.mocked(notesApi.update).mock.calls).toEqual([
      [1, { body: 'first' }],
      [1, { body: 'first and more' }],
    ])
    expect(editor.current?.isDirty).toBe(false)
  })

  it('flushes pending edits when the editor unmounts (note switch)', async () => {
    const { type, unmount } = await mountEditor()
    type('switching away')
    unmount()
    await flushPromises()
    expect(notesApi.update).toHaveBeenCalledWith(1, { body: 'switching away' })
  })
})

describe('NoteEditor with autosave off', () => {
  beforeEach(() => localStorage.setItem('lifelogr-notes-autosave', 'false'))

  it('shows the Ctrl+S reminder and saves only on request', async () => {
    const { container, editor, type } = await mountEditor()
    type('# Hi\n\nEdited content')
    expect(container.textContent).toContain('Unsaved — Ctrl+S')

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await flushPromises()

    expect(notesApi.update).toHaveBeenCalledWith(1, { body: '# Hi\n\nEdited content' })
    expect(editor.current?.isDirty).toBe(false)
    expect(container.textContent).not.toContain('Unsaved — Ctrl+S')
  })
})
