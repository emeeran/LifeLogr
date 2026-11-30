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

const { lsBacking } = vi.hoisted(() => ({ lsBacking: new Map<string, unknown>() }))

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  const { ref } = await import('vue')
  return {
    ...actual,
    // Map-backed stand-in so tests can seed 'lifelogr-update-last-seen'
    // BEFORE the composable reads it (hasUnseenVersion is computed once).
    useLocalStorage: (key: string, defaultValue: unknown) => {
      if (!lsBacking.has(key)) lsBacking.set(key, defaultValue)
      return ref(lsBacking.get(key))
    },
  }
})

vi.mock('../version', () => ({ APP_VERSION: '1.4.0' }))

import { useUpdateChecker } from './useUpdateChecker'

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  lsBacking.clear()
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
    const { check, status } = useUpdateChecker()

    const pending = check()
    await Promise.resolve()
    expect(status.value.kind).toBe('checking')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const init = fetchMock.mock.calls[0]?.[1] as
      | { signal?: AbortSignal | null }
      | undefined
    expect(init?.signal).toBeInstanceOf(AbortSignal)

    // Fire the timeout path manually instead of sleeping 10 real seconds.
    init?.signal?.dispatchEvent(new Event('abort'))
    await pending

    expect(status.value.kind).toBe('offline')
    expect(status.value.kind === 'offline' ? status.value.message : '').toBe(
      'signal timed out',
    )
  })

  it('still collapses a plain network failure to offline', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const { check, status } = useUpdateChecker()

    await check()

    expect(status.value.kind).toBe('offline')
  })
})

describe('useUpdateChecker hasUnseenVersion', () => {
  function freshChecker(seed: Record<string, unknown> = {}) {
    for (const [k, v] of Object.entries(seed)) lsBacking.set(k, v)
    return useUpdateChecker()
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
