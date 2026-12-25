import { useState } from 'react'
import {
  ChevronDown,
  Database,
  FileDown,
  FileJson,
  FileSpreadsheet,
  FileUp,
  Loader,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { entriesApi } from '../../../api/entries'
import type { JobStartResponse } from '../../../api/jobs'
import { notesApi } from '../../../api/notes'
import { useJobProgress } from '../../../composables/useJobProgress'
import { useEntriesStore } from '../../../stores/entries'
import { errorMessage } from '../../../utils/errorMessage'
import { pickFile } from '../../../utils/fileDialog'
import OperationProgress from '../../common/OperationProgress'
import SButton from '../shared/SButton'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import './ImportPanel.css'

interface ImportFormat {
  accept: string
  label: string
  icon: LucideIcon
}

const ENTRY_FORMATS: ImportFormat[] = [
  { accept: '.diary,.json', label: 'Diarium (.diary / .json)', icon: Database },
  { accept: '.zip', label: 'Day One (.zip)', icon: FileUp },
  { accept: '.csv', label: 'CSV (.csv)', icon: FileSpreadsheet },
  { accept: '.json', label: 'JSON (.json)', icon: FileJson },
  { accept: '.zip,.md', label: 'Markdown (.zip / .md)', icon: FileDown },
  { accept: '.html,.htm', label: 'HTML', icon: FileDown },
]
const NOTE_FORMATS: ImportFormat[] = [
  { accept: '.json', label: 'LifeSuvadi JSON', icon: FileJson },
  { accept: '.zip', label: 'Markdown ZIP', icon: FileUp },
]

interface ImportMenuProps {
  formats: ImportFormat[]
  busy: boolean
  onPick: (accept: string) => void
}

/** The "Import…" button and its format dropdown. */
function ImportMenu({ formats, busy, onPick }: ImportMenuProps) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <SButton variant="primary" disabled={busy} onClick={() => setOpen((o) => !o)}>
        {busy ? <Loader size={11} className="animate-spin" /> : <Upload size={12} />} Import…{' '}
        <ChevronDown size={11} />
      </SButton>
      {open && (
        <div className="import-menu absolute z-20 right-0 mt-1 w-48 rounded-md border border-border bg-surface shadow-lg overflow-hidden">
          {formats.map(({ accept, label, icon: Icon }) => (
            <button
              key={label}
              className="import-item"
              onClick={() => {
                setOpen(false)
                onPick(accept)
              }}
            >
              <Icon size={12} /> {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export interface ImportPanelProps {
  onToast?: ToastHandler
}

export default function ImportPanel({ onToast }: ImportPanelProps) {
  // Uploads parse synchronously; the insert loop runs as a polled job so large
  // imports show per-row progress instead of a bare spinner. Entries and notes
  // share one progress bar — the label names whichever import is active.
  const [importing, setImporting] = useState(false)
  const importProgress = useJobProgress()
  const [importLabel, setImportLabel] = useState('Import')

  async function runImport(
    accept: string,
    label: string,
    start: (file: File) => Promise<JobStartResponse>,
  ) {
    const file = await pickFile({ accept })
    if (!file) return
    setImporting(true)
    try {
      const started = await start(file)
      setImportLabel(label)
      const final = await importProgress.run(started.job_id)
      if (!final) return
      useEntriesStore.getState().refreshAll()
      if (final.status === 'done') {
        onToast?.('success', final.detail ?? `${label} complete`)
      } else {
        onToast?.('error', `${label} failed: ${final.error ?? 'unknown'}`)
      }
    } catch (e: unknown) {
      onToast?.('error', `Import failed: ${errorMessage(e)}`)
    } finally {
      setImporting(false)
    }
  }

  return (
    <SettingsSection
      title="Import"
      icon={Upload}
      description="Bring entries and notes in from other apps or backups"
      settingKey="Export"
      cardClass="divide-y divide-border"
    >
      {/* Entries */}
      <div className="p-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Upload size={13} className="text-text-muted shrink-0" aria-hidden="true" />
          <span className="text-[13px] text-text-secondary flex-1">Import entries</span>
          <ImportMenu
            formats={ENTRY_FORMATS}
            busy={importing}
            onPick={(accept) =>
              void runImport(accept, 'Import', (f) => entriesApi.importFileJob(f))
            }
          />
        </div>
        <p className="text-[11px] text-text-muted pl-[25px] mt-1">
          Duplicate entries (same date + body) are skipped automatically.
        </p>
      </div>

      {/* Notes */}
      <div className="p-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Upload size={13} className="text-text-muted shrink-0" aria-hidden="true" />
          <span className="text-[13px] text-text-secondary flex-1">Import notes</span>
          <ImportMenu
            formats={NOTE_FORMATS}
            busy={importing}
            onPick={(accept) =>
              void runImport(accept, 'Notes import', (f) => notesApi.importFileJob(f))
            }
          />
        </div>
        <p className="text-[11px] text-text-muted pl-[25px] mt-1">
          Round-trips with the notes exports on the Export pill. Encrypted notes import as plain
          text.
        </p>
        <OperationProgress
          job={importProgress.job}
          label={importLabel}
          className="pl-[25px] mt-1.5"
        />
      </div>
    </SettingsSection>
  )
}
