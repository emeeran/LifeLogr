import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import { useEntryDraft } from './useEntryDraft'

/** The crash-recovery prompt: offered when a stored draft differs from the
 *  entry as loaded, and only then. */

const KEY = 'lifelogr-entry-drafts'

function loadEntry(loaded: { title: string; body: string }, encrypted = false) {
  const titleRef = { current: loaded.title }
  const bodyRef = { current: loaded.body }
  const isEncryptedRef = { current: encrypted }
  const { result } = renderHook(() =>
    useEntryDraft({ ...loaded, titleRef, bodyRef, isEncryptedRef }),
  )
  act(() => result.current.rescanDraft())
  return result
}

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore)
  useUiStore.setState({ editingEntryId: 7 })
})

describe('useEntryDraft', () => {
  it('offers a stored draft that differs from the loaded entry', () => {
    const draft = { title: 'Monday', body: 'typed before the crash', savedAt: 1 }
    localStorage.setItem(KEY, JSON.stringify({ 7: draft }))
    const result = loadEntry({ title: 'Monday', body: 'saved text' })
    expect(result.current.pendingDraft).toEqual(draft)
  })

  it('offers nothing when the stored draft matches the loaded entry', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ 7: { title: 'Monday', body: 'saved text', savedAt: 1 } }),
    )
    const result = loadEntry({ title: 'Monday', body: 'saved text' })
    expect(result.current.pendingDraft).toBeNull()
  })

  it("offers nothing for another entry's draft", () => {
    localStorage.setItem(KEY, JSON.stringify({ 8: { title: 'x', body: 'y', savedAt: 1 } }))
    const result = loadEntry({ title: 'Monday', body: 'saved text' })
    expect(result.current.pendingDraft).toBeNull()
  })

  it('drops the draft of an encrypted entry instead of offering it', () => {
    localStorage.setItem(KEY, JSON.stringify({ 7: { title: 'x', body: 'y', savedAt: 1 } }))
    const result = loadEntry({ title: 'Monday', body: 'saved text' }, true)
    expect(result.current.pendingDraft).toBeNull()
    expect(localStorage.getItem(KEY)).toBe('{}')
  })
})
