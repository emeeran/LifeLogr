import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * DataTab mount test — the pill sub-nav swaps panels, and a pill id persisted
 * before the overhaul ('import-export', 'backups', 'diagnostics') migrates to
 * its new home instead of rendering a blank tab.
 */

vi.mock('../panels/StoragePanel', () => ({ default: () => <div data-panel="storage" /> }))
vi.mock('../panels/ImportPanel', () => ({ default: () => <div data-panel="import" /> }))
vi.mock('../panels/ExportPanel', () => ({ default: () => <div data-panel="export" /> }))
vi.mock('../panels/BackupRestorePanel', () => ({
  default: () => <div data-panel="backup-restore" />,
}))
vi.mock('../panels/MaintenancePanel', () => ({
  default: () => <div data-panel="maintenance" />,
}))

import { mountSettled } from '../testHelpers'
import DataTab from './DataTab'

type Mounted = Awaited<ReturnType<typeof mountSettled>>
const activePanel = (w: Mounted) => w.get('[data-panel]').dataset.panel
const tab = (w: Mounted, name: string) =>
  w.all('[role="tab"]').find((t) => t.textContent === name)!

beforeEach(() => {
  localStorage.removeItem('lifelogr-data-backup-pill')
})

describe('DataTab pills', () => {
  it('defaults to the Import pill and swaps panels on click', async () => {
    const w = await mountSettled(<DataTab />)
    expect(activePanel(w)).toBe('import')

    await w.click(tab(w, 'Backup & Restore'))
    expect(activePanel(w)).toBe('backup-restore')

    await w.click(tab(w, 'Maintenance'))
    expect(activePanel(w)).toBe('maintenance')
  })

  it('migrates legacy persisted pill ids', async () => {
    for (const [legacy, expected] of [
      ['import-export', 'import'],
      ['backups', 'backup-restore'],
      ['diagnostics', 'maintenance'],
    ] as const) {
      // Strings persist raw (no JSON quotes) — write what the app would.
      localStorage.setItem('lifelogr-data-backup-pill', legacy)
      const w = await mountSettled(<DataTab />)
      expect(activePanel(w)).toBe(expected)
      w.unmount()
      localStorage.removeItem('lifelogr-data-backup-pill')
    }
  })
})
