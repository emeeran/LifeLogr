import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocalStorage } from '../composables/useLocalStorage'
import { useUiStore } from '../stores/ui'
import { resetStores } from '../test/stores'
import { readStorage, writeStorage } from './storage'

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore)
})

describe('storage format (must match what existing users have on disk)', () => {
  it.each([
    ['boolean', true, 'true'],
    ['number', 14, '14'],
    ['string', 'system-ui', 'system-ui'],
    ['object', ['a', 'b'], '["a","b"]'],
  ])('round-trips a %s as %j ↔ %s', (_kind, value, raw) => {
    writeStorage('k', value)
    expect(localStorage.getItem('k')).toBe(raw)
    expect(readStorage('k', value)).toEqual(value)
  })

  it('falls back to the default for unset and malformed values', () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    localStorage.setItem('k', '{oops')
    expect(readStorage('k', ['d'])).toEqual(['d'])
    expect(readStorage('missing', 7)).toBe(7)
  })

  it('removes the key for null', () => {
    writeStorage<number | null>('k', 5, 'json')
    writeStorage<number | null>('k', null, 'json')
    expect(localStorage.getItem('k')).toBeNull()
  })
})

describe('useLocalStorage', () => {
  it('shares one value between hooks and does not write the default', () => {
    const a = renderHook(() => useLocalStorage('k', 1))
    const b = renderHook(() => useLocalStorage('k', 1))
    expect(localStorage.getItem('k')).toBeNull()
    act(() => a.result.current[1]((n) => n + 1))
    expect(b.result.current[0]).toBe(2)
  })

  it('stays in sync with a persisted store field, both ways', () => {
    const { result } = renderHook(() => useLocalStorage('lifelogr-daily-word-goal', 0))
    act(() => useUiStore.setState({ dailyWordGoal: 500 }))
    expect(result.current[0]).toBe(500)
    act(() => result.current[1](250))
    expect(useUiStore.getState().dailyWordGoal).toBe(250)
  })
})
