import { useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { useTagsStore } from '../../stores/tags'
import { cx } from '../../utils/cx'

export interface EntryTagRowProps {
  tagIds: number[]
  query: string
  onUpdateQuery: (query: string) => void
  /** Attach a tag by name, creating it if needed; resolves false if it was not
   *  added. A successful add also clears `query`. */
  onAdd: (name: string) => Promise<boolean>
  onRemove: (id: number) => void
}

/** Tags, pinned at the bottom of the entry: the chip row IS the tag editor
 *  (explicit tags — a #token in the body is plain text). */
export default function EntryTagRow({
  tagIds,
  query,
  onUpdateQuery,
  onAdd,
  onRemove,
}: EntryTagRowProps) {
  const tags = useTagsStore((s) => s.tags)
  const [menuActive, setMenuActive] = useState(false)
  const [menuIndex, setMenuIndex] = useState(0)

  const chips = tagIds.flatMap((id) => tags.find((t) => t.id === id) ?? [])
  // Existing tags matching the query, minus already-chosen ones.
  const q = query.trim().toLowerCase()
  const rows = tags
    .filter((t) => !tagIds.includes(t.id))
    .filter((t) => !q || t.name.toLowerCase().includes(q))
    .slice(0, 6)

  async function add(name: string) {
    if (!(await onAdd(name))) return
    setMenuActive(false)
    setMenuIndex(0)
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && rows.length) {
      e.preventDefault()
      void add(rows[menuIndex]?.name ?? query)
    } else if (e.key === 'Escape') {
      setMenuActive(false)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setMenuIndex(Math.min(menuIndex + 1, rows.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setMenuIndex(Math.max(menuIndex - 1, 0))
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 border-t border-border">
      {chips.map((t) => (
        <span
          key={t.id}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-accent/15 text-accent"
        >
          {`#${t.name}`}
          <button
            className="hover:text-text-primary cursor-pointer"
            aria-label={`Remove tag ${t.name}`}
            title="Remove tag"
            onClick={() => onRemove(t.id)}
          >
            <X size={10} />
          </button>
        </span>
      ))}
      <div className="relative inline-flex items-center">
        <input
          value={query}
          className="w-24 px-2 py-0.5 rounded-full text-[11px] bg-surface-hover text-text-primary placeholder:text-text-muted/70 outline-none focus:ring-1 focus:ring-accent/50"
          placeholder="+ tag"
          aria-label="Add tag"
          onFocus={() => {
            setMenuActive(true)
            setMenuIndex(0)
          }}
          onBlur={() => setMenuActive(false)}
          onChange={(e) => {
            onUpdateQuery(e.target.value)
            setMenuIndex(0)
          }}
          onKeyDown={onKeydown}
        />
        {menuActive && rows.length > 0 && (
          <div
            className="absolute bottom-full left-0 mb-1 bg-surface border border-border rounded-lg shadow-xl p-1 z-50 min-w-40"
            role="listbox"
            aria-label="Tag suggestions"
          >
            {rows.map((row, i) => (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={i === menuIndex}
                className={cx(
                  'block w-full text-left px-2 py-1 rounded text-[11px] cursor-pointer transition-colors',
                  i === menuIndex
                    ? 'bg-accent/15 text-accent'
                    : 'text-text-secondary hover:bg-surface-hover',
                )}
                onMouseDown={(e) => {
                  e.preventDefault()
                  void add(row.name)
                }}
                onMouseMove={() => setMenuIndex(i)}
              >
                #{row.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
