import { beforeEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useEntryDraftMirror } from './useEntryDraftMirror'

const KEY = 'lifelogr-entry-drafts'

function setup(entryId = 7, encrypted = false) {
  const title = ref('Saved')
  const body = ref('saved body')
  const enc = ref(encrypted)
  const m = useEntryDraftMirror({ entryId: () => entryId, title, body, encrypted: () => enc.value })
  return { title, body, enc, m }
}

describe('useEntryDraftMirror', () => {
  beforeEach(() => localStorage.clear())

  it('offers a stored draft that differs from the loaded buffers', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'Saved', body: 'lost words', savedAt: 1 } }))
    const { m } = setup()
    m.rescan()
    expect(m.pendingDraft.value?.body).toBe('lost words')
  })

  it('ignores a stored draft identical to the loaded buffers', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'Saved', body: 'saved body', savedAt: 1 } }))
    const { m } = setup()
    m.rescan()
    expect(m.pendingDraft.value).toBeNull()
  })

  it('flushes unsaved edits and discard removes them', () => {
    const { body, m } = setup()
    m.rescan()
    body.value = 'edited'
    m.flush()
    expect(JSON.parse(localStorage.getItem(KEY)!)['7'].body).toBe('edited')
    m.discard()
    expect(JSON.parse(localStorage.getItem(KEY)!)['7']).toBeUndefined()
  })

  it('never mirrors an encrypted entry and drops its stale draft on rescan', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'x', body: 'plaintext', savedAt: 1 } }))
    const { body, m } = setup(7, true)
    m.rescan()
    expect(m.pendingDraft.value).toBeNull()
    body.value = 'secret'
    m.flush()
    expect(JSON.parse(localStorage.getItem(KEY)!)['7']).toBeUndefined()
  })

  it('dispose() flushes on an unclean exit but not after markCleanExit()', () => {
    const a = setup(1)
    a.m.rescan()
    a.body.value = 'crash'
    a.m.dispose()
    expect(JSON.parse(localStorage.getItem(KEY)!)['1'].body).toBe('crash')

    localStorage.clear()
    const b = setup(2)
    b.m.rescan()
    b.body.value = 'closed'
    b.m.markCleanExit()
    b.m.dispose()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})
