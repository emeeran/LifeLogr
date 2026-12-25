import { ChevronLeft, MoreHorizontal } from 'lucide-react'
import { formatDDMMYYYY } from '../../composables/useFormat'

export interface EntryHeaderProps {
  dateStr: string
  onClose?: () => void
  onEdit?: () => void
}

export default function EntryHeader({ dateStr, onClose, onEdit }: EntryHeaderProps) {
  return (
    <div className="flex items-center justify-between px-4 py-3 border-b border-border">
      <div className="flex items-center gap-2">
        <button
          className="p-1 rounded hover:bg-surface-hover text-text-secondary cursor-pointer transition-colors"
          onClick={() => onClose?.()}
        >
          <ChevronLeft size={18} />
        </button>
        <h3 className="text-sm font-bold text-text-primary">
          {formatDDMMYYYY(dateStr, { weekday: 'long' })}
        </h3>
      </div>
      <div className="flex items-center gap-1">
        <button
          className="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
          onClick={() => onEdit?.()}
        >
          <MoreHorizontal size={18} />
        </button>
      </div>
    </div>
  )
}
