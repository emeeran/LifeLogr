import { useState, type ReactNode } from 'react'
import {
  Database,
  Download,
  FileDown,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileUp,
  NotebookPen,
  type LucideIcon,
} from 'lucide-react'
import { API_BASE_PATH } from '../../../api/client'
import {
  exportDiarium,
  exportHtml,
  getExportDiariumDbUrl,
  getExportPdfUrl,
} from '../../../api/data'
import { entriesApi } from '../../../api/entries'
import { jobsApi } from '../../../api/jobs'
import { notesApi } from '../../../api/notes'
import { useJobProgress } from '../../../composables/useJobProgress'
import { errorMessage } from '../../../utils/errorMessage'
import { saveFile, saveUrlAs } from '../../../utils/fileDialog'
import OperationProgress from '../../common/OperationProgress'
import SButton from '../shared/SButton'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import './ExportPanel.css'

interface FormatRowProps {
  title: string
  /** What the format contains. */
  carries: string
  icon: LucideIcon
  disabled?: boolean
  onExport: () => void
  /** The description. */
  children: ReactNode
  controlSlot?: ReactNode
}

function FormatRow({
  title,
  carries,
  icon: Icon,
  disabled,
  onExport,
  children,
  controlSlot,
}: FormatRowProps) {
  return (
    <div className="format-row">
      <div className="min-w-0 flex-1">
        <div className="text-[12px] text-text-primary">
          {title} <span className="carries">{carries}</span>
        </div>
        <p className="text-[11px] text-text-muted">{children}</p>
      </div>
      {controlSlot}
      <SButton variant="ghost" disabled={disabled} onClick={onExport}>
        <Icon size={12} /> Export
      </SButton>
    </div>
  )
}

export interface ExportPanelProps {
  onToast?: ToastHandler
}

export default function ExportPanel({ onToast }: ExportPanelProps) {
  // ── Date range (entries formats) ──
  const [exportRange, setExportRange] = useState<'all' | 'range'>('all')
  const [exportFrom, setExportFrom] = useState('')
  const [exportTo, setExportTo] = useState('')

  const ranged = exportRange === 'range'
  const rangeError =
    ranged && exportFrom && exportTo && exportFrom > exportTo
      ? 'Start date must be before end date'
      : ''
  const exportDisabled = !!rangeError || (ranged && (!exportFrom || !exportTo))
  const start = ranged ? exportFrom || undefined : undefined
  const end = ranged ? exportTo || undefined : undefined

  // ── Shared progress ──
  // Media-carrying exports build as polled jobs (per-file progress), then the
  // finished archive downloads once from the job's result endpoint.
  const exportProgress = useJobProgress()
  const [exportLabel, setExportLabel] = useState('Export')

  const done = (label: string) => onToast?.('success', `${label} saved`)

  /** Every row click funnels through here so failures surface as a toast
   *  instead of an unhandled rejection. */
  async function guard(label: string, fn: () => Promise<void>) {
    try {
      await fn()
    } catch (e: unknown) {
      onToast?.('error', `${label} failed: ${errorMessage(e)}`)
    }
  }

  const viaJob = (url: string, label: string, defaultName: string) =>
    guard(label, async () => {
      setExportLabel(label)
      const started = await jobsApi.startExport(url)
      const final = await exportProgress.run(started.job_id)
      if (!final) return
      if (final.status !== 'done') {
        onToast?.('error', `${label} failed: ${final.error ?? 'unknown'}`)
        return
      }
      const saved = await saveUrlAs(`${API_BASE_PATH}/jobs/${started.job_id}/result`, {
        defaultName,
      })
      if (saved) done(label)
    })

  const viaUrl = (url: string, label: string, defaultName: string) =>
    guard(label, async () => {
      if (await saveUrlAs(url, { defaultName })) done(label)
    })

  const viaText = (
    fetchText: () => Promise<string>,
    type: string,
    label: string,
    defaultName: string,
  ) =>
    guard(label, async () => {
      setExportLabel(label)
      const text = await fetchText()
      await saveFile({ data: new Blob([text], { type }), defaultName })
      done(label)
    })

  // Day One ZIP — Diarium's "Migrate from other app → Day One" is the only
  // import route that carries attachments (matched by md5-named archive members).
  const [dayoneScope, setDayoneScope] = useState<'new' | 'all'>('new')

  return (
    <SettingsSection
      title="Export"
      icon={Download}
      description="Download your journal in the format you need"
      settingKey="Export"
      cardClass="divide-y divide-border"
    >
      {/* Range + explainer */}
      <div className="p-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Download size={13} className="text-text-muted shrink-0" aria-hidden="true" />
          <span className="text-[13px] text-text-secondary">Date range</span>
          <label className="flex items-center gap-1 text-[11px] cursor-pointer text-text-muted">
            <input
              type="radio"
              checked={!ranged}
              onChange={() => setExportRange('all')}
              value="all"
              className="accent-accent"
            />
            All
          </label>
          <label className="flex items-center gap-1 text-[11px] cursor-pointer text-text-muted">
            <input
              type="radio"
              checked={ranged}
              onChange={() => setExportRange('range')}
              value="range"
              className="accent-accent"
            />
            Range
          </label>
          {ranged && (
            <>
              <input
                value={exportFrom}
                onChange={(e) => setExportFrom(e.target.value)}
                type="date"
                className="settings-input w-28"
              />
              <input
                value={exportTo}
                onChange={(e) => setExportTo(e.target.value)}
                type="date"
                className="settings-input w-28"
              />
            </>
          )}
        </div>
        {rangeError && <p className="text-[11px] text-danger pl-[25px] mt-1">{rangeError}</p>}
        <p className="text-[11px] text-text-muted pl-[25px] mt-1">
          <span className="text-text-secondary">Portable export</span> (Archive ZIP, .diary)
          carries entries <em>and</em> their media and imports into lifelogr or Diarium — use it
          to move data. The <span className="text-text-secondary">full-instance backup</span> (a
          .tar.gz under Backup &amp; Restore) copies the entire database for restoring this
          installation.
        </p>
      </div>

      {/* Entries formats */}
      <div className="export-formats p-3 space-y-1.5">
        <div className="flex items-center gap-2.5 mb-1.5">
          <FileUp size={13} className="text-text-muted shrink-0" aria-hidden="true" />
          <span className="text-[13px] text-text-secondary">Entries</span>
        </div>

        {/* Native archive: full-fidelity, re-importable as-is — the portable
            export (vs the full-instance .tar.gz under Backup & Restore). */}
        <FormatRow
          title="Archive ZIP"
          carries="entries · media · tags · events · notes"
          icon={Download}
          disabled={exportDisabled}
          onExport={() =>
            viaJob(
              entriesApi.exportArchiveUrl(start, end),
              'Archive export',
              'lifelogr-archive.zip',
            )
          }
        >
          The complete portable export — re-imports into any lifelogr instance with media links,
          note attachments and events intact.
        </FormatRow>

        <FormatRow
          title="Diarium .diary"
          carries="entries · media · tags · trackers · events"
          icon={Database}
          disabled={exportDisabled}
          onExport={() =>
            viaJob(getExportDiariumDbUrl(start, end), '.diary export', 'lifelogr-export.diary')
          }
        >
          Native Diarium database — open it directly in the Diarium app.
        </FormatRow>

        <FormatRow
          title="Day One ZIP (Diarium push)"
          carries="entries · media · tags"
          icon={FileDown}
          disabled={exportDisabled}
          onExport={() =>
            viaJob(
              entriesApi.exportDayOneUrl(start, end, dayoneScope),
              'Day One export',
              'lifelogr-dayone.zip',
            )
          }
          controlSlot={
            <select
              value={dayoneScope}
              onChange={(e) => setDayoneScope(e.target.value as 'new' | 'all')}
              className="settings-input w-24 text-[11px]"
              disabled={exportDisabled}
            >
              <option value="new">Only new</option>
              <option value="all">All</option>
            </select>
          }
        >
          Import via Diarium's <em>Migrate from other app → Day One</em> — the one route that
          carries photos and attachments. "Only new" skips days Diarium already has.
        </FormatRow>

        <FormatRow
          title="Markdown ZIP"
          carries="entries · media · tags"
          icon={FileDown}
          disabled={exportDisabled}
          onExport={() =>
            viaJob(entriesApi.exportMarkdownUrl(start, end), 'ZIP export', 'lifelogr-export.zip')
          }
        >
          One .md file per entry with YAML frontmatter — reads in editors and Obsidian-style
          vaults.
        </FormatRow>

        <FormatRow
          title="HTML archive"
          carries="entries · media"
          icon={FileDown}
          disabled={exportDisabled}
          onExport={() =>
            viaJob(
              entriesApi.exportHtmlZipUrl(start, end),
              'HTML archive export',
              'lifelogr-export-html.zip',
            )
          }
        >
          Styled offline page — unzip and browse without lifelogr.
        </FormatRow>

        <FormatRow
          title="JSON"
          carries="entries · tags"
          icon={FileJson}
          disabled={exportDisabled}
          onExport={() =>
            viaUrl(entriesApi.exportJsonUrl(start, end), 'JSON export', 'lifelogr-export.json')
          }
        >
          Structured document that round-trips through the JSON importer.
        </FormatRow>

        <FormatRow
          title="HTML"
          carries="entries"
          icon={FileText}
          disabled={exportDisabled}
          onExport={() =>
            viaText(
              () => exportHtml(start, end),
              'text/html',
              'HTML export',
              'lifelogr-export.html',
            )
          }
        >
          Single self-contained page.
        </FormatRow>

        <FormatRow
          title="PDF"
          carries="entries"
          icon={FileText}
          disabled={exportDisabled}
          onExport={() => viaUrl(getExportPdfUrl(start, end), 'PDF export', 'lifelogr-export.pdf')}
        >
          Print-ready document for sharing or archiving on paper.
        </FormatRow>

        <FormatRow
          title="Diarium JSON"
          carries="entries · tags"
          icon={FileJson}
          disabled={exportDisabled}
          onExport={() =>
            viaText(
              () => exportDiarium(start, end),
              'application/json',
              'Diarium JSON export',
              'lifelogr-export.json',
            )
          }
        >
          Text of every entry for Diarium's JSON import path.
        </FormatRow>

        <FormatRow
          title="Diarium CSV (Daylio)"
          carries="entries · mood"
          icon={FileSpreadsheet}
          disabled={exportDisabled}
          onExport={() =>
            viaUrl(entriesApi.exportDaylioCsvUrl(start, end), 'CSV export', 'lifelogr-export.csv')
          }
        >
          Daylio-format CSV — the migration format Diarium documents an importer for.
        </FormatRow>

        <OperationProgress job={exportProgress.job} label={exportLabel} className="mt-1.5" />
      </div>

      {/* Notes formats */}
      <div className="export-formats p-3 space-y-1.5">
        <div className="flex items-center gap-2.5 mb-1.5">
          <NotebookPen size={13} className="text-text-muted shrink-0" aria-hidden="true" />
          <span className="text-[13px] text-text-secondary">Notes</span>
        </div>

        <FormatRow
          title="Markdown ZIP"
          carries="notes · folders"
          icon={FileDown}
          onExport={() =>
            viaUrl(notesApi.exportMarkdownUrl(), 'Notes ZIP export', 'lifelogr-notes.zip')
          }
        >
          One .md file per note, foldered — round-trips with the importer.
        </FormatRow>

        <FormatRow
          title="JSON"
          carries="notes · folders"
          icon={FileJson}
          onExport={() =>
            viaUrl(notesApi.exportJsonUrl(), 'Notes JSON export', 'lifelogr-notes.json')
          }
        >
          Structured notes document that round-trips through the importer.
        </FormatRow>

        <FormatRow
          title="HTML"
          carries="notes"
          icon={FileText}
          onExport={() =>
            viaText(
              () => notesApi.exportHtml(),
              'text/html',
              'Notes HTML export',
              'lifelogr-notes.html',
            )
          }
        >
          Single page of every note. Encrypted notes export a placeholder body — ciphertext is
          never written.
        </FormatRow>
      </div>
    </SettingsSection>
  )
}
