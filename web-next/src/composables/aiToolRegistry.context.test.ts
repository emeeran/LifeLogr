import { beforeEach, describe, expect, it } from 'vitest'
import { live, resetStores } from '../test/stores'
import { useEntriesStore } from '../stores/entries'
import { useUiStore } from '../stores/ui'
import { currentEntryContext } from './aiToolRegistry'

/**
 * Stale-context guard (T33): EntryEditor's new-entry branch never clears
 * `currentEntry`, so the registry must only build entry context when the
 * loaded entry is the one actually open in the editor — otherwise AI tools on
 * a fresh entry would prompt with the PREVIOUS entry's date/title/tags.
 */

beforeEach(() => {
  localStorage.clear()
  resetStores(useEntriesStore, useUiStore)
})

function loadEntry(id: number) {
  const entries = live(useEntriesStore)
  entries.currentEntry = {
    id,
    entry_date: '2026-11-07',
    title: 'Beach day',
    body: '',
    summary: null,
    mood: 'great',
    is_deleted: false,
    is_encrypted: false,
    tags: [
      { id: 1, name: 'holiday' },
      { id: 2, name: 'sun' },
    ],
    events: [],
    media_count: 0,
    has_recording: false,
    created_at: '2026-11-07T09:00:00',
    updated_at: '2026-11-07T09:00:00',
    template_id: null,
  }
}

describe('currentEntryContext', () => {
  it('omits entry fields when the editor sits on a different entry (stale currentEntry)', () => {
    loadEntry(42)
    const ui = live(useUiStore)
    // "New entry" click: editingEntryId = -1, currentEntry still 42.
    ui.startEditing(-1)

    expect(currentEntryContext()).toBeNull()
  })

  it('omits entry fields when no entry is open at all', () => {
    loadEntry(42)
    const ui = live(useUiStore)
    ui.startEditing(null)

    expect(currentEntryContext()).toBeNull()
  })

  it('includes the entry that is actually being edited', () => {
    loadEntry(42)
    const ui = live(useUiStore)
    ui.startEditing(42)

    expect(currentEntryContext()).toEqual({
      date: '2026-11-07',
      title: 'Beach day',
      mood: 'great',
      tags: ['holiday', 'sun'],
    })
  })

  it('returns null when no entry was ever loaded', () => {
    expect(currentEntryContext()).toBeNull()
  })
})
