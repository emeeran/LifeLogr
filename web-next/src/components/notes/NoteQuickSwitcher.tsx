/**
 * NoteQuickSwitcher — Ctrl+P "jump to note" palette for the Notes view.
 * Empty query lists the most recently edited notes; typing ranks title-prefix
 * matches over title-contains over snippet matches. Enter on "Create" makes a
 * new note with that title.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { FileText, Plus, Search } from 'lucide-react'
import { useHotkey } from '../../composables/useHotkey'
import { useMounted } from '../../composables/useMounted'
import { useNextTick } from '../../composables/useNextTick'
import type { NoteListItem } from '../../types'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'
import { highlightParts, plainSnippet } from '../../utils/noteMarkdown'

export interface NoteQuickSwitcherProps {
  notes: NoteListItem[]
  folderNames: Map<number, string>
  onOpen?: (id: number) => void
  onCreate?: (title: string) => void
  onClose?: () => void
}

type Row = { kind: 'note'; note: NoteListItem } | { kind: 'create'; title: string }

const byRecent = (a: NoteListItem, b: NoteListItem) =>
  (b.updated_at ?? '').localeCompare(a.updated_at ?? '')

function buildRows(notes: NoteListItem[], query: string): Row[] {
  const raw = query.trim()
  const q = raw.toLowerCase()
  let picked: NoteListItem[]
  if (!q) {
    picked = [...notes].sort(byRecent).slice(0, 12)
  } else {
    const scored: { n: NoteListItem; s: number }[] = []
    for (const n of notes) {
      const t = (n.title ?? '').toLowerCase()
      const s = t.startsWith(q)
        ? 0
        : t.includes(q)
          ? 1
          : !n.is_encrypted && n.body_snippet.toLowerCase().includes(q)
            ? 2
            : -1
      if (s >= 0) scored.push({ n, s })
    }
    scored.sort((a, b) => a.s - b.s || byRecent(a.n, b.n))
    picked = scored.slice(0, 30).map((x) => x.n)
  }
  const out: Row[] = picked.map((note) => ({ kind: 'note', note }))
  if (raw && !notes.some((n) => (n.title ?? '').trim().toLowerCase() === q)) {
    out.push({ kind: 'create', title: raw })
  }
  return out
}

export default function NoteQuickSwitcher({
  notes,
  folderNames,
  onOpen,
  onCreate,
  onClose,
}: NoteQuickSwitcherProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const listEl = useRef<HTMLDivElement>(null)
  const nextTick = useNextTick()

  useHotkey('escape', () => onClose?.(), { scope: 'modal', allowInInput: true })
  useMounted(() => input.current?.focus())

  const rows = useMemo(() => buildRows(notes, query), [notes, query])

  function choose(row: Row | undefined) {
    if (!row) return
    if (row.kind === 'note') onOpen?.(row.note.id)
    else onCreate?.(row.title)
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = rows.length
      if (!n) return
      const next = (active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
      setActive(next)
      nextTick(() =>
        listEl.current
          ?.querySelector<HTMLElement>(`[data-row="${next}"]`)
          ?.scrollIntoView({ block: 'nearest' }),
      )
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(rows[active])
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[210] flex justify-center bg-black/40 pt-[12vh]"
      onClick={onSelf(() => onClose?.())}
    >
      <div
        className="flex h-fit max-h-[60vh] w-[min(560px,92vw)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
        role="dialog"
        aria-label="Go to note"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search size={15} className="text-text-muted" aria-hidden="true" />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            className="flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
            placeholder="Go to note…"
            aria-label="Go to note"
            role="combobox"
            aria-expanded="true"
            aria-controls="qs-list"
            aria-activedescendant={rows.length ? `qs-row-${active}` : undefined}
            onKeyDown={onKeyDown}
          />
          <kbd className="rounded border border-border px-1 text-[10px] text-text-muted">Esc</kbd>
        </div>
        <div
          id="qs-list"
          ref={listEl}
          className="custom-scrollbar overflow-y-auto p-1.5"
          role="listbox"
        >
          {!query.trim() && (
            <div className="px-2 pb-1 pt-0.5 text-[9px] font-bold uppercase tracking-wider text-text-muted">
              Recent
            </div>
          )}
          {rows.map((r, i) => (
            <button
              id={`qs-row-${i}`}
              key={r.kind === 'note' ? r.note.id : 'create'}
              data-row={i}
              role="option"
              aria-selected={i === active}
              className={cx(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left',
                i === active ? 'bg-accent/15' : 'hover:bg-surface-hover',
              )}
              onMouseMove={() => setActive(i)}
              onClick={() => choose(r)}
            >
              {r.kind === 'note' ? (
                <>
                  <FileText size={13} className="shrink-0 text-text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-text-primary">
                      {highlightParts(r.note.title?.trim() || 'Untitled', query).map((p, k) =>
                        p.hit ? (
                          <mark key={k} className="rounded-sm bg-accent/30 text-inherit">
                            {p.text}
                          </mark>
                        ) : (
                          p.text
                        ),
                      )}
                    </span>
                    {!r.note.is_encrypted && (
                      <span className="block truncate text-[11px] text-text-muted">
                        {plainSnippet(r.note.body_snippet, r.note.title)}
                      </span>
                    )}
                  </span>
                  {r.note.folder_id != null && (
                    <span className="shrink-0 text-[10px] text-text-muted">
                      {folderNames.get(r.note.folder_id)}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <Plus size={13} className="shrink-0 text-accent" />
                  <span className="truncate text-[13px] text-accent">{`Create “${r.title}”`}</span>
                </>
              )}
            </button>
          ))}
          {!rows.length && (
            <p className="px-2 py-4 text-center text-xs text-text-muted">No notes yet.</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
