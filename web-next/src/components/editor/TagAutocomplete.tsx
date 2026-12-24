import { cx } from '../../utils/cx'
import './TagAutocomplete.css'

export interface TagAutocompleteProps {
  rows: { id: number; name: string; create?: boolean }[]
  activeIndex: number
  coords: { x: number; y: number }
  /** 'tag' (#name) or 'note' ([[Title]] links in the notes editor). */
  kind?: 'tag' | 'note'
  onPick?: (name: string) => void
}

export default function TagAutocomplete({
  rows,
  activeIndex,
  coords,
  kind = 'tag',
  onPick,
}: TagAutocompleteProps) {
  const fmt = (name: string) => (kind === 'note' ? name : `#${name}`)
  // Keep the popover on-screen when the caret is near the right edge.
  const left = Math.max(8, Math.min(coords.x, window.innerWidth - 240))
  return (
    <div className="tag-ac" style={{ left, top: coords.y }}>
      {rows.map((r, i) => (
        <button
          key={r.id + ':' + r.name}
          className={cx('tag-ac-item', { active: i === activeIndex, create: r.create })}
          title={
            r.create
              ? kind === 'note'
                ? `Link to new note “${r.name}”`
                : `Create tag #${r.name}`
              : fmt(r.name)
          }
          // mousedown + preventDefault: the textarea keeps the focus and caret.
          onMouseDown={(e) => {
            e.preventDefault()
            onPick?.(r.name)
          }}
        >
          {r.create && <span className="tag-ac-plus">+</span>}
          <span className="truncate">
            {r.create && kind === 'note' ? `New note “${r.name}”` : fmt(r.name)}
          </span>
        </button>
      ))}
      {!rows.length && (
        <div className="tag-ac-empty">
          {kind === 'note' ? 'Type a note title…' : 'Type a tag name…'}
        </div>
      )}
    </div>
  )
}
