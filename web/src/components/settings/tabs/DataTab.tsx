import {
  Cloud,
  FileDown,
  FileUp,
  HardDrive,
  ShieldCheck,
  Smartphone,
  Wrench,
} from 'lucide-react'
import { useLocalStorage } from '../../../composables/useLocalStorage'
import { useWatch } from '../../../composables/useWatch'
import { cx } from '../../../utils/cx'
import BackupRestorePanel from '../panels/BackupRestorePanel'
import DevicesPanel from '../panels/DevicesPanel'
import ExportPanel from '../panels/ExportPanel'
import ImportPanel from '../panels/ImportPanel'
import MaintenancePanel from '../panels/MaintenancePanel'
import SecurityPanel from '../panels/SecurityPanel'
import StoragePanel from '../panels/StoragePanel'
import type { ToastHandler } from '../shared/toast'

// Pre-overhaul pill ids mapped onto their new homes so a persisted
// 'lifelogr-data-backup-pill' doesn't render a blank panel after upgrading.
const legacyPillIds: Record<string, string> = {
  'import-export': 'import',
  backups: 'backup-restore',
  diagnostics: 'maintenance',
}

const pills = [
  { id: 'import', label: 'Import', icon: FileUp, Panel: ImportPanel },
  { id: 'export', label: 'Export', icon: FileDown, Panel: ExportPanel },
  { id: 'backup-restore', label: 'Backup & Restore', icon: Cloud, Panel: BackupRestorePanel },
  { id: 'devices', label: 'Devices', icon: Smartphone, Panel: DevicesPanel },
  { id: 'security', label: 'Security', icon: ShieldCheck, Panel: SecurityPanel },
  { id: 'maintenance', label: 'Maintenance', icon: Wrench, Panel: MaintenancePanel },
  { id: 'storage', label: 'Storage', icon: HardDrive, Panel: StoragePanel },
]
const findPill = (id: string) => pills.find((p) => p.id === id)

export interface DataTabProps {
  /** Deep links land on the requested pill, not on whatever was last selected.
   *  SettingsView consumes the ui-store request and passes it down. */
  requestedPill?: string | null
  onToast?: ToastHandler
}

export default function DataTab({ requestedPill, onToast }: DataTabProps) {
  const [storedPill, setStoredPill] = useLocalStorage('lifelogr-data-backup-pill', 'import')
  const active = findPill(legacyPillIds[storedPill] ?? storedPill) ?? pills[0]

  useWatch(
    requestedPill,
    (pill) => {
      if (pill && findPill(pill)) setStoredPill(pill)
    },
    { immediate: true },
  )

  return (
    <div className="flex flex-col gap-3">
      {/* Pill sub-nav */}
      <div
        role="tablist"
        aria-label="Data settings sections"
        className="flex flex-wrap items-center gap-1 p-0.5 bg-surface border border-border rounded-md w-fit max-w-full"
      >
        {pills.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={active.id === id}
            onClick={() => setStoredPill(id)}
            className={cx(
              'flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium cursor-pointer transition-colors whitespace-nowrap',
              active.id === id
                ? 'bg-accent/15 text-accent'
                : 'text-text-secondary hover:text-text-primary',
            )}
          >
            <Icon size={13} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      <active.Panel onToast={onToast} />
    </div>
  )
}
