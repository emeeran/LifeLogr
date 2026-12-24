/**
 * UpdateStatus — the single update-check affordance.
 *
 * A compact row with a "Check for updates" button plus an inline status chip.
 * Calls `onResult` so the parent can surface a toast.
 */
import { CheckCircle2, DownloadCloud, ExternalLink, RefreshCw, WifiOff } from 'lucide-react'
import { useUpdateChecker } from '../../../composables/useUpdateChecker'
import { useWatch } from '../../../composables/useWatch'
import { APP_VERSION } from '../../../version'
import SButton from './SButton'

export interface UpdateStatusProps {
  onResult?: (kind: 'available' | 'up-to-date' | 'offline', latest?: string) => void
}

function fmtDate(iso: string | null): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString()
  } catch {
    return iso
  }
}

export default function UpdateStatus({ onResult }: UpdateStatusProps) {
  const { status, checkedAt, check } = useUpdateChecker()
  const checking = status.kind === 'checking'

  // Every finished check produces a new status object.
  useWatch(status, (s) => {
    if (s.kind === 'available') onResult?.('available', s.latest)
    else if (s.kind === 'up-to-date') onResult?.('up-to-date', APP_VERSION)
    else if (s.kind === 'offline') onResult?.('offline')
  })

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SButton
          variant="outline"
          icon={RefreshCw}
          disabled={checking}
          onClick={() => void check()}
        >
          {checking && <RefreshCw size={12} className="animate-spin" />}
          {checking ? 'Checking…' : 'Check for updates'}
        </SButton>

        {status.kind === 'up-to-date' ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-green-600 font-medium">
            <CheckCircle2 size={13} /> Up to date
          </span>
        ) : status.kind === 'offline' ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 font-medium">
            <WifiOff size={13} /> Offline
          </span>
        ) : status.kind === 'available' ? (
          <a
            href={status.url}
            target="_blank"
            rel="noopener noreferrer"
            className="sbtn sbtn-primary sbtn-sm animate-pulse"
          >
            <DownloadCloud size={12} /> {status.latest} <ExternalLink size={10} />
          </a>
        ) : checkedAt ? (
          <span className="text-[10px] text-text-muted">
            Last checked {fmtDate(checkedAt.toISOString())}
          </span>
        ) : null}
      </div>

      {/* Update-available banner with release notes preview */}
      {status.kind === 'available' && (
        <div className="rounded-md border border-accent/30 bg-accent/5 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12px] font-medium text-accent flex items-center gap-1.5">
              <DownloadCloud size={13} /> LifeSuvadi {status.latest}
              {status.publishedAt && (
                <span className="text-[10px] text-text-muted font-normal">
                  · {fmtDate(status.publishedAt)}
                </span>
              )}
            </div>
            <a
              href={status.url}
              target="_blank"
              rel="noopener noreferrer"
              className="sbtn sbtn-primary sbtn-xs"
            >
              Download <ExternalLink size={10} />
            </a>
          </div>
          {status.notes && (
            <div className="text-[11px] text-text-secondary max-h-40 overflow-y-auto whitespace-pre-line pr-1">
              {status.notes.replace(/#[^\n]*\n/g, '').slice(0, 600)}
              {status.notes.length > 600 ? '…' : ''}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
