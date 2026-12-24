import { useState } from 'react'
import { Calendar, X } from 'lucide-react'
import { toDateKey } from '../../composables/useFormat'
import { useModalFocus } from '../../composables/useModalFocus'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'
import Transition from './Transition'
import './GoToDateModal.css'

export interface GoToDateModalProps {
  /** Open flag (`v-model`). */
  modelValue: boolean
  onUpdateModelValue?: (value: boolean) => void
  /** ISO date. */
  onSelect?: (date: string) => void
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const YEARS = Array.from({ length: 51 }, (_, i) => 2000 + i)
const LABEL = 'text-[10px] font-bold text-text-muted uppercase tracking-wider block mb-1'

export default function GoToDateModal({
  modelValue,
  onUpdateModelValue,
  onSelect,
}: GoToDateModalProps) {
  const [year, setYear] = useState(() => new Date().getFullYear())
  const [month, setMonth] = useState(() => new Date().getMonth() + 1) // 1-based
  const [day, setDay] = useState(() => String(new Date().getDate()))

  const close = () => onUpdateModelValue?.(false)

  // Modal a11y: focus trap, Esc-to-close, focus restore.
  const modal = useModalFocus(modelValue, close)

  function confirm() {
    onSelect?.(toDateKey(year, month, Number(day) || 1))
    close()
  }

  return (
    <Transition name="modal" show={modelValue}>
      <div
        className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40"
        onClick={onSelf(close)}
      >
        <div
          ref={modal.container}
          role="dialog"
          aria-modal="true"
          aria-label="Go to date"
          tabIndex={-1}
          className="bg-surface border border-border rounded-xl w-[340px] shadow-2xl overflow-hidden"
          onKeyDown={modal.onKeydown}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <Calendar size={16} className="text-accent" />
              Go to Date
            </div>
            <button
              onClick={close}
              aria-label="Close"
              className="p-1 hover:bg-surface-hover rounded text-text-muted cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>

          {/* Year selector */}
          <div className="px-4 pt-4 pb-2">
            <label className={LABEL}>Year</label>
            <select
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="w-full bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm text-text-primary outline-none focus:border-accent cursor-pointer"
            >
              {YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          {/* Month buttons */}
          <div className="px-4 pb-2">
            <label className={LABEL}>Month</label>
            <div className="grid grid-cols-4 gap-1">
              {MONTHS.map((m, i) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={month === i + 1}
                  onClick={() => setMonth(i + 1)}
                  className={cx(
                    'py-1.5 rounded text-xs font-medium cursor-pointer transition-colors',
                    month === i + 1
                      ? 'bg-accent text-white'
                      : 'bg-surface-hover text-text-secondary hover:text-text-primary hover:bg-accent/10',
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {/* Optional day input */}
          <div className="px-4 pb-4">
            <label className={LABEL}>Day (optional)</label>
            <input
              value={day}
              onChange={(e) => setDay(e.target.value)}
              type="number"
              min="1"
              max="31"
              placeholder="1"
              className="w-full bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm text-text-primary outline-none focus:border-accent"
            />
          </div>

          {/* Actions */}
          <div className="flex gap-2 px-4 pb-4">
            <button
              onClick={close}
              className="flex-1 py-2 rounded-lg text-xs font-medium bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={confirm}
              className="flex-1 py-2 rounded-lg text-xs font-medium bg-accent text-white hover:bg-accent/90 cursor-pointer transition-colors"
            >
              Go
            </button>
          </div>
        </div>
      </div>
    </Transition>
  )
}
