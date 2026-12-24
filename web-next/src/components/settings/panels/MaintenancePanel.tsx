import { useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  Loader,
  Lock,
  RefreshCw,
  Search,
  Type,
  Wrench,
} from 'lucide-react'
import { entriesApi } from '../../../api/entries'
import {
  encryptMedia,
  getSettings,
  vacuumDatabase,
  type EncryptMediaReport,
} from '../../../api/settings'
import { formatBytes } from '../../../composables/useFormat'
import { useMounted } from '../../../composables/useMounted'
import { useSystemHealthStore } from '../../../stores/systemHealth'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import SButton from '../shared/SButton'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'

/** Presentation of each integrity-check status. */
const CHECK_STYLE = {
  ok: { Icon: CheckCircle2, colour: 'text-green-500 dark:text-green-400' },
  warn: { Icon: AlertTriangle, colour: 'text-amber-500 dark:text-amber-400' },
  error: { Icon: AlertCircle, colour: 'text-red-500 dark:text-red-400' },
}

function encryptDescription(preview: EncryptMediaReport | null): string {
  if (preview == null)
    return 'Encrypts photos, audio and documents attached to encrypted entries and notes so they are unreadable on disk and in backups. Runs a preview first; safe to rerun.'
  const thumbs =
    preview.stale_thumbs > 0
      ? `, ${preview.stale_thumbs} old thumbnail${preview.stale_thumbs === 1 ? '' : 's'}`
      : ''
  return `${preview.candidates} file${preview.candidates === 1 ? '' : 's'} (${formatBytes(preview.plaintext_bytes)}${thumbs}) — click again to apply.`
}

export interface MaintenancePanelProps {
  onToast?: ToastHandler
}

export default function MaintenancePanel({ onToast }: MaintenancePanelProps) {
  const [deduplicating, setDeduplicating] = useState(false)
  const [vacuuming, setVacuuming] = useState(false)

  async function handleDeduplicate() {
    setDeduplicating(true)
    try {
      const r = await entriesApi.deduplicate()
      if (r.duplicates_removed === 0) onToast?.('info', 'No duplicates found')
      else
        onToast?.(
          'success',
          `Removed ${r.duplicates_removed} duplicate${r.duplicates_removed > 1 ? 's' : ''} across ${r.groups_found} group${r.groups_found > 1 ? 's' : ''}`,
        )
    } catch (e: unknown) {
      onToast?.('error', `Deduplicate failed: ${errorMessage(e)}`)
    } finally {
      setDeduplicating(false)
    }
  }

  // ── Fill missing titles (auto-title backfill) ──
  // Two-step on purpose: the first click only reports how many entries would gain
  // a title, the second writes. Titles never overwrite a non-empty one.
  const [titlesBusy, setTitlesBusy] = useState(false)
  const [titlesPending, setTitlesPending] = useState<number | null>(null)

  async function handleBackfillTitles() {
    setTitlesBusy(true)
    try {
      if (titlesPending == null) {
        const { candidates } = await entriesApi.backfillTitles(true)
        if (candidates === 0) onToast?.('info', 'Every titled entry already has one')
        else setTitlesPending(candidates)
        return
      }
      const result = await entriesApi.backfillTitles(false)
      onToast?.('success', `Filled ${result.updated} title${result.updated === 1 ? '' : 's'}`)
      setTitlesPending(null)
    } catch (e: unknown) {
      onToast?.('error', `Title backfill failed: ${errorMessage(e)}`)
    } finally {
      setTitlesBusy(false)
    }
  }

  async function handleVacuum() {
    setVacuuming(true)
    try {
      const r = await vacuumDatabase()
      onToast?.('success', `Database compacted — ${formatBytes(r.reclaimed_bytes)} reclaimed`)
    } catch (e: unknown) {
      onToast?.('error', `Vacuum failed: ${errorMessage(e)}`)
    } finally {
      setVacuuming(false)
    }
  }

  // ── Encrypt attachments of encrypted items ──
  // Two-step like the title backfill: preview first, second click writes. Only
  // shown when media encryption is enabled (the ENCRYPT_MEDIA rollout flag) —
  // the backend refuses the job otherwise. Resumable: already-encrypted files
  // are skipped, so a rerun is always safe.
  const [mediaEncryptionOn, setMediaEncryptionOn] = useState(false)
  const [encryptBusy, setEncryptBusy] = useState(false)
  const [encryptPreview, setEncryptPreview] = useState<EncryptMediaReport | null>(null)

  async function handleEncryptMedia() {
    setEncryptBusy(true)
    try {
      if (encryptPreview == null) {
        const preview = await encryptMedia(true)
        if (preview.candidates === 0 && preview.stale_thumbs === 0) {
          onToast?.('info', 'Everything is already encrypted')
        } else {
          setEncryptPreview(preview)
        }
        return
      }
      const result = await encryptMedia(false)
      if (result.errors.length > 0) {
        onToast?.(
          'error',
          `Encrypted ${result.updated} file(s), ${result.errors.length} failed — they were left untouched`,
        )
      } else {
        const thumbs =
          result.thumbs_purged > 0
            ? `, cleaned ${result.thumbs_purged} old thumbnail${result.thumbs_purged === 1 ? '' : 's'}`
            : ''
        onToast?.(
          'success',
          `Encrypted ${result.updated} attachment${result.updated === 1 ? '' : 's'}${thumbs}`,
        )
      }
      setEncryptPreview(null)
    } catch (e: unknown) {
      onToast?.('error', `Encryption failed: ${errorMessage(e)}`)
    } finally {
      setEncryptBusy(false)
    }
  }

  // ── Startup system check ──
  const report = useSystemHealthStore((s) => s.report)
  const refreshing = useSystemHealthStore((s) => s.refreshing)
  const summary = useSystemHealthStore((s) => s.summary)
  const checks = report?.checks ?? []
  const ranAt = report?.ran_at ? new Date(report.ran_at).toLocaleString() : '—'

  useMounted(async () => {
    const health = useSystemHealthStore.getState()
    if (!health.loaded) void health.load()
    try {
      setMediaEncryptionOn((await getSettings()).security.media_encryption_enabled)
    } catch {
      setMediaEncryptionOn(false)
    }
  })

  async function recheck() {
    await useSystemHealthStore.getState().refresh()
    const { hasIssues, issueCount } = useSystemHealthStore.getState()
    onToast?.(
      hasIssues ? 'error' : 'success',
      hasIssues ? `Still ${issueCount} issue(s).` : 'All checks passed.',
    )
  }

  async function rebuildIndex() {
    await useSystemHealthStore.getState().rebuildIndex()
    onToast?.('success', 'Search index rebuilt.')
  }

  return (
    <>
      <SettingsSection
        title="Maintenance"
        icon={Wrench}
        description="Database maintenance and cleanup"
        settingKey="Compact database"
        cardClass="divide-y divide-border"
      >
        <div className="p-3">
          <SettingRow
            icon={Copy}
            label="Remove duplicates"
            description="Collapses entries with identical date and body text."
          >
            <SButton variant="ghost" disabled={deduplicating} onClick={handleDeduplicate}>
              {deduplicating && <Loader size={12} className="animate-spin" />}
              {deduplicating ? 'Scanning…' : 'Deduplicate'}
            </SButton>
          </SettingRow>
        </div>
        <div className="p-3">
          <SettingRow
            icon={Type}
            label="Fill missing titles"
            description={
              titlesPending == null
                ? 'Use the first meaningful line of the body as the title where none is set. Never overwrites an existing title.'
                : `${titlesPending} entr${titlesPending === 1 ? 'y' : 'ies'} would gain a title — click again to apply.`
            }
          >
            <SButton variant="ghost" disabled={titlesBusy} onClick={handleBackfillTitles}>
              {titlesBusy && <Loader size={12} className="animate-spin" />}
              {titlesBusy
                ? 'Working…'
                : titlesPending != null
                  ? `Apply to ${titlesPending}`
                  : 'Preview'}
            </SButton>
          </SettingRow>
        </div>
        <div className="p-3">
          <SettingRow
            icon={Database}
            label="Compact database"
            description="Reclaims unused space (VACUUM). May take a moment."
          >
            <SButton variant="ghost" disabled={vacuuming} onClick={handleVacuum}>
              {vacuuming && <Loader size={12} className="animate-spin" />}
              {vacuuming ? 'Compacting…' : 'Vacuum'}
            </SButton>
          </SettingRow>
        </div>
        {mediaEncryptionOn && (
          <div className="p-3">
            <SettingRow
              icon={Lock}
              label="Encrypt attachments of encrypted items"
              description={encryptDescription(encryptPreview)}
            >
              <SButton variant="ghost" disabled={encryptBusy} onClick={handleEncryptMedia}>
                {encryptBusy && <Loader size={12} className="animate-spin" />}
                {encryptBusy ? 'Working…' : encryptPreview != null ? 'Apply' : 'Preview'}
              </SButton>
            </SettingRow>
          </div>
        )}
      </SettingsSection>

      {/* Startup system check */}
      <SettingsSection
        title="System Check"
        icon={RefreshCw}
        description="Startup app-integrity report"
        settingKey="System check"
      >
        <div className="p-3 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-text-muted">Last run {ranAt}</p>
            <div className="flex items-center gap-2">
              <SButton
                variant="ghost"
                icon={Search}
                disabled={refreshing}
                onClick={rebuildIndex}
              >
                Rebuild index
              </SButton>
              <SButton variant="ghost" disabled={refreshing} onClick={recheck}>
                {refreshing && <Loader size={12} className="animate-spin" />}
                Re-check
              </SButton>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-green-500/15 text-green-700 dark:bg-green-500/20 dark:text-green-300 border border-green-500/30">
              OK {summary.ok}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-500/30">
              Warn {summary.warn}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-red-500/15 text-red-700 dark:bg-red-500/20 dark:text-red-300 border border-red-500/30">
              Error {summary.error}
            </span>
          </div>

          <ul className="space-y-1.5">
            {checks.map((c) => {
              const { Icon, colour } = CHECK_STYLE[c.status] ?? CHECK_STYLE.error
              return (
                <li
                  key={c.id}
                  className="flex gap-2 p-2 rounded-md border border-border bg-surface/40"
                >
                  <Icon size={15} className={cx('shrink-0 mt-0.5', colour)} />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-text-primary">{c.label}</div>
                    <div className="text-xs text-text-secondary break-words">{c.detail}</div>
                    {c.hint && (
                      <div className="text-xs font-medium text-amber-600 dark:text-amber-400">
                        → {c.hint}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </SettingsSection>
    </>
  )
}
