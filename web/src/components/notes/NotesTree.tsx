/**
 * NotesTree — the rail's tree body: notebooks expand to reveal their notes as
 * indented leaves. Virtualized, keyboard-navigable, and the owner of the tree's
 * drag & drop. What to show (`rows`) and the inline inputs' state come from
 * NotesView, so they survive a trip to List mode.
 */
import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Check,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Inbox,
  Lock,
  MoreHorizontal,
  Pin,
  X,
} from 'lucide-react'
import { useUnmounted } from '../../composables/useMounted'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import {
  computeReorder,
  resolveDrop,
  type DropTarget,
  type TreeDragItem,
} from '../../composables/useNotesTreeDrag'
import { useStateRef } from '../../composables/useStateRef'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import type { NoteListItem } from '../../types'
import { cx } from '../../utils/cx'
import { noteColorLabel, noteColorValue } from '../../utils/noteColors'
import { leafLabel, type NotesModel, type TreeItem } from './notesTree'
import './NotesTree.css'

/** State and handlers of one inline text input. */
export interface InlineInput {
  value: string
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  inputRef: RefObject<HTMLInputElement | null>
}

export interface NotesTreeProps {
  rows: TreeItem[]
  model: NotesModel
  expanded: ReadonlySet<string>
  /** Tint of a notebook row (null = none). */
  folderTint: (folderId: number | null | undefined) => string | null
  newFolder: InlineInput
  rename: InlineInput & { noteId: number | null }
  onToggle: (key: string) => void
  /** Spring a collapsed notebook open (hovering it during a drag). */
  onExpand: (key: string) => void
  onOpenNote: (id: number) => void
  onRenameNote: (note: NoteListItem) => void
  onNewNote: () => void
  onNewFolder: () => void
  onFolderMenu: (folderId: number, x: number, y: number) => void
  onNoteMenu: (note: NoteListItem, x: number, y: number) => void
}

const EXPAND_HOVER_MS = 600
const ICONS = { inbox: Inbox, folderopen: FolderOpen, folder: Folder, file: FileText }

/** Depth-based left indent for nested rows. */
const rowIndent = (depth = 0) => ({ paddingLeft: `${6 + depth * 12}px` })
const bandStyle = (tint: string) => ({ '--band': tint }) as CSSProperties

/** Add the colour name to a row's accessible name — colour is never the only
 *  signal (the shape/tooltip carries it too). */
function withColour(base: string, tint: string | null): string {
  const label = noteColorLabel(tint)
  return label ? `${base} (${label})` : base
}

/** Which third of the row the pointer is in. */
function pointerRowZone(e: DragEvent): 'top' | 'middle' | 'bottom' {
  const rect = e.currentTarget.getBoundingClientRect()
  const y = e.clientY - rect.top
  if (y < rect.height / 3) return 'top'
  if (y > (2 * rect.height) / 3) return 'bottom'
  return 'middle'
}

/** Where a `tree-row` may accept a drop (null = not a drop target). */
function rowTarget(row: TreeItem): DropTarget | null {
  if (row.folderId != null) return { kind: 'folder', id: row.folderId }
  if (row.key === 'unfiled') return { kind: 'unfiled' }
  return null
}

function sameTarget(a: DropTarget | null, b: DropTarget | null): boolean {
  if (!a || !b) return a === b
  if (a.kind !== b.kind) return false
  return a.kind !== 'folder' || b.kind !== 'folder' || a.id === b.id
}

/** Below the button that opened it. */
function menuAnchor(e: MouseEvent): [x: number, y: number] {
  const r = e.currentTarget.getBoundingClientRect()
  return [r.left, r.bottom + 2]
}

export default function NotesTree({
  rows,
  model,
  expanded,
  folderTint,
  newFolder,
  rename,
  onToggle,
  onExpand,
  onOpenNote,
  onRenameNote,
  onNewNote,
  onNewFolder,
  onFolderMenu,
  onNoteMenu,
}: NotesTreeProps) {
  const currentId = useNotesStore((s) => s.currentNote?.id)
  const currentFolderId = useNotesStore((s) => s.currentNote?.folder_id)
  // Colour labels drawn as dots/stripes (default) or as bands behind names.
  const { band } = useNoteColourStyle()
  const { sectionNoteIds, siblingFolderIds, folderParent } = model

  const scrollEl = useRef<HTMLDivElement>(null)
  const rowKind = (i: number) => rows[i]?.kind
  // The kind is part of the key: a row can change kind (so height) without the
  // count changing, and that must re-measure.
  const getItemKey = useCallback((i: number) => `${i}:${rows[i]?.kind}`, [rows])
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scrollEl.current,
    estimateSize: (i) => (rowKind(i) === 'leaf' ? 24 : rowKind(i) === 'newfolder' ? 34 : 26),
    overscan: 10,
    getItemKey,
  })

  /** A note's own colour, falling back to its notebook's. */
  const noteTint = (note: NoteListItem) => noteColorValue(note.color) ?? folderTint(note.folder_id)

  // ── Drag & drop ────────────────────────────────────────────────────────────
  // The rail is virtualized, so a drop target is identified by the row's model
  // (TreeItem), never by DOM index. The dragged item is kept here because
  // dataTransfer cannot be read during dragover.
  const dragging = useRef<TreeDragItem | null>(null)
  const [dropTarget, setDropTarget, dropTargetRef] = useStateRef<DropTarget | null>(null)
  const [dropBusy, setDropBusy] = useState(false)

  const expandTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const expandPending = useRef<string | null>(null)
  /** Expand a collapsed notebook after a short hover during a drag. */
  function scheduleExpand(key: string | null) {
    if (key === expandPending.current) return
    clearTimeout(expandTimer.current)
    expandPending.current = key
    if (!key) return
    expandTimer.current = setTimeout(() => {
      expandPending.current = null
      onExpand(key)
    }, EXPAND_HOVER_MS)
  }
  useUnmounted(() => clearTimeout(expandTimer.current))

  function startRowDrag(e: DragEvent, item: TreeDragItem) {
    dragging.current = item
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('application/x-lifelogr-tree', JSON.stringify(item))
    // Plain-text fallback keeps the drag recognisable to the OS/other targets.
    e.dataTransfer.setData('text/plain', `${item.kind}:${item.id}`)
  }
  function endRowDrag() {
    dragging.current = null
    setDropTarget(null)
    scheduleExpand(null)
  }

  /** Drop target on a note leaf: the middle third nests under that note (this
   *  works cross-section too — the child inherits the parent's notebook); the
   *  top/bottom edges are insertion points (DND-3) within the dragged note's
   *  own section. */
  function noteRowTarget(row: TreeItem, e: DragEvent): DropTarget | null {
    const drag = dragging.current
    if (drag?.kind !== 'note' || !row.note || row.sectionKey == null) return null
    const zone = pointerRowZone(e)
    if (drag.id !== row.note.id && zone === 'middle') return { kind: 'note', id: row.note.id }
    const section = sectionNoteIds(row.sectionKey)
    if (!section.includes(drag.id)) return null // cross-section: keep existing gestures
    const beforeId =
      zone === 'top' ? row.note.id : (section[section.indexOf(row.note.id) + 1] ?? null)
    return { kind: 'note-insert', sectionKey: row.sectionKey, beforeId }
  }

  /** Drop target for a notebook row: sibling reorder edges, else move-into. */
  function folderRowTarget(row: TreeItem, e: DragEvent): DropTarget | null {
    const base = rowTarget(row)
    const drag = dragging.current
    if (base?.kind !== 'folder' || drag?.kind !== 'folder' || drag.id === base.id) return base
    const parentId = folderParent(base.id)
    if (folderParent(drag.id) !== parentId) return base // not siblings: move-into only
    const siblings = siblingFolderIds(parentId)
    const idx = siblings.indexOf(base.id)
    const beforeId =
      pointerRowZone(e) === 'top' ? base.id : idx >= 0 ? (siblings[idx + 1] ?? null) : null
    return { kind: 'folder-insert', parentId, beforeId }
  }

  /** Where the insertion line renders for this row, if it is the active target. */
  function dropLine(row: TreeItem): 'above' | 'below' | null {
    const t = dropTarget
    if (t?.kind === 'note-insert' && row.note) {
      if (t.beforeId === row.note.id) return 'above'
      return t.beforeId == null &&
        t.sectionKey === row.sectionKey &&
        sectionNoteIds(t.sectionKey).at(-1) === row.note.id
        ? 'below'
        : null
    }
    if (t?.kind === 'folder-insert' && row.folderId != null) {
      if (t.beforeId === row.folderId) return 'above'
      return t.beforeId == null &&
        folderParent(row.folderId) === t.parentId &&
        siblingFolderIds(t.parentId).at(-1) === row.folderId
        ? 'below'
        : null
    }
    return null
  }

  function markDrop(e: DragEvent, target: DropTarget | null) {
    const drag = dragging.current
    if (!target || !drag) return
    // Cannot drop on itself.
    if (drag.kind === 'folder' && target.kind === 'folder' && drag.id === target.id) return
    // No insertion line directly above the row being dragged.
    if (target.kind === 'note-insert' && drag.kind === 'note' && target.beforeId === drag.id) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropTarget(target)
    // Hovering a collapsed notebook springs it open, so a nested target is
    // reachable without dropping first.
    const key = target.kind === 'folder' ? String(target.id) : null
    scheduleExpand(key && !expanded.has(key) ? key : null)
  }

  /** Clear the highlight only when the pointer actually leaves the row. */
  function clearDropIfLeft(e: DragEvent) {
    const next = e.relatedTarget as Node | null
    if (next && e.currentTarget.contains(next)) return
    setDropTarget(null)
  }

  async function applyDrop(e: DragEvent, target: DropTarget | null) {
    e.preventDefault()
    e.stopPropagation()
    const item = dragging.current
    endRowDrag()
    if (!item || !target) return

    const store = useNotesStore.getState()
    const toast = useToastStore.getState()
    setDropBusy(true)
    try {
      // Between-row reorder (DND-3): plan against the section's current order,
      // then send one batch. null plan = the drop changed nothing.
      if (target.kind === 'note-insert' || target.kind === 'folder-insert') {
        const section =
          target.kind === 'note-insert'
            ? sectionNoteIds(target.sectionKey)
            : siblingFolderIds(target.parentId)
        const plan = computeReorder(section, item.id, target.beforeId)
        if (!plan) {
          toast.info('Already in this position')
          return
        }
        await (target.kind === 'note-insert'
          ? store.reorderNotes(plan)
          : store.reorderFolders(plan))
        return
      }

      const note = item.kind === 'note' ? store.notes.find((n) => n.id === item.id) : null
      const decision = resolveDrop(item, target, {
        noteFolder: note?.folder_id ?? null,
        folders: store.folders,
        notes: store.notes.map((n) => ({ id: n.id, parent_id: n.parent_note_id ?? null })),
      })
      switch (decision.action) {
        case 'noop':
          if (decision.reason) toast.info(decision.reason)
          break
        case 'cycle':
          toast.error(decision.reason)
          break
        case 'note-to-folder':
          // Moving notebooks detaches the note from its parent (the parent stays
          // behind; the backend enforces the same rule).
          await store.updateNote(decision.noteId, {
            folder_id: decision.folderId,
            clear_parent_note: true,
          })
          break
        case 'note-to-unfiled':
          await store.updateNote(decision.noteId, {
            folder_id: null,
            clear_folder: true,
            clear_parent_note: true,
          })
          break
        case 'note-to-note':
          await store.updateNote(decision.noteId, { parent_note_id: decision.parentId })
          break
        case 'folder-to-parent':
          await store.updateFolder(decision.folderId, { parent_id: decision.parentId })
          break
        case 'folder-to-root':
          await store.updateFolder(decision.folderId, { clear_parent: true })
      }
    } catch {
      /* the store already toasted the failure; nothing moved */
    } finally {
      setDropBusy(false)
    }
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────
  /** ↑/↓ move between rows, →/← expand/collapse the focused group, Enter/Space
   *  activates (native button). */
  function onTreeKeyDown(e: KeyboardEvent<HTMLElement>) {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = Array.from(
        e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'),
      )
      const idx = item ? items.indexOf(item) : -1
      const next = items[idx + (e.key === 'ArrowDown' ? 1 : -1)]
      if (next) {
        e.preventDefault()
        next.focus()
      }
      return
    }
    const key = item?.dataset.treeKey
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && key) {
      e.preventDefault()
      if ((e.key === 'ArrowRight') !== expanded.has(key)) onToggle(key)
    }
  }

  // ── Rows ───────────────────────────────────────────────────────────────────
  function renderGroup(row: TreeItem) {
    const { folderId } = row
    const tint = folderTint(folderId)
    const Icon = ICONS[row.icon ?? 'file']
    return (
      <div
        className={cx('group flex items-center gap-0.5 rounded', {
          'drop-into': dropTarget && sameTarget(dropTarget, rowTarget(row)),
          'drop-line-above': dropLine(row) === 'above',
          'drop-line-below': dropLine(row) === 'below',
        })}
        style={rowIndent(row.depth)}
        onContextMenu={(e) => {
          if (folderId == null) return
          e.preventDefault()
          onFolderMenu(folderId, e.clientX, e.clientY)
        }}
        onDragOver={(e) => markDrop(e, folderRowTarget(row, e))}
        onDrop={(e) => applyDrop(e, folderRowTarget(row, e))}
        onDragLeave={clearDropIfLeft}
      >
        <button
          className={cx('tree-row flex-1', { banded: band && !!tint })}
          style={band && tint ? bandStyle(tint) : undefined}
          role="treeitem"
          data-tree-key={row.key}
          draggable={folderId != null}
          onDragStart={(e) => {
            if (folderId != null) startRowDrag(e, { kind: 'folder', id: folderId })
          }}
          onDragEnd={endRowDrag}
          aria-expanded={row.expanded}
          aria-selected={currentFolderId === folderId}
          aria-level={(row.depth ?? 0) + 1}
          aria-label={withColour(row.label!, tint)}
          onClick={() => onToggle(row.key!)}
        >
          {!band && tint && (
            <span className="folder-stripe" style={{ background: tint }} aria-hidden="true" />
          )}
          <ChevronRight size={13} className={cx('chevron shrink-0', { open: row.expanded })} />
          <Icon size={12} />
          <span className="flex-1 truncate text-left">{row.label}</span>
          <span className="count">{row.count}</span>
        </button>
        {folderId != null && (
          <button
            className="row-more"
            title="Notebook actions"
            aria-label="Notebook actions"
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation()
              onFolderMenu(folderId, ...menuAnchor(e))
            }}
          >
            <MoreHorizontal size={13} />
          </button>
        )}
      </div>
    )
  }

  /** Note leaf: click to open · double-click to rename · hover for the menu. */
  function renderLeaf(row: TreeItem, note: NoteListItem) {
    const tint = noteTint(note)
    return (
      <div
        className={cx('note-leaf group', {
          active: currentId === note.id,
          'drop-line-above': dropLine(row) === 'above',
          'drop-line-below': dropLine(row) === 'below',
          'drop-into': dropTarget?.kind === 'note' && dropTarget.id === note.id,
          banded: band && !!tint,
        })}
        style={{ ...rowIndent(row.depth), ...(band && tint ? bandStyle(tint) : undefined) }}
        onContextMenu={(e) => {
          e.preventDefault()
          onNoteMenu(note, e.clientX, e.clientY)
        }}
        onDragOver={(e) => markDrop(e, noteRowTarget(row, e))}
        onDrop={(e) => applyDrop(e, dropTargetRef.current)}
        onDragLeave={clearDropIfLeft}
      >
        {rename.noteId === note.id ? (
          <input
            ref={rename.inputRef}
            value={rename.value}
            onChange={(e) => rename.onChange(e.target.value)}
            className="rename-note-input"
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== 'Escape') return
              e.preventDefault()
              if (e.key === 'Enter') rename.onCommit()
              else rename.onCancel()
            }}
            onBlur={rename.onCommit}
          />
        ) : (
          <>
            <button
              className="note-leaf-main"
              role="treeitem"
              draggable="true"
              onDragStart={(e) => startRowDrag(e, { kind: 'note', id: note.id })}
              onDragEnd={endRowDrag}
              aria-selected={currentId === note.id}
              aria-level={(row.depth ?? 0) + 1}
              title={leafLabel(note)}
              aria-label={withColour(leafLabel(note), tint)}
              onClick={() => onOpenNote(note.id)}
              onDoubleClick={() => onRenameNote(note)}
            >
              {!band && tint && (
                <span className="note-dot" style={{ background: tint }} aria-hidden="true" />
              )}
              <FileText
                size={12}
                className={cx('shrink-0', note.is_pinned ? 'text-accent' : 'text-text-muted')}
              />
              <span className="flex-1 truncate">{leafLabel(note)}</span>
              {note.is_pinned && <Pin size={9} className="shrink-0 text-accent" />}
              {note.is_encrypted && <Lock size={9} className="shrink-0 text-text-muted" />}
            </button>
            <button
              className="note-leaf-action"
              title="Note actions"
              aria-label="Note actions"
              aria-haspopup="menu"
              onClick={(e) => {
                e.stopPropagation()
                onNoteMenu(note, ...menuAnchor(e))
              }}
            >
              <MoreHorizontal size={12} />
            </button>
          </>
        )}
      </div>
    )
  }

  function renderRow(row: TreeItem) {
    switch (row.kind) {
      case 'header':
        return (
          <div className="px-1 pb-1">
            <span className="text-[9px] font-bold uppercase tracking-wider text-text-muted">
              {row.text}
            </span>
          </div>
        )
      case 'tree-row':
        return renderGroup(row)
      case 'section':
        return (
          <div
            className={cx('flex items-center justify-between px-1 pb-1 pt-3', {
              'drop-into': dropTarget?.kind === 'root',
            })}
            onDragOver={(e) => markDrop(e, { kind: 'root' })}
            onDrop={(e) => applyDrop(e, { kind: 'root' })}
            onDragLeave={clearDropIfLeft}
          >
            <span className="text-[9px] font-bold uppercase tracking-wider text-text-muted">
              Notebooks
            </span>
            <button
              onClick={onNewFolder}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-surface-hover hover:text-accent"
              title="New notebook"
              aria-label="New notebook"
            >
              <FolderPlus size={12} />
            </button>
          </div>
        )
      case 'newfolder':
        return (
          <div className="flex items-center gap-1 px-1 pb-1" style={rowIndent(row.depth)}>
            <input
              ref={newFolder.inputRef}
              value={newFolder.value}
              onChange={(e) => newFolder.onChange(e.target.value)}
              placeholder="Notebook name…"
              className="flex-1 rounded border border-border bg-surface-hover px-2 py-1 text-[11px] text-text-primary outline-none focus:border-accent"
              onKeyDown={(e) => {
                if (e.key === 'Enter') newFolder.onCommit()
                else if (e.key === 'Escape') newFolder.onCancel()
              }}
            />
            <button
              onClick={newFolder.onCommit}
              className="rounded bg-accent p-1 text-white transition-colors hover:bg-accent/90"
              title="Create"
              aria-label="Create notebook"
            >
              <Check size={11} />
            </button>
            <button
              onClick={newFolder.onCancel}
              className="rounded p-1 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
              title="Cancel"
              aria-label="Cancel creating notebook"
            >
              <X size={11} />
            </button>
          </div>
        )
      case 'empty':
        return (
          <div
            className="px-2 py-1.5 text-[10px] italic text-text-muted"
            style={rowIndent(row.depth)}
          >
            {row.text}
          </div>
        )
      case 'empty-folder':
        return (
          <div
            className="px-2 py-1.5 text-[10px] italic text-text-muted"
            style={rowIndent(row.depth)}
          >
            Empty —{' '}
            <button className="text-accent hover:underline" onClick={onNewNote}>
              add a note
            </button>
          </div>
        )
      case 'leaf':
        return row.note && renderLeaf(row, row.note)
    }
  }

  return (
    <div
      ref={scrollEl}
      role="tree"
      aria-label="Notebooks and notes"
      aria-busy={dropBusy}
      className="notes-tree custom-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5 py-2"
      onKeyDown={onTreeKeyDown}
    >
      <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>
        {virtualizer.getVirtualItems().map((vr) => (
          <div
            key={String(vr.key)}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vr.start}px)`,
            }}
          >
            {renderRow(rows[vr.index])}
          </div>
        ))}
      </div>
    </div>
  )
}
