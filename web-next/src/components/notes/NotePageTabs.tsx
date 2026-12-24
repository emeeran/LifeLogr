/**
 * NotePageTabs — the note's page tabs (EPIM-style leaves).
 *
 * Right-click or long-press (touch) opens Rename · Colour · Move left/right ·
 * Delete. Shortcuts: double-click rename, drag to reorder.
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
} from 'react'
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useLongPress } from '../../composables/useLongPress'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import { useStateRef } from '../../composables/useStateRef'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import type { NotePageResponse, NoteResponse } from '../../types'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import {
  COLOR_SWATCHES,
  colorPatchValue,
  noteColorValue,
  pageTint,
} from '../../utils/noteColors'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu'
import './NotePageTabs.css'

export interface NotePageTabsProps {
  note: NoteResponse
  activePageId: number | null
  onSelect?: (id: number | null) => void
  onAdd?: () => void
  onRemove?: (id: number) => void
  onRenamed?: (id: number, title: string) => void
}

const TAB_TITLE =
  'Click to open · double-click to rename · right-click for more · drag to reorder'
const tabColour = (value: string) => ({ '--ptab-color': value }) as CSSProperties

function reorder(ids: number[]) {
  useNotesStore
    .getState()
    .reorderPages(ids.map((id, i) => ({ id, sort_order: i })))
    .catch(() => {
      /* the store already toasted the failure */
    })
}

export default function NotePageTabs({
  note,
  activePageId,
  onSelect,
  onAdd,
  onRemove,
  onRenamed,
}: NotePageTabsProps) {
  // Colour labels as bands (Settings → Appearance): every leaf gets a tinted
  // band, and the Main tab carries the note's own colour (else its notebook's).
  const { band } = useNoteColourStyle()
  const folderColor = useNotesStore((s) => s.folders.find((f) => f.id === note.folder_id)?.color)
  const mainTint = noteColorValue(note.color) ?? noteColorValue(folderColor)

  // ── Inline rename ──────────────────────────────────────────────────────────
  // The id as a ref: Enter commits, then the vanishing input may blur.
  const [editingPageId, setEditingPageId, editingPageIdRef] = useStateRef<number | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const renameInput = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (editingPageId === null) return
    renameInput.current?.focus()
    renameInput.current?.select()
  }, [editingPageId])
  function startRename(p: NotePageResponse) {
    setEditingPageId(p.id)
    setEditingTitle(p.title ?? '')
  }
  async function commitRename() {
    const id = editingPageIdRef.current
    setEditingPageId(null)
    if (id == null || editingTitle.trim() === '') return
    try {
      await useNotesStore.getState().updatePage(id, { title: editingTitle })
      onRenamed?.(id, editingTitle)
    } catch {
      /* the store already toasted the failure */
    }
  }

  // ── Reorder ────────────────────────────────────────────────────────────────
  const dragPageId = useRef<number | null>(null)
  function onDragStart(e: DragEvent, id: number) {
    dragPageId.current = id
    e.dataTransfer.effectAllowed = 'move'
  }
  function onDrop(e: DragEvent, targetId: number) {
    e.preventDefault()
    const fromId = dragPageId.current
    dragPageId.current = null
    if (fromId == null || fromId === targetId) return
    const ids = note.pages.map((p) => p.id)
    const from = ids.indexOf(fromId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    const [moved] = ids.splice(from, 1)
    ids.splice(to, 0, moved)
    reorder(ids)
  }
  function shift(id: number, delta: -1 | 1) {
    const ids = note.pages.map((p) => p.id)
    const i = ids.indexOf(id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    reorder(ids)
  }

  // ── Action menu (right-click / long-press) ─────────────────────────────────
  const [menu, setMenu] = useState<{ page: NotePageResponse; x: number; y: number } | null>(null)
  function menuItems(page: NotePageResponse): ActionMenuItem[] {
    const idx = note.pages.findIndex((p) => p.id === page.id)
    return [
      { id: 'rename', label: 'Rename', icon: Pencil },
      {
        id: 'color',
        label: 'Tab colour',
        swatches: [...COLOR_SWATCHES],
        swatchValue: noteColorValue(page.color) ?? '',
      },
      { id: 'left', label: 'Move left', icon: ArrowLeft, disabled: idx <= 0 },
      {
        id: 'right',
        label: 'Move right',
        icon: ArrowRight,
        disabled: idx < 0 || idx >= note.pages.length - 1,
      },
      { id: 'delete', label: 'Delete page', icon: Trash2, danger: true },
    ]
  }
  async function onMenuSelect(id: string) {
    const page = menu?.page
    setMenu(null)
    if (!page) return
    if (id === 'rename') return startRename(page)
    if (id === 'left') return shift(page.id, -1)
    if (id === 'right') return shift(page.id, 1)
    if (id === 'delete') return onRemove?.(page.id)
    if (id.startsWith('color:')) {
      try {
        await useNotesStore.getState().updatePage(page.id, { color: colorPatchValue(id.slice(6)) })
      } catch (e) {
        useToastStore.getState().error(`Couldn't set tab colour: ${errorMessage(e)}`)
      }
    }
  }

  // One long-press tracker for all tabs (the pressed page is captured on pointerdown).
  const pressedPage = useRef<NotePageResponse | null>(null)
  const { handlers, consumeClick } = useLongPress((x, y) => {
    if (pressedPage.current) setMenu({ page: pressedPage.current, x, y })
  })
  function onTabClick(p: NotePageResponse, e: MouseEvent) {
    if (consumeClick(e)) return
    onSelect?.(p.id)
  }

  return (
    <div className={cx('page-tabs', { band })} role="tablist" aria-label="Pages">
      <button
        className={cx('ptab', { active: activePageId === null, tinted: band && !!mainTint })}
        role="tab"
        aria-selected={activePageId === null}
        style={band && mainTint ? tabColour(mainTint) : undefined}
        title="Main page"
        onClick={() => onSelect?.(null)}
      >
        <span className="truncate">{note.title?.trim() || 'Main'}</span>
      </button>
      {note.pages.map((p) => (
        <div
          key={p.id}
          className={cx('ptab', { active: activePageId === p.id, tinted: band })}
          role="tab"
          aria-selected={activePageId === p.id}
          tabIndex={0}
          style={tabColour(pageTint(p))}
          draggable={editingPageId !== p.id}
          title={TAB_TITLE}
          onClick={(e) => onTabClick(p, e)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.target === e.currentTarget) onSelect?.(p.id)
          }}
          onDoubleClick={() => startRename(p)}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ page: p, x: e.clientX, y: e.clientY })
          }}
          onPointerDown={(e) => {
            pressedPage.current = p
            handlers.onPointerDown(e)
          }}
          onPointerMove={handlers.onPointerMove}
          onPointerUp={handlers.onPointerUp}
          onPointerCancel={handlers.onPointerCancel}
          onPointerLeave={handlers.onPointerLeave}
          onDragStart={(e) => onDragStart(e, p.id)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => onDrop(e, p.id)}
        >
          {editingPageId === p.id ? (
            <input
              ref={renameInput}
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              className="rename-input"
              aria-label="Page title"
              onClick={(e) => e.stopPropagation()}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void commitRename()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setEditingPageId(null)
                }
              }}
            />
          ) : (
            <>
              {!band && <span className="ptab-dot" style={{ background: pageTint(p) }} />}
              <span className="truncate">{p.title?.trim() || 'Untitled'}</span>
              <button
                className="ptab-x"
                title="Delete page"
                aria-label="Delete page"
                onClick={(e) => {
                  e.stopPropagation()
                  onRemove?.(p.id)
                }}
              >
                <X size={11} />
              </button>
            </>
          )}
        </div>
      ))}
      <button
        className="ptab ptab-add"
        title={note.is_encrypted ? 'Unlock the note to add pages' : 'Add page'}
        aria-label="Add page"
        disabled={note.is_encrypted}
        onClick={() => onAdd?.()}
      >
        <Plus size={13} />
      </button>
      {menu && (
        <ActionMenu
          items={menuItems(menu.page)}
          x={menu.x}
          y={menu.y}
          title={menu.page.title?.trim() || 'Untitled page'}
          onSelect={onMenuSelect}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
