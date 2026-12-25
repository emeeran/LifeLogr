import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { NoteListItem } from '../../types'
import NoteQuickSwitcher from './NoteQuickSwitcher'

const note = (id: number, title: string, updated: string, snippet = ''): NoteListItem =>
  ({
    id,
    title,
    body_snippet: snippet,
    updated_at: updated,
    created_at: updated,
    folder_id: null,
    is_pinned: false,
    is_encrypted: false,
    tags: [],
  }) as unknown as NoteListItem

const notes = [
  note(1, 'Groceries', '2026-01-01'),
  note(2, 'Project plan', '2026-03-01'),
  note(3, 'Ideas', '2026-02-01', 'a plan for later'),
]

function mountSwitcher() {
  const onOpen = vi.fn()
  const onCreate = vi.fn()
  render(
    <NoteQuickSwitcher notes={notes} folderNames={new Map()} onOpen={onOpen} onCreate={onCreate} />,
  )
  const input = document.querySelector('input')!
  return {
    onOpen,
    onCreate,
    type: (value: string) => fireEvent.change(input, { target: { value } }),
    enter: () => fireEvent.keyDown(input, { key: 'Enter' }),
    titles: () => screen.getAllByRole('option').map((o) => o.textContent),
  }
}

describe('NoteQuickSwitcher', () => {
  it('lists recent notes first with an empty query', () => {
    const { titles } = mountSwitcher()
    expect(titles()[0]).toContain('Project plan')
    expect(titles()[1]).toContain('Ideas')
  })

  it('ranks title matches over snippet matches and opens on Enter', () => {
    const { titles, type, enter, onOpen } = mountSwitcher()
    type('plan')
    expect(titles()[0]).toContain('Project plan')
    expect(titles()[1]).toContain('Ideas')
    enter()
    expect(onOpen.mock.calls).toEqual([[2]])
  })

  it('offers to create a note when no title matches exactly', () => {
    const { type, enter, onCreate } = mountSwitcher()
    type('Brand new')
    enter()
    expect(onCreate.mock.calls).toEqual([['Brand new']])
  })
})
