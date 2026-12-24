import type { JobState } from '../../api/jobs'
import { cx } from '../../utils/cx'

export interface OperationProgressProps {
  /** Live job state from `useJobProgress`; null renders nothing. */
  job: JobState | null
  /** Human name of the operation, e.g. "Backup" — prefixes the phase line. */
  label?: string
  /** Extra classes for the root element. */
  className?: string
}

function phaseText(job: JobState, label?: string): string {
  if (job.status === 'failed') return job.error ?? 'Failed'
  const prefix = label ? `${label}: ` : ''
  const phase = job.phase ? job.phase.charAt(0).toUpperCase() + job.phase.slice(1) : 'Working'
  const detail = job.detail ? ` — ${job.detail}` : ''
  return `${prefix}${phase}${detail}`
}

export default function OperationProgress({ job, label, className }: OperationProgressProps) {
  if (!job) return null
  // Indeterminate when the backend has no total yet (or nothing to count);
  // determinate as soon as done/total are both known.
  const determinate = job.percent !== null
  const countText =
    job.total === null || job.status !== 'running' ? '' : `${job.done} / ${job.total}`

  return (
    <div className={cx('w-full', className)} data-testid="operation-progress">
      <div className="flex items-center justify-between mb-1 gap-2">
        <span
          className={cx(
            'text-[11px] truncate',
            job.status === 'failed' ? 'text-danger' : 'text-text-secondary',
          )}
        >
          {phaseText(job, label)}
        </span>
        {countText && (
          <span className="text-[11px] text-text-muted tabular-nums shrink-0">{countText}</span>
        )}
      </div>
      <div className="h-1.5 rounded-full bg-surface-hover overflow-hidden">
        {/* Failed paints red at full width; done snaps to a full accent bar. */}
        <div
          className={cx(
            'h-full rounded-full transition-all duration-300',
            job.status === 'failed'
              ? 'bg-danger w-full'
              : job.status === 'done'
                ? 'bg-accent w-full'
                : determinate
                  ? 'bg-accent'
                  : 'bg-accent/60 animate-pulse',
          )}
          style={
            job.status === 'running' && determinate ? { width: `${job.percent}%` } : undefined
          }
        />
      </div>
    </div>
  )
}
