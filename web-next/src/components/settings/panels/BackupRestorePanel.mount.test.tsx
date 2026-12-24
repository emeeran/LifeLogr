import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * BackupRestorePanel mount smoke test — the three backup sections render, a
 * single "Run now" exists, and on-mount config/snapshot fetches fire.
 */

const backupApi = vi.hoisted(() => ({
  getScheduleStatus: vi.fn(async () => ({
    running: false,
    backup_scheduled: false,
    next_run: null,
  })),
  getSchedule: vi.fn(async () => ({ configured: false })),
}))
vi.mock('../../../api/backup', () => ({ backupApi }))
vi.mock('../../../api/data', () => ({ getBackupArchiveUrl: vi.fn(() => '/backup/export') }))
const store = vi.hoisted(() => ({
  configs: [],
  snapshots: [],
  fetchConfigs: vi.fn(),
  fetchSnapshots: vi.fn(),
  deleteConfig: vi.fn(),
}))
vi.mock('../../../stores/backup', () => ({
  useBackupStore: Object.assign((sel: (s: typeof store) => unknown) => sel(store), {
    getState: () => store,
  }),
}))
vi.mock('../../../stores/entries', () => ({
  useEntriesStore: { getState: () => ({ refreshAll: vi.fn() }) },
}))
vi.mock('../../../utils/fileDialog', () => ({ saveUrlAs: vi.fn(), pickFile: vi.fn() }))

import { mountSettled } from '../testHelpers'
import BackupRestorePanel from './BackupRestorePanel'

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('BackupRestorePanel mount', () => {
  it('renders local, scheduled, and cloud backup sections', async () => {
    const w = await mountSettled(<BackupRestorePanel />)
    expect(w.text()).toContain('Local Backup')
    expect(w.text()).toContain('Scheduled Backup')
    expect(w.text()).toContain('Cloud Backup')
    expect(w.text()).toContain('No cloud backups configured.')
  })

  it('has exactly one "Run now" button', async () => {
    // The button lives inside the enabled-schedule branch.
    localStorage.setItem('lifelogr-auto-backup-enabled', 'true')
    const w = await mountSettled(<BackupRestorePanel />)
    expect(w.buttons((t) => t.includes('Run now'))).toHaveLength(1)
  })

  it('loads the persisted schedule on mount', async () => {
    await mountSettled(<BackupRestorePanel />)
    expect(backupApi.getSchedule).toHaveBeenCalledTimes(1)
    expect(store.fetchConfigs).toHaveBeenCalledTimes(1)
    expect(store.fetchSnapshots).toHaveBeenCalledTimes(1)
  })
})
