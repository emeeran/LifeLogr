import { Calendar, ChevronLeft, ChevronRight, PenLine } from 'lucide-react'

export interface CalendarHeaderProps {
  label: string
  todayHasEntry?: boolean
  onPrev?: () => void
  onNext?: () => void
  onToday?: () => void
  onGoto?: () => void
  onWrite?: () => void
}

const ICON_BUTTON =
  'p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors'

export default function CalendarHeader({
  label,
  todayHasEntry = false,
  onPrev,
  onNext,
  onToday,
  onGoto,
  onWrite,
}: CalendarHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-y-1 px-4 py-3 border-b border-border">
      <h2 className="text-lg font-semibold text-text-primary">{label}</h2>
      <div className="flex flex-wrap items-center gap-1">
        <button
          className="flex items-center gap-1.5 mr-1 px-3 py-1.5 rounded-md bg-accent text-white text-xs font-medium hover:bg-accent-hover cursor-pointer transition-colors"
          title={
            todayHasEntry
              ? "Open today's entry"
              : "Start today's entry (Ctrl+N for another new entry)"
          }
          onClick={() => onWrite?.()}
        >
          <PenLine size={14} />
          {todayHasEntry ? 'Continue today' : 'Write today'}
        </button>
        <button
          className="px-2 py-1.5 rounded text-xs font-medium hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
          title="Show this month"
          onClick={() => onToday?.()}
        >
          Today
        </button>
        <button
          className={ICON_BUTTON}
          title="Go to date"
          aria-label="Go to date"
          onClick={() => onGoto?.()}
        >
          <Calendar size={16} />
        </button>
        <button
          className={ICON_BUTTON}
          title="Previous month"
          aria-label="Previous month"
          onClick={() => onPrev?.()}
        >
          <ChevronLeft size={18} />
        </button>
        <button
          className={ICON_BUTTON}
          title="Next month"
          aria-label="Next month"
          onClick={() => onNext?.()}
        >
          <ChevronRight size={18} />
        </button>
      </div>
    </div>
  )
}
