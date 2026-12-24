import { useMemo } from 'react'
import { CalendarDays, LayoutTemplate, Maximize2, Minimize2, Plus, Trash2, X } from 'lucide-react'
import { useUiStore } from '../../stores/ui'
import { cx } from '../../utils/cx'
import DatePopover from '../common/DatePopover'
import type { EntryDate } from './useEntryDate'

export interface EntryEditorHeaderProps {
  date: EntryDate
  showDatePop: boolean
  onUpdateShowDatePop: (open: boolean) => void
  isNew: boolean
  fullscreen: boolean
  onToggleFullscreen: () => void
  title: string
  onTitleInput: (title: string) => void
  /** Enter in the title: move to the body. */
  onTitleEnter: () => void
  /** The title auto-title would use; '' = none. */
  titleSuggestion: string
  onApplyTitleSuggestion: () => void
  showTemplateChip: boolean
  onUseTemplate: () => void
  onDelete: () => void
  onClose: () => void
}

const ICON_BUTTON =
  'p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer transition-colors'

/** Weekday shown beside the date field ("Tuesday"). */
function weekdayLabel(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long' })
}

/** Date + controls, then a full-width title. */
export default function EntryEditorHeader({
  date,
  showDatePop,
  onUpdateShowDatePop,
  isNew,
  fullscreen,
  onToggleFullscreen,
  title,
  onTitleInput,
  onTitleEnter,
  titleSuggestion,
  onApplyTitleSuggestion,
  showTemplateChip,
  onUseTemplate,
  onDelete,
  onClose,
}: EntryEditorHeaderProps) {
  const weekday = useMemo(() => weekdayLabel(date.entryDate), [date.entryDate])

  return (
    <div className="px-4 pt-2 pb-2 border-b border-border">
      <div className="flex items-center gap-1.5">
        <div className="relative flex items-center gap-1">
          <button
            className="p-1 rounded hover:bg-surface-hover text-text-secondary hover:text-accent cursor-pointer transition-colors"
            title="Pick a date"
            aria-label="Pick a date"
            aria-expanded={showDatePop}
            onClick={(e) => {
              e.stopPropagation()
              onUpdateShowDatePop(!showDatePop)
            }}
          >
            <CalendarDays size={15} />
          </button>
          <input
            value={date.dateDisplay}
            inputMode="numeric"
            placeholder="dd-mm-yyyy"
            maxLength={10}
            className={cx(
              'w-[5.75rem] bg-transparent border rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums',
              date.dateInvalid
                ? 'border-danger text-danger'
                : 'border-transparent hover:border-border focus:border-border text-text-primary',
            )}
            aria-invalid={date.dateInvalid}
            aria-label="Entry date (dd-mm-yyyy)"
            title="Entry date (dd-mm-yyyy)"
            onChange={date.onDateInput}
            onBlur={date.onDateBlur}
          />
          <span className="text-xs text-text-muted">{weekday}</span>
          {showDatePop && (
            <DatePopover
              className="absolute top-full left-0 mt-1 z-50"
              modelValue={date.entryDate}
              onUpdateModelValue={date.pickDate}
              onClose={() => onUpdateShowDatePop(false)}
            />
          )}
        </div>
        <div className="flex-1" />
        <button
          className="p-1 rounded hover:bg-accent/15 text-accent cursor-pointer transition-colors shrink-0"
          title="New entry (Ctrl+N)"
          aria-label="New entry"
          onClick={() => useUiStore.getState().requestNewEntry()}
        >
          <Plus size={15} />
        </button>
        {!isNew && (
          <button
            className="p-1 rounded hover:bg-surface-hover text-text-secondary hover:text-danger cursor-pointer transition-colors"
            title="Delete entry"
            aria-label="Delete entry"
            onClick={onDelete}
          >
            <Trash2 size={15} />
          </button>
        )}
        <button
          className={ICON_BUTTON}
          title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
          aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          onClick={onToggleFullscreen}
        >
          {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button
          className={ICON_BUTTON}
          aria-label="Close editor"
          title="Close editor"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="flex items-center gap-2 mt-0.5">
        <input
          value={title}
          className="flex-1 bg-transparent text-xl font-semibold text-text-primary placeholder-text-muted/60 outline-none min-w-0"
          placeholder="Untitled"
          aria-label="Entry title"
          onChange={(e) => onTitleInput(e.target.value)}
          onKeyDown={(e) => {
            // Never on an IME composition's confirming Enter.
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
            e.preventDefault()
            onTitleEnter()
          }}
        />
        {/* Ghost suggestion: the title auto-title would use. Applying it makes
            the title user-owned, so later body edits never rewrite it. */}
        {titleSuggestion && (
          <button
            className="shrink-0 max-w-48 truncate text-[11px] text-text-muted hover:text-accent cursor-pointer transition-colors"
            title={`Use as title: ${titleSuggestion}`}
            onClick={onApplyTitleSuggestion}
          >
            {`Auto: ${titleSuggestion}`}
          </button>
        )}
      </div>
      {showTemplateChip && (
        <button
          className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border text-[11px] text-text-secondary hover:text-accent hover:border-accent/50 cursor-pointer transition-colors"
          onClick={onUseTemplate}
        >
          <LayoutTemplate size={12} /> Start from a template
        </button>
      )}
    </div>
  )
}
