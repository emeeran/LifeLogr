import { useState } from 'react'
import type { CalendarEntryResponse } from '../../types'
import { cx } from '../../utils/cx'
import EntryPicker from './EntryPicker'

export interface CalendarCellProps {
  date: number
  dateStr: string
  isCurrentMonth: boolean
  entries: CalendarEntryResponse[]
  isToday: boolean
  isSelected: boolean
  onSelectDate?: (dateStr: string) => void
  onOpenEntry?: (entryId: number) => void
  onOpenNewEntry?: (dateStr: string) => void
}

export default function CalendarCell({
  date,
  dateStr,
  isCurrentMonth,
  entries,
  isToday,
  isSelected,
  onSelectDate,
  onOpenEntry,
  onOpenNewEntry,
}: CalendarCellProps) {
  const [showPicker, setShowPicker] = useState(false)
  const hasContent = entries.length > 0

  // Single click selects (highlights) the date AND opens it: the entry if
  // there's one, the picker if there are several, or a new-entry editor
  // pre-filled with this date if there are none.
  function handleClick() {
    onSelectDate?.(dateStr)
    if (entries.length > 1) setShowPicker(true)
    else if (entries.length === 1) onOpenEntry?.(entries[0].id)
    else onOpenNewEntry?.(dateStr)
  }

  return (
    <div
      className={cx(
        'relative min-h-[60px] border border-border/50 rounded-sm p-1.5 cursor-pointer transition-colors duration-150',
        hasContent ? 'bg-accent/5' : isCurrentMonth ? 'bg-surface' : 'bg-sidebar/50',
        isToday && !isSelected && 'ring-2 ring-green-500 bg-green-500/10',
        isSelected && 'ring-2 ring-red-500 bg-red-500/10',
        'hover:bg-surface-hover',
      )}
      onClick={handleClick}
    >
      <span
        className={cx(
          'text-[11px] font-semibold',
          isCurrentMonth ? 'text-text-primary' : 'text-text-muted',
          isToday && 'text-green-600',
        )}
      >
        {date}
      </span>

      {/* Entry preview */}
      {hasContent && (
        <div className="mt-0.5 w-full rounded-sm overflow-hidden">
          <p className="text-[10px] text-text-secondary/90 leading-snug line-clamp-2">
            {entries[0].title || (entries[0].is_encrypted ? 'Encrypted' : 'Journal entry')}
          </p>
        </div>
      )}

      {/* Entry count badge */}
      {entries.length > 1 && (
        <div className="absolute bottom-1 right-1 bg-accent text-white text-[9px] font-medium rounded-full w-4 h-4 flex items-center justify-center">
          {entries.length}
        </div>
      )}

      {/* Multi-entry picker */}
      {showPicker && (
        <EntryPicker
          entries={entries}
          dateStr={dateStr}
          onOpenEntry={(id) => {
            setShowPicker(false)
            onOpenEntry?.(id)
          }}
          onNewEntry={(iso) => {
            setShowPicker(false)
            onOpenNewEntry?.(iso)
          }}
          onClose={() => setShowPicker(false)}
        />
      )}
    </div>
  )
}
