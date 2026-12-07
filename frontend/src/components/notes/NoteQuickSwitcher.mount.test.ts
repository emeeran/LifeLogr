import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import NoteQuickSwitcher from './NoteQuickSwitcher.vue'
import type { NoteListItem } from '../../types'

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
  return mount(NoteQuickSwitcher, {
    props: { notes, folderNames: new Map() },
    global: { stubs: { Teleport: true } },
  })
}

describe('NoteQuickSwitcher', () => {
  it('lists recent notes first with an empty query', () => {
    const w = mountSwitcher()
    const titles = w.findAll('[role="option"]').map((o) => o.text())
    expect(titles[0]).toContain('Project plan')
    expect(titles[1]).toContain('Ideas')
    w.unmount()
  })

  it('ranks title matches over snippet matches and opens on Enter', async () => {
    const w = mountSwitcher()
    await w.find('input').setValue('plan')
    const titles = w.findAll('[role="option"]').map((o) => o.text())
    expect(titles[0]).toContain('Project plan')
    expect(titles[1]).toContain('Ideas')
    await w.find('input').trigger('keydown', { key: 'Enter' })
    expect(w.emitted('open')).toEqual([[2]])
    w.unmount()
  })

  it('offers to create a note when no title matches exactly', async () => {
    const w = mountSwitcher()
    await w.find('input').setValue('Brand new')
    await w.find('input').trigger('keydown', { key: 'Enter' })
    expect(w.emitted('create')).toEqual([['Brand new']])
    w.unmount()
  })
})
