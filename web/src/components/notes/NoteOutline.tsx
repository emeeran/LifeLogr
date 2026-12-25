/** NoteOutline — the note's headings as a jump list (long notes). */
import { List, X } from 'lucide-react'
import { cx } from '../../utils/cx'
import type { OutlineItem } from '../../utils/noteMarkdown'
import './NoteOutline.css'

export interface NoteOutlineProps {
  items: OutlineItem[]
  onJump?: (item: OutlineItem) => void
  onClose?: () => void
}

export default function NoteOutline({ items, onJump, onClose }: NoteOutlineProps) {
  return (
    <aside className="outline" aria-label="Outline">
      <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
        <List size={12} className="text-text-muted" aria-hidden="true" />
        <span className="flex-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
          Outline
        </span>
        <button
          className="rounded p-0.5 text-text-muted hover:text-text-primary"
          aria-label="Close outline"
          onClick={() => onClose?.()}
        >
          <X size={12} />
        </button>
      </div>
      <nav className="custom-scrollbar flex-1 overflow-y-auto p-1">
        {items.map((h, i) => (
          <button
            key={i + ':' + h.offset}
            className={cx('outline-item', { top: h.level === 1 })}
            style={{ paddingLeft: `${6 + (h.level - 1) * 10}px` }}
            title={h.text}
            onClick={() => onJump?.(h)}
          >
            {h.text}
          </button>
        ))}
        {!items.length && (
          <p className="px-2 py-3 text-[11px] text-text-muted">
            Add headings (# Title) to build an outline.
          </p>
        )}
      </nav>
    </aside>
  )
}
