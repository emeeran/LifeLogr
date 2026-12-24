import { useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  Download,
  HardDrive,
  Loader,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { backupApi, type BackupVerification } from '../../../api/backup'
import { getBackupArchiveUrl } from '../../../api/data'
import type { JobState } from '../../../api/jobs'
import { useConfirm } from '../../../composables/useConfirm'
import { formatBytes } from '../../../composables/useFormat'
import { useJobProgress } from '../../../composables/useJobProgress'
import { useLocalStorage } from '../../../composables/useLocalStorage'
import { useMounted } from '../../../composables/useMounted'
import { useWatch } from '../../../composables/useWatch'
import { useBackupStore } from '../../../stores/backup'
import { useEntriesStore } from '../../../stores/entries'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import { openExternal } from '../../../utils/externalLink'
import { pickFile, saveUrlAs } from '../../../utils/fileDialog'
import { clampRetention, providerLabel } from '../../../utils/settings'
import ConfirmDialog from '../../common/ConfirmDialog'
import OperationProgress from '../../common/OperationProgress'
import SButton from '../shared/SButton'
import SettingGroup from '../shared/SettingGroup'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'

type OpSection = 'local' | 'schedule' | 'cloud'

const ARCHIVE_ACCEPT = '.tar.gz,.tgz'

const providerFields: Record<string, { label: string; placeholder: string }[]> = {
  webdav: [
    { label: 'URL', placeholder: 'https://dav.example.com/remote.php/dav/files/' },
    { label: 'Username', placeholder: 'user' },
    { label: 'Password', placeholder: 'password or app token' },
  ],
  google_drive: [
    { label: 'Client ID', placeholder: 'xxxx.apps.googleusercontent.com' },
    { label: 'Client Secret', placeholder: 'GOCSPX-xxxx' },
    { label: 'Refresh Token', placeholder: '1//xxxx' },
  ],
  box: [
    { label: 'Client ID', placeholder: 'your Box client ID' },
    { label: 'Client Secret', placeholder: 'your Box client secret' },
    { label: 'Refresh Token', placeholder: 'set via "Sign in with Box"' },
  ],
  onedrive: [
    { label: 'Client ID', placeholder: 'xxxx-xxxx-xxxx' },
    { label: 'Client Secret', placeholder: 'xxxx~xxxx' },
    { label: 'Refresh Token', placeholder: '0.ARoxxxx' },
  ],
  dropbox: [{ label: 'Access Token', placeholder: 'sl.xxxxx' }],
  synology: [
    { label: 'URL', placeholder: 'https://nas.local:5006/path' },
    { label: 'Username', placeholder: 'admin' },
    { label: 'Password', placeholder: 'app password' },
  ],
}
/** Credential key of a provider field: "Client ID" → "client_id". */
const credentialKey = (label: string) => label.toLowerCase().replace(/\s+/g, '_')

function timeToCron(time: string, freq: string): string {
  const [h, m] = time.split(':').map(Number)
  const hh = isNaN(h) ? 3 : h
  const mm = isNaN(m) ? 0 : m
  if (freq === 'weekly') return `${mm} ${hh} * * 0`
  if (freq === 'monthly') return `${mm} ${hh} 1 * *`
  return `${mm} ${hh} * * *`
}

function cronTime(cron: string): string {
  const parts = cron.split(' ')
  if (parts.length < 2) return '02:00'
  return `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`
}

function cronFrequency(cron: string): string {
  const p = cron.split(' ')
  if (p.length >= 5) {
    if (p[4] !== '*') return 'weekly'
    if (p[2] !== '*') return 'monthly'
  }
  return 'daily'
}

function schedulePreview(time: string, freq: string): string {
  const [h, m] = time.split(':').map(Number)
  const ampm = h >= 12 ? 'PM' : 'AM'
  const displayH = h === 0 ? 12 : h > 12 ? h - 12 : h
  const timeStr = `${displayH}:${String(m).padStart(2, '0')} ${ampm}`
  if (freq === 'weekly') return `Runs weekly on Sunday at ${timeStr}`
  if (freq === 'monthly') return `Runs monthly on the 1st at ${timeStr}`
  return `Runs daily at ${timeStr}`
}

const frequencyOptions = (
  <>
    <option value="daily">Daily</option>
    <option value="weekly">Weekly</option>
    <option value="monthly">Monthly</option>
  </>
)

export interface BackupRestorePanelProps {
  onToast?: ToastHandler
}

export default function BackupRestorePanel({ onToast }: BackupRestorePanelProps) {
  const configs = useBackupStore((s) => s.configs)
  const snapshots = useBackupStore((s) => s.snapshots)
  const { fetchConfigs, fetchSnapshots, deleteConfig } = useBackupStore.getState()
  const { confirm } = useConfirm()
  // Every store re-fetches: a restore swapped the database underneath.
  const refreshAll = () => useEntriesStore.getState().refreshAll()

  // Cloud-OAuth flows refetch the config list a few seconds after the browser
  // opens; the timers are cancelled when the panel unmounts.
  const authTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  function scheduleConfigRefetch(delayMs = 6000) {
    authTimers.current.push(setTimeout(() => void fetchConfigs(), delayMs))
  }

  // ── Shared job-progress plumbing ──
  // Every long data operation (cloud backup/restore, local import, run-now)
  // starts a backend job and polls it; `opSection` decides which card shows the
  // bar. One operation at a time — the buttons disable via the spinner state.
  const op = useJobProgress()
  const [opSection, setOpSection] = useState<OpSection>('cloud')
  const [opLabel, setOpLabel] = useState('')

  async function trackJob(
    section: OpSection,
    label: string,
    jobId: string,
    onFinished: (job: JobState) => void,
  ): Promise<void> {
    setOpSection(section)
    setOpLabel(label)
    const job = await op.run(jobId)
    // A newer operation took over the poller: its own call reports the outcome.
    if (job?.id === jobId) onFinished(job)
  }

  const progress = (section: OpSection, className?: string) =>
    opSection === section && (
      <OperationProgress job={op.job} label={opLabel} className={className} />
    )

  // ── Local archive ──
  const [importing, setImporting] = useState(false)
  const [verifying, setVerifying] = useState(false)

  function reportVerification(report: BackupVerification): void {
    if (report.legacy) {
      onToast?.(
        'info',
        'Legacy archive: it has no integrity manifest, so it cannot be checked (restore still works).',
      )
      return
    }
    if (report.valid) {
      const when = report.created_at
        ? new Date(report.created_at).toLocaleString()
        : 'unknown date'
      onToast?.(
        'success',
        `Backup verified — ${report.files} file${report.files === 1 ? '' : 's'}, ${formatBytes(report.bytes)}, ${when}`,
      )
      return
    }
    const first = report.errors[0] ?? 'integrity check failed'
    onToast?.(
      'error',
      `Backup is damaged — ${first}${report.errors.length > 1 ? ` (+${report.errors.length - 1} more)` : ''}. Do not restore this file.`,
    )
  }

  /**
   * Integrity check without a restore. The archive is uploaded and hashed
   * against its embedded manifest — nothing is extracted or replaced.
   */
  async function handleBackupVerify() {
    setVerifying(true)
    try {
      const file = await pickFile({ accept: ARCHIVE_ACCEPT })
      if (!file) return
      reportVerification(await backupApi.verifyLocal(file))
    } catch (e: unknown) {
      onToast?.('error', `Verification failed: ${errorMessage(e)}`)
    } finally {
      setVerifying(false)
    }
  }

  async function handleBackupDownload() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    const saved = await saveUrlAs(getBackupArchiveUrl(), {
      defaultName: `lifelogr-backup-${stamp}.tar.gz`,
    })
    if (saved) onToast?.('success', 'Backup saved')
  }

  async function handleBackupRestore() {
    const file = await pickFile({ accept: ARCHIVE_ACCEPT })
    if (!file) return
    // Restore REPLACES the journal — unlike entry import, there is no merge.
    // Without this guard an older archive silently deletes everything added
    // since it was taken (entries and media).
    if (
      !(await confirm({
        title: 'Restore backup',
        message:
          `Restore “${file.name}”? The current journal will be REPLACED by this ` +
          `archive — entries and media added after it was taken will be lost.`,
        confirmLabel: 'Restore',
      }))
    )
      return
    setImporting(true)
    try {
      // Upload happens synchronously (the request itself carries the bytes);
      // extract/swap run as a job so the restore phase shows progress.
      const started = await backupApi.importLocal(file, { asJob: true })
      if ('job_id' in started) {
        await trackJob('local', 'Restore', started.job_id, (j) => {
          if (j.status === 'done') {
            refreshAll()
            onToast?.('success', `Restored — ${j.detail ?? 'done'}`)
          } else {
            onToast?.('error', `Import failed: ${j.error ?? 'unknown'}`)
          }
        })
      } else {
        refreshAll()
        onToast?.('success', `Restored — ${started.restored.join(', ')}`)
      }
    } catch (e: unknown) {
      onToast?.('error', `Import failed: ${errorMessage(e)}`)
    } finally {
      setImporting(false)
    }
  }

  // ── Cloud Backup ──
  const [showCreate, setShowCreate] = useState(false)
  const [newProvider, setNewProvider] = useState('webdav')
  const [newCredentials, setNewCredentials] = useState<Record<string, string>>({})
  const [newFreqType, setNewFreqType] = useState('daily')
  const [newTime, setNewTime] = useState('03:00')
  const [newLabel, setNewLabel] = useState('')
  const [showManualGoogleFields, setShowManualGoogleFields] = useState(false)
  const [testResult, setTestResult] = useState<{
    configId: number
    success: boolean
    message: string
  } | null>(null)
  const [backingUp, setBackingUp] = useState<number | null>(null)
  const [restoring, setRestoring] = useState<number | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<number | null>(null)
  const [restoreConfirm, setRestoreConfirm] = useState<{
    configId: number
    provider: string
  } | null>(null)
  const [deleteSnapConfirm, setDeleteSnapConfirm] = useState<number | null>(null)

  async function startOAuth(name: string, getUrl: () => Promise<{ auth_url: string }>) {
    try {
      const res = await getUrl()
      openExternal(res.auth_url)
      onToast?.('info', `Opening ${name} Authentication in browser...`)
      setShowCreate(false)
      scheduleConfigRefetch()
    } catch (e: unknown) {
      onToast?.('error', `${name} auth initiation failed: ${errorMessage(e)}`)
    }
  }

  function openCreateForm() {
    setNewProvider('webdav')
    setShowManualGoogleFields(false)
    setNewCredentials({})
    setNewFreqType('daily')
    setNewTime('03:00')
    setNewLabel('')
    setShowCreate(true)
  }

  async function createConfig() {
    const credentials = Object.fromEntries(
      Object.entries(newCredentials).filter(([, v]) => v.trim()),
    )
    const synology = newProvider === 'synology'
    try {
      await backupApi.createConfig({
        // Synology NAS is a WebDAV preset — store as webdav so the existing provider handles it.
        provider: synology ? 'webdav' : newProvider,
        label: newLabel.trim() || (synology ? 'Synology NAS' : undefined),
        credentials,
        schedule_cron: timeToCron(newTime, newFreqType),
      })
    } catch (e: unknown) {
      onToast?.('error', `Could not add ${providerLabel(newProvider)}: ${errorMessage(e)}`)
      return
    }
    setShowCreate(false)
    await fetchConfigs()
    onToast?.('success', `${providerLabel(newProvider)} added`)
  }

  async function testConn(configId: number) {
    setTestResult(null)
    try {
      setTestResult({ configId, ...(await backupApi.testConnection(configId)) })
    } catch (e: unknown) {
      setTestResult({ configId, success: false, message: errorMessage(e) })
    }
  }

  async function runCloudBackup(section: OpSection, configId: number, doneMessage: string) {
    const { job_id } = await backupApi.runBackupJob(configId)
    await trackJob(section, 'Backup', job_id, (j) => {
      if (j.status === 'done') {
        onToast?.('success', j.detail ?? doneMessage)
        void fetchSnapshots()
      } else {
        onToast?.('error', `Backup failed: ${j.error ?? 'unknown'}`)
      }
    })
  }

  async function runBackup(configId: number) {
    setBackingUp(configId)
    setTestResult(null)
    try {
      await runCloudBackup('cloud', configId, 'Backup completed')
    } catch (e: unknown) {
      onToast?.('error', `Backup failed: ${errorMessage(e)}`)
    } finally {
      setBackingUp(null)
    }
  }

  async function confirmRestore() {
    if (!restoreConfirm) return
    const { configId, provider } = restoreConfirm
    setRestoreConfirm(null)
    setRestoring(configId)
    try {
      const { job_id } = await backupApi.restoreJob(configId)
      await trackJob('cloud', 'Restore', job_id, (j) => {
        if (j.status === 'done') {
          refreshAll()
          onToast?.(
            'success',
            `Restored from ${providerLabel(provider)} — ${j.detail ?? 'done'}`,
          )
        } else {
          onToast?.('error', `Restore failed: ${j.error ?? 'unknown'}`)
        }
      })
    } catch (e: unknown) {
      onToast?.('error', `Restore failed: ${errorMessage(e)}`)
    } finally {
      setRestoring(null)
    }
  }

  async function confirmDelete() {
    if (!deleteConfirm) return
    try {
      await deleteConfig(deleteConfirm)
      onToast?.('info', 'Config deleted')
    } catch (e: unknown) {
      onToast?.('error', `Delete failed: ${errorMessage(e)}`)
    } finally {
      setDeleteConfirm(null)
    }
  }

  async function confirmDeleteSnap() {
    if (deleteSnapConfirm === null) return
    setDeleteSnapConfirm(null)
    try {
      const r = await backupApi.deleteSnapshot(deleteSnapConfirm)
      onToast?.(
        'success',
        r.remote_file_deleted ? 'Backup deleted from cloud' : 'Backup record removed',
      )
      await fetchSnapshots()
    } catch (e: unknown) {
      onToast?.('error', `Delete failed: ${errorMessage(e)}`)
    }
  }

  // ── Auto Backup ──
  const [autoEnabled, setAutoEnabled] = useLocalStorage('lifelogr-auto-backup-enabled', false)
  const [autoPath, setAutoPath] = useLocalStorage(
    'lifelogr-auto-backup-path',
    '~/Backups/lifelogr',
  )
  const [autoCron, setAutoCron] = useLocalStorage('lifelogr-auto-backup-freq', '0 2 * * *')
  const [autoRetention, setAutoRetention] = useLocalStorage(
    'lifelogr-auto-backup-retention',
    10,
  )
  const [autoConfigId, setAutoConfigId] = useLocalStorage<number | null>(
    'lifelogr-auto-backup-config-id',
    null,
  )
  // The field's text, so it can be empty while typing; empty counts as 1.
  const [retentionText, setRetentionText] = useState(String(autoRetention))
  useWatch(autoRetention, (n) => {
    if (parseFloat(retentionText) !== n) setRetentionText(String(n))
  })
  function onRetentionInput(text: string) {
    setRetentionText(text)
    const n = parseFloat(text)
    if (!Number.isNaN(n)) setAutoRetention(n)
  }

  const autoTime = cronTime(autoCron)
  const autoFreq = cronFrequency(autoCron)
  const [autoScheduled, setAutoScheduled] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false)

  async function toggleAutoBackup(on: boolean) {
    setAutoEnabled(on)
    if (on) return
    try {
      await backupApi.unscheduleBackup()
      setAutoScheduled(false)
    } catch {
      /* ignore */
    }
  }

  async function saveAutoBackup() {
    setAutoSaving(true)
    try {
      await backupApi.scheduleBackup(
        autoCron,
        autoConfigId
          ? { configId: autoConfigId }
          : { backupPath: autoPath, retention: clampRetention(parseFloat(retentionText)) },
      )
      await loadAutoBackupStatus()
      setAutoEnabled(true)
      onToast?.('success', 'Backup schedule saved')
    } catch (e: unknown) {
      onToast?.('error', `Failed to save schedule: ${errorMessage(e)}`)
    } finally {
      setAutoSaving(false)
    }
  }

  async function runBackupNow() {
    try {
      // Cloud destination selected → run that config directly via the per-config
      // /backup/run path. A one-off run needs no persisted schedule, so "Run now"
      // works immediately after linking a provider instead of 404'ing.
      if (autoConfigId) {
        await runCloudBackup('schedule', autoConfigId, 'Cloud backup completed')
        return
      }
      // Local mode: back up to the configured folder now (no saved schedule
      // needed — /run-now accepts the path directly).
      const started = await backupApi.runNowLocalJob(
        autoPath,
        clampRetention(parseFloat(retentionText)),
      )
      await trackJob('schedule', 'Backup', started.job_id, (j) => {
        if (j.status === 'done') {
          onToast?.('success', 'Backup saved')
          void fetchSnapshots()
        } else {
          onToast?.('error', `Backup failed: ${j.error ?? 'unknown'}`)
        }
      })
    } catch (e: unknown) {
      onToast?.('error', `Backup failed: ${errorMessage(e)}`)
    }
  }

  async function loadAutoBackupStatus() {
    try {
      setAutoScheduled((await backupApi.getScheduleStatus()).backup_scheduled)
    } catch {
      /* ignore */
    }
  }

  async function loadAutoBackupSchedule() {
    try {
      const s = await backupApi.getSchedule()
      if (!s.configured) return
      // Cloud mode first — it flips the Destination select and hides the
      // local-only fields below.
      setAutoConfigId(s.config_id)
      if (s.config_id === null) {
        // Local mode: the persisted folder/count are authoritative — the
        // localStorage copies can silently drift from what scheduled runs use.
        if (s.backup_path) setAutoPath(s.backup_path)
        if (s.retention >= 1) setAutoRetention(s.retention)
      }
      if (s.cron) setAutoCron(s.cron)
      setAutoEnabled(true)
    } catch {
      /* ignore — keep localStorage values */
    }
  }

  useMounted(() => {
    void fetchConfigs()
    void fetchSnapshots()
    void loadAutoBackupStatus()
    void loadAutoBackupSchedule()
    return () => {
      authTimers.current.forEach((t) => clearTimeout(t))
      authTimers.current = []
    }
  })

  return (
    <>
      {/* Local archive */}
      <SettingsSection
        title="Local Backup"
        icon={HardDrive}
        description="Manual archive of your database and media"
        settingKey="Local backup"
      >
        <SettingRow
          icon={Database}
          label="Local archive"
          description="Download a .tar.gz of your database and media, verify one, or restore one."
        >
          <SButton variant="ghost" icon={Download} onClick={handleBackupDownload}>
            Backup
          </SButton>
          <SButton
            variant="ghost"
            disabled={verifying}
            title="Check an archive's integrity without restoring it"
            onClick={handleBackupVerify}
          >
            {verifying && <Loader size={12} className="animate-spin" />} Verify
          </SButton>
          <SButton variant="ghost" disabled={importing} onClick={handleBackupRestore}>
            {importing && <Loader size={12} className="animate-spin" />} Restore
          </SButton>
        </SettingRow>
        {progress('local', 'mt-1')}
      </SettingsSection>

      {/* Auto backup */}
      <SettingsSection
        title="Scheduled Backup"
        icon={RefreshCw}
        description="Automatic local or cloud backups on a schedule"
        settingKey="Scheduled backup"
        cardClass="p-3 space-y-2"
      >
        <div className="flex items-center gap-2.5">
          <ToggleSwitch
            modelValue={autoEnabled}
            label="Auto backup"
            onUpdateModelValue={toggleAutoBackup}
          />
          <span className="text-[13px] text-text-secondary flex-1">Auto backup</span>
          {autoScheduled && (
            <span className="text-[10px] text-green-400 font-medium flex items-center gap-1">
              <CheckCircle2 size={11} /> Scheduled
            </span>
          )}
        </div>
        {autoEnabled && (
          <div className="space-y-1.5 pl-7">
            <SettingRow label="Destination">
              <select
                value={autoConfigId ?? ''}
                onChange={(e) =>
                  setAutoConfigId(e.target.value ? Number(e.target.value) : null)
                }
                className="settings-select flex-1"
              >
                <option value="">Local folder</option>
                {configs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {providerLabel(c.provider)}
                  </option>
                ))}
              </select>
            </SettingRow>
            {!autoConfigId && (
              <>
                <SettingRow label="Folder">
                  <input
                    value={autoPath}
                    onChange={(e) => setAutoPath(e.target.value)}
                    placeholder="~/Backups/lifelogr"
                    className="settings-input flex-1"
                  />
                </SettingRow>
                <SettingRow label="Keep">
                  <input
                    value={retentionText}
                    onChange={(e) => onRetentionInput(e.target.value)}
                    type="number"
                    min="1"
                    max="100"
                    className="settings-input w-16"
                  />
                  <span className="text-[11px] text-text-muted">backups</span>
                </SettingRow>
              </>
            )}
            <SettingRow label="Time">
              <input
                value={autoTime}
                onChange={(e) => setAutoCron(timeToCron(e.target.value, autoFreq))}
                type="time"
                className="settings-input"
              />
            </SettingRow>
            <SettingRow label="Frequency">
              <select
                value={autoFreq}
                onChange={(e) => setAutoCron(timeToCron(autoTime, e.target.value))}
                className="settings-select"
              >
                {frequencyOptions}
              </select>
            </SettingRow>
            <p className="text-[11px] text-accent/80">{schedulePreview(autoTime, autoFreq)}</p>
            <div className="flex items-center gap-1.5 pt-1">
              <SButton variant="primary" disabled={autoSaving} onClick={saveAutoBackup}>
                {autoSaving && <Loader size={12} className="animate-spin" />}
                Save Schedule
              </SButton>
              <SButton variant="ghost" disabled={op.running} onClick={runBackupNow}>
                Run now
              </SButton>
            </div>
            {progress('schedule')}
          </div>
        )}
      </SettingsSection>

      {/* Cloud */}
      <SettingsSection
        title="Cloud Backup"
        icon={Cloud}
        description="Sync your journal to cloud storage"
        settingKey="Cloud backup"
        actionsSlot={
          <SButton variant="primary" size="xs" icon={Plus} onClick={openCreateForm}>
            Add
          </SButton>
        }
      >
        {/* Create form */}
        {showCreate && (
          <div className="mb-3 p-3 border border-accent/30 rounded-md space-y-2">
            <SettingGroup label="Provider">
              <select
                value={newProvider}
                className="settings-select"
                onChange={(e) => {
                  setNewProvider(e.target.value)
                  setNewCredentials({})
                }}
              >
                <option value="webdav">WebDAV</option>
                <option value="google_drive">Google Drive</option>
                <option value="box">Box</option>
                <option value="onedrive">OneDrive</option>
                <option value="dropbox">Dropbox</option>
                <option value="synology">Synology NAS</option>
              </select>
            </SettingGroup>
            <SettingRow label="Name">
              <input
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                className="settings-input flex-1"
                placeholder="Optional display name (e.g. Synology NAS)"
              />
            </SettingRow>
            {newProvider === 'google_drive' && (
              <div className="flex flex-col gap-1.5 py-1">
                <SButton
                  variant="primary"
                  onClick={() => startOAuth('Google', () => backupApi.getGoogleDriveAuthUrl())}
                >
                  Sign in with Google
                </SButton>
                <div className="text-center">
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault()
                      setShowManualGoogleFields((v) => !v)
                    }}
                    className="text-[10px] text-text-muted hover:text-accent underline"
                  >
                    {showManualGoogleFields
                      ? 'Hide manual settings'
                      : 'Or configure manually (Advanced)'}
                  </a>
                </div>
              </div>
            )}
            {newProvider === 'box' && (
              <div className="flex flex-col gap-1.5 py-1">
                <SButton
                  variant="primary"
                  onClick={() => startOAuth('Box', () => backupApi.getBoxAuthUrl())}
                >
                  Sign in with Box
                </SButton>
                <p className="text-[10px] text-text-muted text-center">
                  Authorise in your browser, or fill the fields below manually.
                </p>
              </div>
            )}
            {(newProvider !== 'google_drive' || showManualGoogleFields) &&
              (providerFields[newProvider] ?? []).map(({ label, placeholder }) => {
                const key = credentialKey(label)
                return (
                  <SettingRow key={label} label={label}>
                    <input
                      value={newCredentials[key] ?? ''}
                      onChange={(e) =>
                        setNewCredentials((c) => ({ ...c, [key]: e.target.value }))
                      }
                      className="settings-input flex-1"
                      placeholder={placeholder}
                    />
                  </SettingRow>
                )
              })}
            <SettingRow label="Time">
              <input
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
                type="time"
                className="settings-input"
              />
            </SettingRow>
            <SettingRow label="Frequency">
              <select
                value={newFreqType}
                onChange={(e) => setNewFreqType(e.target.value)}
                className="settings-select"
              >
                {frequencyOptions}
              </select>
            </SettingRow>
            <div className="flex gap-1.5">
              <SButton variant="primary" onClick={createConfig}>
                Save
              </SButton>
              <SButton variant="ghost" onClick={() => setShowCreate(false)}>
                Cancel
              </SButton>
            </div>
          </div>
        )}

        {/* Configs */}
        {configs.map((config) => (
          <div
            key={config.id}
            className="p-2.5 mb-1 last:mb-0 rounded-md border border-border"
          >
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[12px] font-medium text-text-primary">
                {config.label || providerLabel(config.provider)}
              </span>
              {config.last_sync_at && (
                <span className="text-[10px] text-text-muted">
                  {new Date(config.last_sync_at).toLocaleDateString()}
                </span>
              )}
              <SButton
                variant="ghost"
                size="xs"
                icon={Trash2}
                title="Delete config"
                className="ml-auto !text-text-muted hover:!text-danger"
                onClick={() => setDeleteConfirm(config.id)}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <SButton variant="ghost" size="xs" onClick={() => void testConn(config.id)}>
                Test
              </SButton>
              <SButton
                variant="accent-soft"
                size="xs"
                disabled={backingUp === config.id || op.running}
                onClick={() => void runBackup(config.id)}
              >
                {backingUp === config.id && <Loader size={11} className="animate-spin" />}
                {backingUp === config.id ? '…' : 'Backup'}
              </SButton>
              <SButton
                variant="danger-soft"
                size="xs"
                disabled={restoring === config.id || op.running}
                onClick={() =>
                  setRestoreConfirm({ configId: config.id, provider: config.provider })
                }
              >
                {restoring === config.id && <RotateCcw size={11} className="animate-spin" />}
                {restoring === config.id ? '…' : 'Restore'}
              </SButton>
            </div>
            {progress('cloud', 'mt-1')}
            {testResult?.configId === config.id && (
              <div
                className={cx(
                  'mt-1 flex items-center gap-1 text-[11px]',
                  testResult.success ? 'text-green-400' : 'text-red-400',
                )}
              >
                {testResult.success ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                {testResult.message}
              </div>
            )}
          </div>
        ))}

        {!configs.length && !showCreate && (
          <div className="text-center py-4">
            <Cloud size={20} className="mx-auto text-text-muted mb-1.5" />
            <p className="text-[11px] text-text-secondary">No cloud backups configured.</p>
            <p className="text-[10px] text-text-muted mt-0.5">
              Click Add to connect a cloud provider.
            </p>
          </div>
        )}

        {snapshots.length > 0 && (
          <details className="mt-2 border-t border-border pt-2">
            <summary className="text-[11px] text-text-muted cursor-pointer hover:text-text-primary transition-colors">
              {snapshots.length} backups
            </summary>
            <div className="mt-1 space-y-0.5">
              {snapshots.slice(0, 10).map((snap) => (
                <div key={snap.id} className="px-2 py-0.5 rounded text-[11px]">
                  <div className="flex items-center gap-2">
                    {snap.status === 'completed' ? (
                      <CheckCircle2 size={10} className="text-green-400" />
                    ) : (
                      <AlertTriangle size={10} className="text-red-400" />
                    )}
                    <span className="text-text-muted">
                      {snap.entries_synced}e {snap.media_synced}m
                    </span>
                    <span className="ml-auto text-text-muted">
                      {new Date(snap.started_at).toLocaleDateString()}
                    </span>
                    <button
                      title="Delete this backup"
                      aria-label="Delete this backup"
                      className="text-text-muted hover:text-danger cursor-pointer"
                      onClick={() => setDeleteSnapConfirm(snap.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                  {snap.error_message && (
                    <div
                      className={cx(
                        'ml-3.5 text-[10px] truncate',
                        snap.status === 'completed' ? 'text-amber-400/80' : 'text-red-400/80',
                      )}
                      title={snap.error_message}
                    >
                      {snap.error_message}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </details>
        )}
      </SettingsSection>

      {restoreConfirm && (
        <ConfirmDialog
          title="Restore from backup?"
          message={`Replace all local data with backup from ${providerLabel(restoreConfirm.provider)}?`}
          onConfirm={() => void confirmRestore()}
          onCancel={() => setRestoreConfirm(null)}
        />
      )}
      {deleteConfirm && (
        <ConfirmDialog
          title="Delete config?"
          message="Snapshots kept."
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
      {deleteSnapConfirm !== null && (
        <ConfirmDialog
          title="Delete backup?"
          message="This deletes the backup file from cloud storage and removes the record. Continue?"
          onConfirm={() => void confirmDeleteSnap()}
          onCancel={() => setDeleteSnapConfirm(null)}
        />
      )}
    </>
  )
}
