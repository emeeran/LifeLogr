/**
 * NoteTagPicker — filter / toggle / create the note's #tags.
 *
 * Note tags live in the text (AGENTS.md): toggling writes or removes a
 * `#token` in the body via the parent; this component only picks names.
 * A popover above the status bar.
 */
import { useMemo, useRef, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { useHotkey } from '../../composables/useHotkey'
import { useMounted } from '../../composables/useMounted'
import type { TagResponse } from '../../types'
import { cx } from '../../utils/cx'
import './NoteTagPicker.css'

export interface NoteTagPickerProps {
  allTags: TagResponse[]
  selected: Set<string>
  onToggle?: (name: string) => void
  onCreate?: (name: string) => void
  onClose?: () => void
}

export default function NoteTagPicker({
  allTags,
  selected,
  onToggle,
  onCreate,
  onClose,
}: NoteTagPickerProps) {
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useHotkey('escape', () => onClose?.(), { scope: 'modal', allowInInput: true })
  useMounted(() => input.current?.focus())

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? allTags.filter((t) => t.name.toLowerCase().includes(q)) : allTags
    // Tags already in the note first.
    return [...list].sort((a, b) => Number(selected.has(b.name)) - Number(selected.has(a.name)))
  }, [allTags, query, selected])

  const newName = query.trim().replace(/^#/, '')
  const canCreate =
    !!newName && !allTags.some((t) => t.name.toLowerCase() === newName.toLowerCase())

  function create() {
    if (!newName) return
    onCreate?.(newName)
    setQuery('')
  }
  function onEnter() {
    if (canCreate) return create()
    const first = filtered[0]
    if (first) onToggle?.(first.name)
  }

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={() => onClose?.()} />
      <div className="tag-picker pop" role="dialog" aria-label="Tags">
        <div className="border-b border-border p-1.5">
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter or create tag…"
            aria-label="Filter or create tag"
            className="tag-filter"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              onEnter()
            }}
          />
        </div>
        <div className="list custom-scrollbar">
          {filtered.map((t) => (
            <button
              key={t.id}
              className={cx('tag-item', { sel: selected.has(t.name) })}
              aria-pressed={selected.has(t.name)}
              onClick={() => onToggle?.(t.name)}
            >
              <span className="flex-1 truncate text-left">{`#${t.name}`}</span>
              {selected.has(t.name) && <Check size={11} />}
            </button>
          ))}
          {!filtered.length && !canCreate && (
            <div className="px-2 py-3 text-center text-[11px] text-text-muted">
              No matching tags
            </div>
          )}
        </div>
        {canCreate && (
          <button className="tag-create" onClick={create}>
            <Plus size={11} /> Create <span className="truncate font-medium">{`#${newName}`}</span>
          </button>
        )}
      </div>
    </>
  )
}
