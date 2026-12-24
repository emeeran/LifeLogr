import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * MaintenancePanel mount smoke test — dedupe/vacuum rows render,
 * and the startup system check (absorbed from the former Diagnostics pill)
 * shows its summary chips with Re-check / Rebuild index actions.
 */

vi.mock('../../../api/settings', () => ({
  vacuumDatabase: vi.fn(async () => ({ reclaimed_bytes: 0 })),
  getSettings: vi.fn(async () => ({ security: { media_encryption_enabled: true } })),
  encryptMedia: vi.fn(),
}))
vi.mock('../../../api/entries', () => ({ entriesApi: { deduplicate: vi.fn() } }))
const health = vi.hoisted(() => ({
  load: vi.fn(),
  refresh: vi.fn(async () => {}),
  rebuildIndex: vi.fn(async () => {}),
}))
vi.mock('../../../stores/systemHealth', () => {
  const state = {
    loaded: false,
    refreshing: false,
    report: {
      ran_at: '2026-10-26T00:00:00Z',
      checks: [{ id: 'db', status: 'ok', label: 'Database', detail: 'ok', hint: null }],
      summary: { ok: 1, warn: 0, error: 0 },
    },
    hasIssues: false,
    issueCount: 0,
    summary: { ok: 1, warn: 0, error: 0 },
    ...health,
  }
  return {
    useSystemHealthStore: Object.assign((sel: (s: typeof state) => unknown) => sel(state), {
      getState: () => state,
    }),
  }
})

import { encryptMedia, getSettings } from '../../../api/settings'
import { mountSettled } from '../testHelpers'
import MaintenancePanel from './MaintenancePanel'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MaintenancePanel mount', () => {
  it('renders the maintenance rows and the system-check section', async () => {
    const w = await mountSettled(<MaintenancePanel />)
    expect(w.text()).toContain('Remove duplicates')
    expect(w.text()).toContain('Compact database')
    expect(w.text()).toContain('Encrypt attachments of encrypted items')
    expect(w.text()).toContain('System Check')
    expect(w.text()).toContain('Rebuild index')
    expect(w.text()).toContain('Re-check')
    expect(w.text()).toContain('Database')
  })

  it('hides the media-encryption row when the flag is off', async () => {
    vi.mocked(getSettings).mockResolvedValueOnce({
      security: { media_encryption_enabled: false },
    } as never)
    const w = await mountSettled(<MaintenancePanel />)
    expect(w.text()).not.toContain('Encrypt attachments of encrypted items')
  })

  it('media encryption: preview reports, second click applies and toasts', async () => {
    const report = {
      dry_run: true,
      candidates: 2,
      plaintext_bytes: 2048,
      stale_thumbs: 1,
      updated: 0,
      thumbs_purged: 0,
      errors: [],
    }
    vi.mocked(encryptMedia).mockResolvedValueOnce(report)
    const onToast = vi.fn()
    const w = await mountSettled(<MaintenancePanel onToast={onToast} />)
    // Two rows render a "Preview" button (titles backfill, media encryption) —
    // take the last, which is the encryption row.
    await w.click(w.buttons((t) => t === 'Preview').at(-1)!)
    expect(encryptMedia).toHaveBeenCalledWith(true)
    expect(w.text()).toContain('2 files (2 KB, 1 old thumbnail)')

    vi.mocked(encryptMedia).mockResolvedValueOnce({
      ...report,
      dry_run: false,
      updated: 2,
      thumbs_purged: 1,
    })
    await w.click(w.buttons((t) => t === 'Apply')[0])
    expect(encryptMedia).toHaveBeenCalledWith(false)
    expect(onToast).toHaveBeenCalledWith(
      'success',
      expect.stringContaining('Encrypted 2 attachments'),
    )
  })

  it('loads the system-health report on mount', async () => {
    await mountSettled(<MaintenancePanel />)
    expect(health.load).toHaveBeenCalledTimes(1)
  })

  it('re-checks the system on demand and toasts the outcome', async () => {
    const onToast = vi.fn()
    const w = await mountSettled(<MaintenancePanel onToast={onToast} />)
    await w.click('Re-check')
    expect(health.refresh).toHaveBeenCalledTimes(1)
    expect(onToast).toHaveBeenCalledWith(
      'success',
      expect.stringContaining('All checks passed'),
    )
  })
})
