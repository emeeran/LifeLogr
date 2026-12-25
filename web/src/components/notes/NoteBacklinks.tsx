/**
 * NoteBacklinks — "Linked from": other notes whose text contains
 * `[[This note's title]]` (GET /notes/{id}/backlinks).
 * Collapsed to a one-line count; refetched when the note is saved.
 */
import { useRef, useState } from 'react'
import { ChevronRight, Link2 } from 'lucide-react'
import { notesApi } from '../../api/notes'
import { useWatch } from '../../composables/useWatch'
import type { NoteListItem } from '../../types'
import { cx } from '../../utils/cx'
import './NoteBacklinks.css'

export interface NoteBacklinksProps {
  noteId: number
  /** Re-fetch trigger: the note's title + last-save stamp. */
  refreshKey: string
  onOpen?: (id: number) => void
}

export default function NoteBacklinks({ noteId, refreshKey, onOpen }: NoteBacklinksProps) {
  const [items, setItems] = useState<NoteListItem[]>([])
  const [open, setOpen] = useState(false)
  const seq = useRef(0)

  async function load() {
    const mine = ++seq.current
    try {
      const res = await notesApi.backlinks(noteId)
      if (mine === seq.current) setItems(res)
    } catch (e) {
      // Non-critical panel: an older backend / store without the route just
      // shows nothing.
      if (mine === seq.current) setItems([])
      console.warn('Backlinks unavailable', e)
    }
  }
  useWatch(`${noteId}|${refreshKey}`, () => void load(), { immediate: true })

  if (!items.length) return null
  return (
    <div className="backlinks">
      <button
        className="flex w-full items-center gap-1.5 px-3 py-1 text-[11px] text-text-muted hover:text-text-primary"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={11} className={cx('transition-transform', { 'rotate-90': open })} />
        <Link2 size={11} aria-hidden="true" />
        {`Linked from ${items.length} ${items.length === 1 ? 'note' : 'notes'}`}
      </button>
      {open && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-2">
          {items.map((n) => (
            <button
              key={n.id}
              className="max-w-[16rem] truncate rounded-full border border-border px-2.5 py-1 text-[11px] text-text-secondary hover:border-accent hover:text-accent"
              title={n.body_snippet}
              onClick={() => onOpen?.(n.id)}
            >
              {n.title?.trim() || 'Untitled note'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
