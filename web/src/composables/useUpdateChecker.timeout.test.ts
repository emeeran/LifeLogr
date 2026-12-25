/**
 * Update checker hardening (T37).
 *
 *  • The GitHub Releases fetch carries `AbortSignal.timeout(10_000)` — a hung
 *    connection must not pin status 'checking' forever; the timeout lands in
 *    the catch and collapses to the offline status like any network failure.
 *  • `hasUnseenVersion` fires the What's New dialog only for an UNSEEN NEWER
 *    version — a downgrade (rolling a build back) must not re-trigger it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../version', () => ({ APP_VERSION: '1.4.0' }))

import { act, renderHook } from '@testing-library/react'
import { useUpdateChecker } from './useUpdateChecker'

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  localStorage.clear()
})

/** A fetch that hangs until its signal aborts — the exact scenario the
 *  timeout exists for. */
function hangingFetch() {
  fetchMock.mockImplementation(
    (_input: unknown, init?: { signal?: AbortSignal | null }) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          // Same shape a real AbortSignal.timeout produces.
          reject(new DOMException('signal timed out', 'TimeoutError'))
        })
      }),
  )
}

describe('useUpdateChecker check() timeout', () => {
  it('passes an abort signal, and the abort collapses to the offline status', async () => {
    hangingFetch()
    const { result } = renderHook(() => useUpdateChecker())

    let pending!: Promise<void>
    act(() => {
      pending = result.current.check()
    })
    expect(result.current.status.kind).toBe('checking')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const init = fetchMock.mock.calls[0]?.[1] as
      | { signal?: AbortSignal | null }
      | undefined
    expect(init?.signal).toBeInstanceOf(AbortSignal)

    // Fire the timeout path manually instead of sleeping 10 real seconds.
    init?.signal?.dispatchEvent(new Event('abort'))
    await act(() => pending)

    expect(result.current.status.kind).toBe('offline')
    expect(result.current.status.kind === 'offline' ? result.current.status.message : '').toBe(
      'signal timed out',
    )
  })

  it('still collapses a plain network failure to offline', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const { result } = renderHook(() => useUpdateChecker())

    await act(() => result.current.check())

    expect(result.current.status.kind).toBe('offline')
  })
})

describe('useUpdateChecker hasUnseenVersion', () => {
  function freshChecker(seed: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v)
    return renderHook(() => useUpdateChecker()).result.current
  }

  it('flags an unseen newer version (upgrade)', () => {
    const { hasUnseenVersion } = freshChecker({
      'lifelogr-update-last-seen': '1.3.0',
    })
    expect(hasUnseenVersion).toBe(true)
  })

  it('does NOT flag a downgrade — the dialog must not fire when rolling back', () => {
    // With the old `|| APP_VERSION !== last` clause this returned true.
    const { hasUnseenVersion } = freshChecker({
      'lifelogr-update-last-seen': '1.5.0',
    })
    expect(hasUnseenVersion).toBe(false)
  })

  it('does not flag the already-acknowledged version', () => {
    const { hasUnseenVersion } = freshChecker({
      'lifelogr-update-last-seen': '1.4.0',
    })
    expect(hasUnseenVersion).toBe(false)
  })

  it('flags the first run (no last-seen value)', () => {
    const { hasUnseenVersion } = freshChecker()
    expect(hasUnseenVersion).toBe(true)
  })
})
