import { useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudSun,
  FolderOpen,
  ScanText,
  Scissors,
  Shield,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { getSettings, updateSettings } from '../../../api/settings'
import { getEgressReport, type EgressReport, type EgressSurface } from '../../../api/system'
import { useMounted } from '../../../composables/useMounted'
import { useUiStore } from '../../../stores/ui'
import { cx } from '../../../utils/cx'
import { errorMessage } from '../../../utils/errorMessage'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import SkeletonCard from '../shared/SkeletonCard'
import ToggleSwitch from '../shared/ToggleSwitch'

// Keys this tab renders with a bespoke card (icon + copy). Anything else the
// backend adds to the report — weather today, whatever next — renders through
// the generic card below instead of being invisible / mislabelled here.
const BESPOKE_KEYS = ['cloud_ai', 'cloud_backup', 'web_clip', 'ocr', 'embeddings']
const EXTRA_LABELS: Record<string, string> = {
  weather: 'Weather auto-fill (geotagged entries)',
  map_tiles: 'Map basemap tiles (OpenStreetMap)',
}
function extraLabel(key: string): string {
  return (
    EXTRA_LABELS[key] ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
  )
}
/** Surfaces the backend reports that this tab has no bespoke card for. */
function extraSurfaces(report: EgressReport) {
  return Object.entries(report)
    .filter(
      ([key, value]) =>
        !BESPOKE_KEYS.includes(key) &&
        !!value &&
        typeof value === 'object' &&
        'note' in (value as object),
    )
    .map(([key, value]) => ({
      key,
      label: extraLabel(key),
      surface: value as EgressSurface,
    }))
}

interface SurfaceCardProps {
  icon: LucideIcon
  label: string
  note: string
  /** Data can leave the device: amber card and badge instead of green. */
  warn?: boolean
  badge: ReactNode
  spaced?: boolean
  children?: ReactNode
}

/** One surface row of the report. */
function SurfaceCard({
  icon: Icon,
  label,
  note,
  warn = false,
  badge,
  spaced = false,
  children,
}: SurfaceCardProps) {
  const BadgeIcon = warn ? AlertTriangle : CheckCircle2
  return (
    <div
      className={cx(
        spaced && 'mb-2',
        'rounded-md border p-2.5',
        warn ? 'border-amber-500/40 bg-amber-500/5' : 'border-border bg-surface-hover',
      )}
    >
      <div className="mb-1 flex items-center gap-1.5">
        <Icon size={13} className="text-text-secondary" />
        <span className="text-[12px] font-medium text-text-primary">{label}</span>
        <span
          className={cx(
            'ml-auto inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold',
            warn
              ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
              : 'border-green-500/40 bg-green-500/15 text-green-700 dark:text-green-300',
          )}
        >
          <BadgeIcon size={10} /> {badge}
        </span>
      </div>
      <p className="text-[11px] leading-snug text-text-muted">{note}</p>
      {children}
    </div>
  )
}

const deviceBadge = (leaves: boolean) => (leaves ? 'leaves device' : 'on-device')

export default function PrivacyTab() {
  const contextSidebarEnabled = useUiStore((s) => s.contextSidebarEnabled)

  const [report, setReport] = useState<EgressReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState('')

  // Weather auto-fill — the one surface tied to location data, so the opt-in
  // lives right here above the report it feeds. Off by default; the backend
  // never contacts Open-Meteo while this is false.
  const [weatherEnabled, setWeather] = useState(false)
  const [weatherLoading, setWeatherLoading] = useState(true)
  const [weatherErrorMsg, setWeatherErrorMsg] = useState('')

  async function loadWeatherSetting() {
    try {
      const settings = await getSettings()
      setWeather(settings.weather.enabled)
    } catch (e: unknown) {
      setWeatherErrorMsg(errorMessage(e))
    } finally {
      setWeatherLoading(false)
    }
  }

  async function setWeatherEnabled(enabled: boolean) {
    const previous = weatherEnabled
    setWeather(enabled)
    try {
      await updateSettings({ weather: { enabled } })
    } catch (e: unknown) {
      setWeather(previous)
      setWeatherErrorMsg(errorMessage(e))
    }
  }

  useMounted(async () => {
    void loadWeatherSetting()
    try {
      setReport(await getEgressReport())
    } catch (e: unknown) {
      setErrorMsg(errorMessage(e))
    } finally {
      setLoading(false)
    }
  })

  return (
    <SettingsSection
      title="What leaves your machine"
      icon={Shield}
      description="LifeSuvadi is versatile and local-first by default. Every surface in this report can send data off your device, and none are on unless you turn them on — the list is whatever your build's backend reports."
      settingKey="What leaves your machine"
    >
      {/* Weather auto-fill opt-in (off by default) */}
      <div className="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
        <SettingRow
          icon={CloudSun}
          label="Weather for geotagged entries"
          description="When on, saving an entry with coordinates fetches that day's conditions from Open-Meteo (no account). Only the rounded coordinates (~1 km) and the date are sent — never entry text."
        >
          <ToggleSwitch
            modelValue={weatherEnabled}
            disabled={weatherLoading}
            label="Enable weather auto-fill"
            onUpdateModelValue={setWeatherEnabled}
          />
        </SettingRow>
        {weatherErrorMsg && (
          <p className="mt-1.5 flex items-center gap-1 text-[10.5px] text-red-400">
            <AlertTriangle size={11} /> {weatherErrorMsg}
          </p>
        )}
      </div>

      {/* Composer context sidebar (local-only filesystem surface) */}
      <div className="mb-3 rounded-md border border-border bg-surface-hover p-2.5">
        <SettingRow
          icon={FolderOpen}
          label="Composer context sidebar"
          description="Adds a panel to the entry editor listing photos by date from a folder you choose and events from a calendar (.ics) file you choose — both read-only and local-only. With this off, nothing is ever scanned; paths live in this browser profile and are sent only when you open the panel."
        >
          <ToggleSwitch
            modelValue={contextSidebarEnabled}
            onUpdateModelValue={(v) => useUiStore.setState({ contextSidebarEnabled: v })}
            label="Enable composer context sidebar"
          />
        </SettingRow>
      </div>

      {loading ? (
        <SkeletonCard lines={5} />
      ) : report ? (
        <>
          <SurfaceCard
            spaced
            icon={Sparkles}
            label="AI tools"
            warn={report.cloud_ai.leaves_device}
            badge={deviceBadge(report.cloud_ai.leaves_device)}
            note={report.cloud_ai.note}
          />

          <SurfaceCard
            spaced
            icon={Cloud}
            label="Cloud backup"
            warn={report.cloud_backup.scheduled}
            badge={report.cloud_backup.scheduled ? 'uploads when scheduled' : 'off'}
            note={report.cloud_backup.note}
          >
            {report.cloud_backup.configured.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {report.cloud_backup.configured.map((c, i) => (
                  <span
                    key={`${c.provider}-${i}`}
                    className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-text-secondary"
                  >
                    {c.label}
                  </span>
                ))}
              </div>
            )}
          </SurfaceCard>

          <SurfaceCard
            spaced
            icon={Scissors}
            label="Web clip"
            badge="journal stays local"
            note={report.web_clip.note}
          />

          <SurfaceCard
            spaced
            icon={ScanText}
            label="OCR (image text)"
            badge={`on-device · ${report.ocr.engine}`}
            note={report.ocr.note}
          />

          {/* Any other surface the backend reports (rendered generically) */}
          {extraSurfaces(report).map((extra) => (
            <SurfaceCard
              key={extra.key}
              icon={Shield}
              label={extra.label}
              warn={extra.surface.leaves_device}
              badge={deviceBadge(extra.surface.leaves_device)}
              note={extra.surface.note}
            />
          ))}

          <SurfaceCard
            icon={Sparkles}
            label="Embeddings (semantic search)"
            warn={report.embeddings.leaves_device}
            badge={deviceBadge(report.embeddings.leaves_device)}
            note={report.embeddings.note}
          />

          <p className="mt-3 flex items-start gap-1.5 text-[10.5px] leading-snug text-text-muted">
            <Shield size={12} className="mt-px shrink-0" />
            Encrypted entries and notes are AES-256-GCM protected and never indexed for search
            while encrypted. Your
            <code className="text-text-secondary">.secret_key</code> never leaves this machine —
            keep it safe.
          </p>
        </>
      ) : (
        <div className="flex items-center gap-1.5 text-[11px] text-red-400">
          <AlertTriangle size={12} /> Could not load the privacy report: {errorMsg}
        </div>
      )}
    </SettingsSection>
  )
}
