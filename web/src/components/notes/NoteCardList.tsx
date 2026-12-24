/**
 * NoteCardList — virtualized note rows with a preview: title, snippet, date,
 * tags, colour, pin/lock. The rail's List mode. Search hits are highlighted.
 *
 * Secondary actions: right-click or long-press (touch) calls `onMenu`.
 */
import { useRef, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Lock, Pin } from 'lucide-react'
import { useLongPress } from '../../composables/useLongPress'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import type { NoteListItem } from '../../types'
import { cx } from '../../utils/cx'
import { noteColorValue } from '../../utils/noteColors'
import { highlightParts, plainSnippet, shortDate } from '../../utils/noteMarkdown'
import './NoteCardList.css'

export interface NoteCardListProps {
  notes: NoteListItem[]
  activeId?: number | null
  query?: string
  /** Notebook name per id, shown on each row when listing across notebooks. */
  folderNames?: Map<number, string> | null
  /** Fallback tint from the note's notebook. */
  folderColor?: (folderId: number | null) => string | null
  onOpen?: (id: number) => void
  onMenu?: (note: NoteListItem, x: number, y: number) => void
}

const ROW_HEIGHT = 66

function snippet(n: NoteListItem): string {
  if (n.is_encrypted) return 'Encrypted'
  return plainSnippet(n.body_snippet, n.title) || 'No content'
}

function Highlighted({ text, query }: { text: string; query: string }) {
  return highlightParts(text, query).map((p, i) =>
    p.hit ? <mark key={i}>{p.text}</mark> : p.text,
  )
}

export default function NoteCardList({
  notes,
  activeId = null,
  query = '',
  folderNames = null,
  folderColor,
  onOpen,
  onMenu,
}: NoteCardListProps) {
  const scrollEl = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: notes.length,
    getScrollElement: () => scrollEl.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })

  // Band mode (Settings → Appearance) tints the whole card.
  const { band } = useNoteColourStyle()

  function meta(n: NoteListItem): string {
    const parts = [shortDate(n.updated_at)]
    const folder = n.folder_id != null ? folderNames?.get(n.folder_id) : null
    if (folder) parts.push(folder)
    return parts.filter(Boolean).join(' · ')
  }

  const pressed = useRef<NoteListItem | null>(null)
  const { handlers, consumeClick } = useLongPress((x, y) => {
    if (pressed.current) onMenu?.(pressed.current, x, y)
  })
  function onClick(n: NoteListItem, e: MouseEvent) {
    if (consumeClick(e)) return
    onOpen?.(n.id)
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = Array.from(scrollEl.current?.querySelectorAll<HTMLElement>('.note-card') ?? [])
    const i = rows.indexOf(document.activeElement as HTMLElement)
    const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) {
      e.preventDefault()
      next.focus()
    }
  }

  return (
    <div
      ref={scrollEl}
      className="note-card-list custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1"
      role="listbox"
      aria-label="Notes"
      onKeyDown={onKeyDown}
    >
      <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
        {virtualizer.getVirtualItems().map((vr) => {
          const n = notes[vr.index]
          const tint = noteColorValue(n.color) ?? folderColor?.(n.folder_id) ?? null
          return (
            <div
              key={n.id}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${ROW_HEIGHT}px`,
                transform: `translateY(${vr.start}px)`,
                paddingBottom: '2px',
              }}
            >
              <button
                className={cx('note-card', { active: n.id === activeId, banded: band && !!tint })}
                role="option"
                aria-selected={n.id === activeId}
                style={tint ? ({ '--card-tint': tint } as CSSProperties) : undefined}
                onClick={(e) => onClick(n, e)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  onMenu?.(n, e.clientX, e.clientY)
                }}
                onPointerDown={(e) => {
                  pressed.current = n
                  handlers.onPointerDown(e)
                }}
                onPointerMove={handlers.onPointerMove}
                onPointerUp={handlers.onPointerUp}
                onPointerCancel={handlers.onPointerCancel}
                onPointerLeave={handlers.onPointerLeave}
              >
                <span className="row1">
                  {n.is_pinned && (
                    <Pin size={10} className="shrink-0 text-accent" aria-label="Pinned" />
                  )}
                  <span className="title">
                    <Highlighted text={n.title?.trim() || 'Untitled'} query={query} />
                  </span>
                  {n.is_encrypted && (
                    <Lock size={10} className="shrink-0 text-text-muted" aria-label="Encrypted" />
                  )}
                  <span className="date">{meta(n)}</span>
                </span>
                <span className="snippet">
                  <Highlighted text={snippet(n)} query={query} />
                </span>
                {n.tags.length > 0 && (
                  <span className="tags">
                    {n.tags.slice(0, 3).map((t) => (
                      <span key={t.id} className="tag">{`#${t.name}`}</span>
                    ))}
                    {n.tags.length > 3 && <span className="tag">{`+${n.tags.length - 3}`}</span>}
                  </span>
                )}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
