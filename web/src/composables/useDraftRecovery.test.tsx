import { describe, expect, it, beforeEach } from 'vitest'
import { clearNoteDrafts } from './useDraftRecovery'

const KEY = 'lifelogr-note-drafts'

describe('clearNoteDrafts', () => {
  beforeEach(() => localStorage.removeItem(KEY))

  it("drops every draft of a locked note (Main and pages) and keeps others'", () => {
    const now = Date.now()
    const draft = (noteId: number, pageId: number | null) => ({
      noteId,
      pageId,
      title: 't',
      body: `plain ${noteId}/${pageId}`,
      savedAt: now,
    })
    localStorage.setItem(
      KEY,
      JSON.stringify({
        '1:main': draft(1, null),
        '1:7': draft(1, 7),
        '2:main': draft(2, null),
      }),
    )

    clearNoteDrafts(1)

    const left = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    expect(Object.keys(left)).toEqual(['2:main'])
  })
})
