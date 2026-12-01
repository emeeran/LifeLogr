import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useEntryDraftMirror } from './useEntryDraftMirror'

const KEY = 'lifelogr-entry-drafts'
const scopes: ReturnType<typeof effectScope>[] = []

function setup(entryId = 7, encrypted = false) {
  const title = ref('Saved')
  const body = ref('saved body')
  const enc = ref(encrypted)
  const scope = effectScope()
  scopes.push(scope)
  const m = scope.run(() =>
    useEntryDraftMirror({ entryId: () => entryId, title, body, encrypted: () => enc.value }),
  )!
  return { title, body, enc, m }
}

function stored(id: string) {
  const raw = localStorage.getItem(KEY)
  return raw ? JSON.parse(raw)[id] : undefined
}

/** Let the queued watcher run, then let every debounce timer fire. */
async function settle() {
  await nextTick()
  vi.runAllTimers()
}

describe('useEntryDraftMirror', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(() => {
    scopes.splice(0).forEach((s) => s.stop())
    vi.useRealTimers()
  })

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

  it('ignores a malformed stored draft', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'x', body: 42, savedAt: 1 } }))
    const { m } = setup()
    m.rescan()
    expect(m.pendingDraft.value).toBeNull()
  })

  it('flushes unsaved edits, and a discarded draft stays gone after the debounce', async () => {
    const { body, m } = setup()
    m.rescan()
    body.value = 'edited'
    m.flush()
    expect(stored('7').body).toBe('edited')
    m.discard()
    m.markCleanExit()
    await settle()
    expect(stored('7')).toBeUndefined()
  })

  it('keeps mirroring during continuous typing (max wait)', async () => {
    const { body, m } = setup()
    m.rescan()
    for (let i = 0; i < 8; i++) {
      body.value = `typing ${i}`
      await nextTick()
      vi.advanceTimersByTime(500) // never a full 1 s pause
    }
    expect(stored('7')?.body).toMatch(/^typing /)
  })

  it('a save drops the stale mirror so it is not offered on the next load', async () => {
    const { body, m } = setup()
    m.rescan()
    body.value = 'first'
    await settle()
    expect(stored('7').body).toBe('first')
    body.value = 'first and more'
    m.setBaseline('Saved', 'first and more')
    m.syncAfterSave()
    expect(stored('7')).toBeUndefined()
    m.rescan()
    expect(m.pendingDraft.value).toBeNull()
  })

  it('never mirrors an encrypted entry and drops its stale draft on rescan', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'x', body: 'plaintext', savedAt: 1 } }))
    const { body, m } = setup(7, true)
    m.rescan()
    expect(m.pendingDraft.value).toBeNull()
    body.value = 'secret'
    m.flush()
    expect(stored('7')).toBeUndefined()
  })

  it('dispose() flushes on an unclean exit but not after markCleanExit()', async () => {
    const a = setup(1)
    a.m.rescan()
    a.body.value = 'crash'
    a.m.dispose()
    expect(stored('1').body).toBe('crash')

    localStorage.clear()
    const b = setup(2)
    b.m.rescan()
    b.body.value = 'closed'
    b.m.markCleanExit()
    b.m.dispose()
    await settle()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})
