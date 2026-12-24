import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Cloud,
  Github,
  Info as InfoIcon,
  Loader,
  Mic,
  Newspaper,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react'
import { entriesApi } from '../../../api/entries'
import { getSettings, type AppSettings } from '../../../api/settings'
import { useMounted } from '../../../composables/useMounted'
import { REPO_URL, useUpdateChecker } from '../../../composables/useUpdateChecker'
import { useEntriesStore } from '../../../stores/entries'
// Baked into the bundle — always offline-available.
import changelogRaw from '../../../utils/changelogRaw'
import { errorMessage } from '../../../utils/errorMessage'
import { renderMarkdown } from '../../../utils/markdown'
import { APP_VERSION } from '../../../version'
import SButton from '../shared/SButton'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'
import UpdateStatus from '../shared/UpdateStatus'
import './AboutTab.css'

const links = [
  { label: 'GitHub', href: REPO_URL, icon: Github },
  { label: 'Report Issue', href: `${REPO_URL}/issues`, icon: AlertTriangle },
  { label: 'License', href: `${REPO_URL}/blob/main/LICENSE`, icon: ShieldCheck },
]

const features = [
  { icon: ShieldCheck, label: 'Versatile', sub: 'Journal, notes & more' },
  { icon: WifiOff, label: 'Offline-first', sub: 'Works without a network' },
  { icon: Sparkles, label: 'Local AI', sub: 'Ollama-powered insights' },
  { icon: Mic, label: 'Voice & OCR', sub: 'Recording + Tesseract' },
  { icon: Cloud, label: 'Encrypted Sync', sub: 'End-to-end backups' },
]

/** Render only the changelog (strip the intro blurb above the first `## [`). */
function renderChangelog(): string {
  const cutAt = changelogRaw.indexOf('\n## [')
  return renderMarkdown(cutAt >= 0 ? changelogRaw.slice(cutAt + 1) : changelogRaw)
}

export interface AboutTabProps {
  onToast?: ToastHandler
}

export default function AboutTab({ onToast }: AboutTabProps) {
  const { autoCheckEnabled, setAutoCheckEnabled } = useUpdateChecker()
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null)
  const changelogHtml = useMemo(() => ({ __html: renderChangelog() }), [])

  useMounted(async () => {
    try {
      setAppSettings(await getSettings())
    } catch {
      /* ignore */
    }
  })

  function onResult(kind: 'available' | 'up-to-date' | 'offline', latest?: string) {
    if (kind === 'available') onToast?.('info', `LifeSuvadi ${latest} is available`)
    else if (kind === 'up-to-date') onToast?.('success', `You're on the latest version`)
    else if (kind === 'offline') onToast?.('error', 'Could not check for updates (offline)')
  }

  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [resetConfirmText, setResetConfirmText] = useState('')
  const [resetting, setResetting] = useState(false)

  function closeReset() {
    setShowResetConfirm(false)
    setResetConfirmText('')
  }

  async function handleReset() {
    setResetting(true)
    try {
      await entriesApi.resetDatabase(resetConfirmText)
      useEntriesStore.getState().refreshAll()
      onToast?.('success', 'Database cleared')
      closeReset()
    } catch (e: unknown) {
      onToast?.('error', `Reset failed: ${errorMessage(e)}`)
    } finally {
      setResetting(false)
    }
  }

  return (
    <>
      {/* App Identity Hero */}
      <section className="about-hero relative overflow-hidden rounded-lg border border-border bg-surface">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            background:
              'radial-gradient(60% 80% at 50% 0%, var(--color-accent) 0%, transparent 70%)',
          }}
        />
        <div className="relative px-6 pt-8 pb-6 flex flex-col items-center text-center">
          <div className="w-20 h-20 rounded-2xl flex items-center justify-center bg-accent shadow-md overflow-hidden">
            <img
              src="/logo.png"
              alt="LifeSuvadi logo"
              className="w-12 h-12 object-contain logo-mark"
            />
          </div>

          <h2 className="mt-3.5 text-xl font-semibold text-text-primary tracking-tight">
            LifeSuvadi
          </h2>
          <p className="text-[12px] text-text-secondary mt-0.5">
            Versatile, offline-first journaling for Linux
          </p>

          <div className="mt-3 flex flex-col items-center gap-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-accent/30 bg-accent/10">
              <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
              <span className="text-[11px] font-medium text-accent">v{APP_VERSION}</span>
              {appSettings?.version && appSettings.version !== APP_VERSION && (
                <span className="text-[10px] text-text-muted">
                  (backend {appSettings.version})
                </span>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 w-full max-w-2xl">
            {features.map(({ icon: Icon, label, sub }) => (
              <div
                key={label}
                className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-md bg-white/60 border border-border/60"
              >
                <Icon size={15} className="text-accent" />
                <div className="text-[11px] font-medium text-text-primary leading-tight">
                  {label}
                </div>
                <div className="text-[9.5px] text-text-muted leading-tight text-center">{sub}</div>
              </div>
            ))}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {links.map(({ label, href, icon: Icon }) => (
              <a
                key={label}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] font-medium text-text-secondary bg-white/70 border border-border hover:border-accent/50 hover:text-accent transition-colors"
              >
                <Icon size={12} />
                {label}
              </a>
            ))}
          </div>
        </div>
      </section>

      {/* Updates */}
      <SettingsSection
        title="Updates"
        icon={RefreshCw}
        description="Check for new LifeSuvadi releases"
        settingKey="Updates"
      >
        <SettingRow
          label="Check for updates weekly"
          description="Quietly checks GitHub Releases once a week. Off by default."
        >
          <ToggleSwitch
            modelValue={autoCheckEnabled}
            onUpdateModelValue={setAutoCheckEnabled}
            label="Check for updates weekly"
          />
        </SettingRow>
        <UpdateStatus onResult={onResult} />
      </SettingsSection>

      {/* Release notes */}
      <SettingsSection
        title="Release Notes"
        icon={Newspaper}
        description="What changed in this and recent versions"
        settingKey="Release notes"
        cardClass="p-0"
      >
        <div
          className="about-changelog changelog markdown-body px-4 py-3 max-h-[460px] overflow-y-auto text-[12px] text-text-secondary"
          dangerouslySetInnerHTML={changelogHtml}
        />
      </SettingsSection>

      {/* Danger Zone */}
      <SettingsSection
        title="Danger Zone"
        icon={InfoIcon}
        description="Irreversible maintenance actions"
        settingKey="Reset database"
        cardClass="p-0"
      >
        <div className="bg-surface p-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[12px] font-medium text-danger">Reset Database</div>
              <div className="text-[11px] text-text-secondary">
                Delete all entries, tags, and media.
              </div>
            </div>
            <SButton variant="danger-soft" onClick={() => setShowResetConfirm(true)}>
              Reset
            </SButton>
          </div>
          {showResetConfirm && (
            <div className="mt-2.5 p-2.5 bg-danger/10 rounded-md border border-danger/40 space-y-2">
              <p className="text-[12px] text-danger font-medium flex items-center gap-1.5">
                <AlertTriangle size={12} /> This cannot be undone.
              </p>
              <input
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                className="w-full px-2 py-1 bg-surface border border-danger/40 rounded-md text-[12px] text-text-primary placeholder-text-muted outline-none focus:border-danger transition-colors"
                placeholder='Type "RESET" to confirm'
              />
              <div className="flex items-center gap-2">
                <SButton
                  variant="danger"
                  disabled={resetConfirmText !== 'RESET' || resetting}
                  onClick={handleReset}
                >
                  {resetting && <Loader size={11} className="animate-spin" />}
                  {resetting ? 'Erasing…' : 'Erase Everything'}
                </SButton>
                <SButton variant="ghost" onClick={closeReset}>
                  Cancel
                </SButton>
              </div>
            </div>
          )}
        </div>
      </SettingsSection>
    </>
  )
}
