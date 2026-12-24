/**
 * useUpdateChecker — checks GitHub Releases for a newer LifeSuvadi version.
 *
 * Offline-first philosophy: the app is fully usable without a network, so a
 * failed update check is the *normal* case and must never block or alarm the
 * user. The hook exposes state that the UI reads; all network
 * errors collapse to a single `offline` status.
 *
 * Source of truth for the latest version is the GitHub Releases API for the
 * configured repo. Version comparison is semver-style (major.minor.patch),
 * tolerating a leading `v`.
 *
 * Auto-check: an opt-in weekly background check is available. The last check
 * timestamp and the last-known installed version are persisted to localStorage
 * so the first-run "What's New" dialog can show what changed since the user's
 * previous version.
 */
import { useCallback, useState } from 'react'
import { APP_VERSION } from '../version'
import { errorMessage } from '../utils/errorMessage'
import { readStorage, writeStorage } from '../utils/storage'
import { useLocalStorage } from './useLocalStorage'

/** Canonical GitHub repo (no trailing slash). */
export const REPO_URL = 'https://github.com/emeeran/LifeSuvadi'
const RELEASES_API = `https://api.github.com/repos/emeeran/LifeSuvadi/releases/latest`

export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; latest: string }
  | {
      kind: 'available'
      latest: string
      url: string
      publishedAt: string | null
      notes: string | null
    }
  | { kind: 'offline'; message: string }

/** Parse a version or tag into a tuple of numbers, tolerating a leading "v". */
function parseVersion(v: string): [number, number, number] {
  const m = v
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!m) return [0, 0, 0]
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** Returns true if `latest` is strictly newer than `current` (semver). */
function isNewer(current: string, latest: string): boolean {
  const [a1, a2, a3] = parseVersion(current)
  const [b1, b2, b3] = parseVersion(latest)
  if (b1 !== a1) return b1 > a1
  if (b2 !== a2) return b2 > a2
  return b3 > a3
}

interface GitHubRelease {
  tag_name: string
  html_url: string
  published_at: string
  body: string | null
}

const AUTO_CHECK_KEY = 'lifelogr-update-autocheck'
const LAST_CHECKED_KEY = 'lifelogr-update-last-checked'
const LAST_SEEN_KEY = 'lifelogr-update-last-seen'

/** Minimum gap between automatic background checks (7 days, in ms). */
const AUTO_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

/** Mark the current version as seen (suppresses the first-run dialog). */
function markCurrentVersionSeen(): void {
  writeStorage(LAST_SEEN_KEY, APP_VERSION)
}

/** True when an installed version NEWER than the last acknowledged one is
 *  running — the What's New dialog shows once per upgrade. A downgrade must
 *  not re-trigger it, so a plain inequality is not enough. */
function isUnseenVersion(): boolean {
  const last = readStorage(LAST_SEEN_KEY, '')
  return !last || isNewer(last, APP_VERSION)
}

export function useUpdateChecker() {
  const [status, setStatus] = useState<UpdateStatus>({ kind: 'idle' })
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)

  // ── Persisted preferences (shared across all callers via localStorage) ──
  /** Opt-in weekly background update check; off by default. */
  const [autoCheckEnabled, setAutoCheckEnabled] = useLocalStorage<boolean>(AUTO_CHECK_KEY, false)
  /** Epoch-ms of the last background check (throttle to once per week). */
  const [lastCheckedAt] = useLocalStorage<number>(LAST_CHECKED_KEY, 0)
  /** The installed version the user last saw the "What's New" dialog for. */
  const [lastSeenVersion] = useLocalStorage<string>(LAST_SEEN_KEY, '')
  // Computed once per mount, so it stays true while the dialog marks it seen.
  const [hasUnseenVersion] = useState(isUnseenVersion)

  const check = useCallback(async (): Promise<void> => {
    setStatus({ kind: 'checking' })
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
        // Don't cache — we want the freshest release tag.
        cache: 'no-store',
        // A hung connection must not pin status 'checking' forever: bail after
        // 10s. The TimeoutError lands in the catch below and collapses to the
        // offline status like any other network failure (offline-first).
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        throw new Error(`GitHub API returned ${res.status}`)
      }
      const data = (await res.json()) as GitHubRelease
      const latest = data.tag_name
      setCheckedAt(new Date())
      if (isNewer(APP_VERSION, latest)) {
        setStatus({
          kind: 'available',
          latest,
          url: data.html_url,
          publishedAt: data.published_at ?? null,
          notes: data.body ?? null,
        })
      } else {
        setStatus({ kind: 'up-to-date', latest })
      }
    } catch (e) {
      setStatus({ kind: 'offline', message: errorMessage(e) || 'Network unavailable' })
    }
  }, [])

  const reset = useCallback(() => setStatus({ kind: 'idle' }), [])

  /**
   * Run a background check if the user opted in and a week has passed.
   * Safe to call on every app startup. Returns true if a check was performed.
   * Never throws — offline-first.
   */
  const maybeAutoCheck = useCallback(async (): Promise<boolean> => {
    if (!readStorage(AUTO_CHECK_KEY, false)) return false
    const elapsed = Date.now() - (readStorage(LAST_CHECKED_KEY, 0) || 0)
    if (elapsed < AUTO_CHECK_INTERVAL_MS) return false
    writeStorage(LAST_CHECKED_KEY, Date.now())
    await check()
    return true
  }, [check])

  return {
    status,
    checkedAt,
    check,
    reset,
    autoCheckEnabled,
    setAutoCheckEnabled,
    lastCheckedAt,
    lastSeenVersion,
    hasUnseenVersion,
    markCurrentVersionSeen,
    maybeAutoCheck,
  }
}
