/**
 * DatePopover — a small month grid for picking one date (Monday-first, like
 * the journal calendar). Used by the entry editor's date chip.
 */
import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { toDateKey, todayIsoKey } from '../../composables/useFormat'
import { useHotkey } from '../../composables/useHotkey'
import { cx } from '../../utils/cx'

export interface DatePopoverProps {
  modelValue: string
  /** Extra classes for the root (positioning by the host). */
  className?: string
  onUpdateModelValue?: (iso: string) => void
  onClose?: () => void
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
const isIso = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
/** 1-based month. */
const monthOf = (iso: string) => ({
  year: Number(iso.slice(0, 4)),
  month: Number(iso.slice(5, 7)),
})

/** Leading blanks (Monday-first) then the month's days. */
function monthCells(year: number, month: number): (string | null)[] {
  const first = new Date(year, month - 1, 1).getDay() // 0=Sun
  const lead = first === 0 ? 6 : first - 1
  const days = new Date(year, month, 0).getDate()
  const out: (string | null)[] = Array(lead).fill(null)
  for (let d = 1; d <= days; d++) out.push(toDateKey(year, month, d))
  return out
}

export default function DatePopover({
  modelValue,
  className,
  onUpdateModelValue,
  onClose,
}: DatePopoverProps) {
  useHotkey('escape', () => onClose?.(), { scope: 'modal', allowInInput: true })

  const [{ year, month }, setShown] = useState(() =>
    monthOf(isIso(modelValue) ? modelValue : todayIsoKey()),
  )
  // The date can also change from the typed field beside the picker: keep the
  // visible month on the selection (manual paging stays free until then).
  const [followed, setFollowed] = useState(modelValue)
  if (modelValue !== followed) {
    setFollowed(modelValue)
    if (isIso(modelValue)) setShown(monthOf(modelValue))
  }

  const label = new Date(year, month - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  })

  function shift(delta: number) {
    setShown((s) => {
      const m = s.month - 1 + delta
      return { year: s.year + Math.floor(m / 12), month: (((m % 12) + 12) % 12) + 1 }
    })
  }

  function pick(iso: string) {
    onUpdateModelValue?.(iso)
    onClose?.()
  }

  // "Today" is read at render/click time, so a picker left open past midnight
  // still highlights and picks the real today.
  const today = todayIsoKey()

  return (
    <div
      className={cx('date-pop glass-panel rounded-lg p-2 w-56 shadow-xl', className)}
      role="dialog"
      aria-label="Pick a date"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-1">
        <button
          className="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
          aria-label="Previous month"
          onClick={() => shift(-1)}
        >
          <ChevronLeft size={14} />
        </button>
        <span className="text-xs font-semibold text-text-primary">{label}</span>
        <button
          className="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer"
          aria-label="Next month"
          onClick={() => shift(1)}
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAYS.map((w) => (
          <span key={w} className="text-[10px] text-text-muted py-0.5">
            {w}
          </span>
        ))}
        {monthCells(year, month).map((iso, i) =>
          !iso ? (
            <span key={i} />
          ) : (
            <button
              key={i}
              className={cx(
                'text-[11px] rounded py-1 cursor-pointer tabular-nums transition-colors',
                iso === modelValue
                  ? 'bg-accent text-white'
                  : iso === today
                    ? 'text-accent font-semibold hover:bg-surface-hover'
                    : 'text-text-primary hover:bg-surface-hover',
              )}
              aria-label={iso}
              aria-pressed={iso === modelValue}
              onClick={() => pick(iso)}
            >
              {Number(iso.slice(8))}
            </button>
          ),
        )}
      </div>
      <button
        className="mt-1 w-full text-[11px] py-1 rounded text-accent hover:bg-accent/10 cursor-pointer"
        onClick={() => pick(todayIsoKey())}
      >
        Today
      </button>
    </div>
  )
}
