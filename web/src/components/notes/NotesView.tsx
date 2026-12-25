/**
 * NotesView — 2-pane notebook workspace (EPIM-style tree | editor).
 *
 * The folder rail IS the tree: notebooks expand to reveal their notes as
 * indented leaves (pinned first). "All Notes" / "Unfiled" are virtual nodes
 * that expand the same way. Selecting a leaf opens it in the editor on the
 * right. Search collapses the tree into a flat results list.
 */
import { useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import {
  ExternalLink,
  FilePlus2,
  FolderInput,
  FolderPlus,
  ListTree,
  NotebookPen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Rows3,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { notesApi } from '../../api/notes'
import { tagsApi } from '../../api/tags'
import { useHotkey } from '../../composables/useHotkey'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useMounted, useUnmounted } from '../../composables/useMounted'
import { useNextTick } from '../../composables/useNextTick'
import { isDescendant } from '../../composables/useNotesTreeDrag'
import { useStableCallback } from '../../composables/useStableCallback'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type { NoteListItem, TagResponse } from '../../types'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import { pickFile } from '../../utils/fileDialog'
import { flattenFolderTree } from '../../utils/folderTree'
import { COLOR_SWATCHES, colorPatchValue, noteColorValue } from '../../utils/noteColors'
import { sortNotes, type NoteSort } from '../../utils/noteMarkdown'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu'
import PromptDialog from '../common/PromptDialog'
import NoteCardList from './NoteCardList'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import NoteQuickSwitcher from './NoteQuickSwitcher'
import NotesTree from './NotesTree'
import { buildModel, buildRows, leafLabel, sortedNotes } from './notesTree'
import { useAskConfirm } from './useAskConfirm'
import './NotesView.css'

type RowMenu = { x: number; y: number; view: 'main' | 'move' } & (
  | { kind: 'folder'; id: number }
  | { kind: 'note'; note: NoteListItem }
)
interface TextPrompt {
  title: string
  initial: string
  run: (value: string) => Promise<void>
}

const RAIL_MIN = 200
const RAIL_MAX = 560
const SEARCH_DEBOUNCE_MS = 300

/** The store already toasted a failed action; there is nothing to add here. */
const ignoreToasted = () => {}

export default function NotesView() {
  const notes = useNotesStore((s) => s.notes)
  const folders = useNotesStore((s) => s.folders)
  const total = useNotesStore((s) => s.total)
  const currentNote = useNotesStore((s) => s.currentNote)
  const editor = useRef<NoteEditorHandle>(null)
  const nextTick = useNextTick()
  const { askConfirm, confirmDialog } = useAskConfirm()

  const [allTags, setAllTags] = useState<TagResponse[]>([])
  async function loadTags() {
    try {
      setAllTags(await tagsApi.list())
    } catch {
      setAllTags([])
    }
  }

  // ── Resizable rail (persisted): drag the strip between tree and editor ─────
  const [railWidth, setRailWidth] = useLocalStorage<number>('lifelogr-notes-rail-width', 288)
  const [railDragging, setRailDragging] = useState(false)
  const railStart = useRef({ x: 0, width: 0 })
  const onRailDragMove = useStableCallback((e: MouseEvent) => {
    const { x, width } = railStart.current
    setRailWidth(Math.min(RAIL_MAX, Math.max(RAIL_MIN, width + (e.clientX - x))))
  })
  const stopRailDrag = useStableCallback(() => {
    setRailDragging(false)
    document.removeEventListener('mousemove', onRailDragMove)
    document.removeEventListener('mouseup', stopRailDrag)
  })
  function onRailMouseDown(e: ReactMouseEvent) {
    e.preventDefault()
    setRailDragging(true)
    railStart.current = { x: e.clientX, width: railWidth }
    document.addEventListener('mousemove', onRailDragMove)
    document.addEventListener('mouseup', stopRailDrag)
  }
  useUnmounted(stopRailDrag) // the view may go away mid-drag

  // ── Expanded tree nodes: 'all' | 'unfiled' | <folder id as string> ─────────
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(['all']))
  const expand = (key: string) =>
    setExpanded((prev) => (prev.has(key) ? prev : new Set([...prev, key])))
  function toggleExpand(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  // Keep the selected note's parent node expanded so it stays visible.
  useWatch(currentNote?.id, () => {
    if (currentNote) {
      expand(currentNote.folder_id == null ? 'unfiled' : String(currentNote.folder_id))
    }
  })

  // ── Debounced full-text search (notes-only FTS) ────────────────────────────
  // `searchSeq` invalidates the response of an older request that resolves
  // after a newer one — typing fast used to let the first query's (slower)
  // result overwrite the latest.
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults, searchResultsRef] = useStateRef<NoteListItem[] | null>(
    null,
  )
  const searchSeq = useRef(0)
  useWatch(searchQuery, (q) => {
    const seq = ++searchSeq.current
    const timer = setTimeout(async () => {
      const trimmed = q.trim()
      if (!trimmed) {
        setSearchResults(null)
        return
      }
      try {
        const res = await notesApi.search(trimmed, 0, 100)
        if (seq !== searchSeq.current) return // a newer keystroke superseded this
        setSearchResults(sortedNotes(res.items))
      } catch (e: unknown) {
        if (seq !== searchSeq.current) return
        setSearchResults([])
        useToastStore.getState().error(`Note search failed: ${errorMessage(e)}`)
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  })

  // ── Opening and creating notes ─────────────────────────────────────────────
  /** Save the outgoing note first; only a failed save asks before discarding. */
  async function leaveCurrentNote(message: string): Promise<boolean> {
    await editor.current?.flush()
    return !editor.current?.isDirty || (await askConfirm({ title: 'Unsaved changes', message }))
  }
  async function selectNote(id: number) {
    if (useNotesStore.getState().currentNote?.id === id) return
    if (!(await leaveCurrentNote('This note has unsaved changes. Discard them and switch?'))) return
    await useNotesStore.getState().selectNote(id)
  }
  async function newNote(target?: { folderId: number | null; title?: string }) {
    const store = useNotesStore.getState()
    // Default to the selected note's notebook, else the first available; with
    // no notebooks at all the note goes to Unfiled instead of dead-ending.
    const folderId = target
      ? target.folderId
      : store.currentNote
        ? store.currentNote.folder_id
        : store.folders[0]?.id
    if (
      !(await leaveCurrentNote(
        'This note has unsaved changes. Discard them and create a new note?',
      ))
    )
      return
    try {
      // createNote inserts the row into the list itself — no full-library refetch.
      const n = await store.createNote({
        title: target?.title ?? '',
        body: '',
        ...(folderId != null ? { folder_id: folderId } : {}),
      })
      await store.fetchFolders() // note_count badges
      await store.selectNote(n.id)
      expand(folderId != null ? String(folderId) : 'unfiled')
    } catch {
      /* the store already toasted the failure */
    }
  }
  async function refetchLists() {
    const store = useNotesStore.getState()
    await Promise.all([store.fetchNotes(), store.fetchFolders()])
  }

  // Import a single Markdown (.md) file as a new note, then open it.
  const [importingMd, setImportingMd] = useState(false)
  async function importMarkdown() {
    const file = await pickFile({ accept: '.md,.markdown' })
    if (!file) return
    setImportingMd(true)
    try {
      const res = await notesApi.importMarkdownFile(file)
      if (!res.imported || res.note_id == null) {
        useToastStore
          .getState()
          .error('Could not import that file — is it a valid Markdown note?')
        return
      }
      await refetchLists()
      await useNotesStore.getState().selectNote(res.note_id)
    } catch (e: unknown) {
      useToastStore.getState().error(`Import failed: ${errorMessage(e)}`)
    } finally {
      setImportingMd(false)
    }
  }

  // ── Inline "new notebook" row (parentId null = top level) ──────────────────
  const [newFolder, setNewFolder] = useState<{ parentId: number | null } | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const folderInput = useRef<HTMLInputElement>(null)
  function startNewFolder(parentId: number | null = null) {
    setNewFolder({ parentId })
    setNewFolderName('')
    // Make sure the target parent is expanded so the inline input is visible.
    if (parentId != null) expand(String(parentId))
    nextTick(() => folderInput.current?.focus())
  }
  function cancelNewFolder() {
    setNewFolder(null)
    setNewFolderName('')
  }
  async function createFolder() {
    const name = newFolderName.trim()
    if (!name) return
    try {
      await useNotesStore.getState().createFolder(name, newFolder?.parentId ?? null)
      cancelNewFolder()
    } catch {
      // The notes store already toasted the failure.
    }
  }

  // ── Note rename / delete ───────────────────────────────────────────────────
  // One leaf edited at a time. A ref too: Enter commits, then the blur must not.
  const [editingNoteId, setEditingNoteId, editingNoteIdRef] = useStateRef<number | null>(null)
  const [editingNoteTitle, setEditingNoteTitle] = useState('')
  const renameInput = useRef<HTMLInputElement>(null)
  function startRenameNote(n: NoteListItem) {
    setEditingNoteId(n.id)
    setEditingNoteTitle(n.title ?? '')
    nextTick(() => renameInput.current?.focus())
  }
  async function renameNote(id: number, value: string) {
    const title = value.trim()
    if (!title) return
    try {
      await useNotesStore.getState().updateNote(id, { title })
      // searchResults is component-local (the store only patches the main list
      // and currentNote) — keep it consistent so the rename isn't stale there.
      if (searchResultsRef.current) {
        setSearchResults(
          searchResultsRef.current.map((n) => (n.id === id ? { ...n, title } : n)),
        )
      }
    } catch {
      // The notes store already toasted the failure.
    }
  }
  async function commitRenameNote() {
    const id = editingNoteIdRef.current
    setEditingNoteId(null)
    if (id != null) await renameNote(id, editingNoteTitle)
  }
  async function deleteNote(n: NoteListItem) {
    const label = n.title?.trim() || 'this untitled note'
    const proceed = await askConfirm({
      title: 'Delete note',
      message: `Delete “${label}”? It can be restored later.`,
    })
    if (proceed) await useNotesStore.getState().deleteNote(n.id)
  }
  async function removeFolder(id: number, name: string) {
    const proceed = await askConfirm({
      title: 'Delete notebook',
      message: `Delete notebook "${name}"? Its notes move to Unfiled and its sub-notebooks move up a level. Nothing inside is deleted.`,
    })
    if (!proceed) return
    await useNotesStore.getState().deleteFolder(id)
    // The server moved this notebook's notes to Unfiled; keep the open note in step.
    useNotesStore.setState((s) =>
      s.currentNote?.folder_id === id
        ? { currentNote: { ...s.currentNote, folder_id: null } }
        : s,
    )
    await useNotesStore.getState().fetchNotes()
  }

  // ── What the rail shows: the notebook tree, or a flat list with previews ───
  const [railMode, setRailMode] = useLocalStorage<'tree' | 'list'>(
    'lifelogr-notes-rail-mode',
    'tree',
  )
  const [noteSort, setNoteSort] = useLocalStorage<NoteSort>('lifelogr-notes-sort', 'updated')
  const model = useMemo(() => buildModel(notes, folders), [notes, folders])
  const treeRows = useMemo(
    () =>
      buildRows(model, {
        expanded,
        newFolder,
        search: searchResults && { query: searchQuery, results: searchResults },
      }),
    [model, expanded, newFolder, searchResults, searchQuery],
  )
  /** List mode: search hits keep the backend's relevance order. */
  const listNotes = useMemo(
    () => searchResults ?? sortNotes(notes, noteSort),
    [searchResults, notes, noteSort],
  )
  const folderNames = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders])
  const folderColors = useMemo(() => new Map(folders.map((f) => [f.id, f.color])), [folders])
  const folderTint = (id: number | null | undefined) =>
    id == null ? null : noteColorValue(folderColors.get(id))

  // ── Quick switcher (Ctrl+P) ────────────────────────────────────────────────
  const [showSwitcher, setShowSwitcher] = useState(false)
  useHotkey('mod+p', () => setShowSwitcher(true), { allowInInput: true })

  // ── Row menus (right-click / "⋯"): one place for every tree action ─────────
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null)
  const [prompt, setPrompt] = useState<TextPrompt | null>(null)

  const rowMenuTitle = !rowMenu
    ? ''
    : rowMenu.view === 'move'
      ? 'Move to…'
      : rowMenu.kind === 'note'
        ? leafLabel(rowMenu.note)
        : (folderNames.get(rowMenu.id) ?? 'Notebook')

  function rowMenuItems(m: RowMenu): ActionMenuItem[] {
    if (m.view === 'move') {
      const parent = m.kind === 'folder' ? model.folderParent(m.id) : m.note.folder_id
      return [
        {
          id: 'to:',
          label: m.kind === 'folder' ? 'Top level' : 'Unfiled',
          checked: parent == null,
        },
        ...flattenFolderTree(folders)
          .filter(({ folder }) => m.kind === 'note' || !isDescendant(folders, m.id, folder.id))
          .map(({ folder, depth }) => ({
            id: `to:${folder.id}`,
            label: folder.name,
            depth,
            checked: parent === folder.id,
          })),
      ]
    }
    if (m.kind === 'folder') {
      return [
        { id: 'new-note', label: 'New note here', icon: FilePlus2 },
        { id: 'new-sub', label: 'New sub-notebook', icon: FolderPlus },
        { id: 'rename', label: 'Rename…', icon: Pencil },
        {
          id: 'color',
          label: 'Colour',
          swatches: [...COLOR_SWATCHES],
          swatchValue: folderColors.get(m.id) ?? '',
        },
        { id: 'move', label: 'Move to…', icon: FolderInput },
        { id: 'delete', label: 'Delete notebook', icon: Trash2, danger: true },
      ]
    }
    const n = m.note
    return [
      { id: 'open', label: 'Open', icon: ExternalLink },
      { id: 'rename', label: 'Rename…', icon: Pencil, disabled: n.is_encrypted },
      {
        id: 'pin',
        label: n.is_pinned ? 'Unpin' : 'Pin to top',
        icon: n.is_pinned ? PinOff : Pin,
      },
      {
        id: 'color',
        label: 'Colour',
        swatches: [...COLOR_SWATCHES],
        swatchValue: noteColorValue(n.color) ?? '',
      },
      { id: 'move', label: 'Move to notebook…', icon: FolderInput },
      { id: 'delete', label: 'Delete note', icon: Trash2, danger: true },
    ]
  }

  async function onFolderMenuSelect(folderId: number, id: string) {
    const store = useNotesStore.getState()
    const name = folderNames.get(folderId) ?? ''
    if (id === 'new-note') return newNote({ folderId })
    if (id === 'new-sub') return startNewFolder(folderId)
    if (id === 'rename') {
      return setPrompt({
        title: 'Rename notebook',
        initial: name,
        run: async (v) => {
          await store.updateFolder(folderId, { name: v })
        },
      })
    }
    if (id === 'delete') return removeFolder(folderId, name)
    if (id.startsWith('color:')) {
      await store.updateFolder(folderId, { color: colorPatchValue(id.slice(6)) })
    } else if (id.startsWith('to:')) {
      const to = id.slice(3)
      await store.updateFolder(folderId, to ? { parent_id: Number(to) } : { clear_parent: true })
    }
  }
  async function onNoteMenuSelect(n: NoteListItem, id: string) {
    const store = useNotesStore.getState()
    if (id === 'open') return selectNote(n.id)
    if (id === 'rename') {
      if (railMode === 'tree' && !searchResults) return startRenameNote(n)
      return setPrompt({
        title: 'Rename note',
        initial: n.title ?? '',
        run: (v) => renameNote(n.id, v),
      })
    }
    if (id === 'delete') return deleteNote(n)
    if (id === 'pin') {
      await store.togglePin(n.id, !n.is_pinned)
    } else if (id.startsWith('color:')) {
      await store.updateNote(n.id, { color: colorPatchValue(id.slice(6)) })
    } else if (id.startsWith('to:')) {
      const to = id.slice(3)
      await store.updateNote(n.id, to ? { folder_id: Number(to) } : { clear_folder: true })
      await store.fetchFolders()
    }
  }
  function onRowMenuSelect(m: RowMenu, id: string) {
    if (id === 'move') {
      setRowMenu({ ...m, view: 'move' })
      return
    }
    setRowMenu(null)
    const done =
      m.kind === 'folder' ? onFolderMenuSelect(m.id, id) : onNoteMenuSelect(m.note, id)
    done.catch(ignoreToasted)
  }
  const openNoteMenu = (note: NoteListItem, x: number, y: number) =>
    setRowMenu({ kind: 'note', note, x, y, view: 'main' })

  // ── First load ─────────────────────────────────────────────────────────────
  // Ctrl+Shift+N (AppShell) → ui.requestNewNote(). Consumed here once the
  // library has loaded, so the new note lands in a populated tree.
  const pendingNewNote = useUiStore((s) => s.pendingNewNote)
  const [loaded, setLoaded] = useState(false)
  function consumeNewNoteRequest(): boolean {
    if (!useUiStore.getState().pendingNewNote) return false
    useUiStore.setState({ pendingNewNote: false })
    setLoaded(true)
    void newNote()
    return true
  }
  useMounted(() => {
    let alive = true
    async function load() {
      void useUiStore.getState().setView('notes')
      await Promise.all([refetchLists(), loadTags()])
      if (!alive) return
      // Land on the most-recently-edited note (pinned first) instead of creating
      // an empty note every time Notes opens — that littered the DB with untitled
      // notes. If there are none yet, the empty-state panel (with its "New note"
      // button) is shown.
      if (consumeNewNoteRequest()) return
      const { notes: list, selectNote: select } = useNotesStore.getState()
      const target = sortedNotes(list)[0]
      if (target) await select(target.id)
      setLoaded(true)
    }
    void load()
    return () => {
      alive = false
    }
  })
  // Either side may come second: the request (Notes already open) or the
  // initial load finishing (request arrived while the library was loading).
  useWatch(pendingNewNote && loaded, (ready) => {
    if (ready) consumeNewNoteRequest()
  })

  return (
    <div className="notes-view flex h-full bg-surface">
      {/* Tree rail (notebooks → notes) — resizable */}
      <aside
        className="flex shrink-0 flex-col border-r border-border bg-editor/30"
        style={{ width: railWidth + 'px' }}
      >
        {/* Header */}
        <div className="flex items-center gap-1.5 border-b border-border px-3 py-2.5">
          <NotebookPen size={15} className="text-accent" />
          <span className="text-sm font-semibold text-text-primary">Notes</span>
          <span className="text-[10px] text-text-muted">{`(${total})`}</span>
          <span className="flex-1" />
          <div className="rail-seg" role="group" aria-label="Rail view">
            <button
              className={cx({ on: railMode === 'tree' })}
              title="Notebook tree"
              aria-label="Notebook tree"
              aria-pressed={railMode === 'tree'}
              onClick={() => setRailMode('tree')}
            >
              <ListTree size={12} />
            </button>
            <button
              className={cx({ on: railMode === 'list' })}
              title="List with previews"
              aria-label="List with previews"
              aria-pressed={railMode === 'list'}
              onClick={() => setRailMode('list')}
            >
              <Rows3 size={12} />
            </button>
          </div>
          <button
            className="rounded p-1 text-text-muted transition-colors hover:bg-surface-hover hover:text-accent"
            title="New note"
            aria-label="New note"
            onClick={() => void newNote()}
          >
            <Plus size={14} />
          </button>
          <button
            className="rounded p-1 text-text-muted transition-colors hover:bg-surface-hover hover:text-accent disabled:opacity-50"
            disabled={importingMd}
            title={importingMd ? 'Importing…' : 'Import a Markdown (.md) note'}
            aria-label={importingMd ? 'Importing…' : 'Import a Markdown note'}
            onClick={importMarkdown}
          >
            <Upload size={13} />
          </button>
        </div>

        {/* Search */}
        <div className="border-b border-border px-2 py-2">
          <div className="relative">
            <Search
              size={12}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search notes…  (Ctrl+P to jump)"
              aria-label="Search notes"
              className="w-full rounded border border-border bg-surface-hover py-1.5 pl-7 pr-7 text-[11px] text-text-primary outline-none focus:border-accent"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                title="Clear search"
                aria-label="Clear search"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {railMode === 'list' ? (
          <>
            {/* List mode: flat note rows with previews */}
            <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-1 text-[10px] text-text-muted">
              {searchResults ? (
                <span>{`${searchResults.length} results`}</span>
              ) : (
                <>
                  <label htmlFor="notes-sort">Sort</label>
                  <select
                    id="notes-sort"
                    value={noteSort}
                    onChange={(e) => setNoteSort(e.target.value as NoteSort)}
                    className="sort-sel"
                  >
                    <option value="updated">Last edited</option>
                    <option value="created">Created</option>
                    <option value="title">Title</option>
                  </select>
                </>
              )}
            </div>
            <NoteCardList
              notes={listNotes}
              activeId={currentNote?.id ?? null}
              query={searchQuery}
              folderNames={folderNames}
              folderColor={folderTint}
              onOpen={(id) => void selectNote(id)}
              onMenu={openNoteMenu}
            />
            {!listNotes.length && (
              <p className="px-3 py-4 text-center text-[11px] text-text-muted">
                {searchResults ? `No notes match “${searchQuery}”.` : 'No notes yet.'}
              </p>
            )}
          </>
        ) : (
          <NotesTree
            rows={treeRows}
            model={model}
            expanded={expanded}
            folderTint={folderTint}
            newFolder={{
              value: newFolderName,
              onChange: setNewFolderName,
              onCommit: () => void createFolder(),
              onCancel: cancelNewFolder,
              inputRef: folderInput,
            }}
            rename={{
              noteId: editingNoteId,
              value: editingNoteTitle,
              onChange: setEditingNoteTitle,
              onCommit: () => void commitRenameNote(),
              onCancel: () => setEditingNoteId(null),
              inputRef: renameInput,
            }}
            onToggle={toggleExpand}
            onExpand={expand}
            onOpenNote={(id) => void selectNote(id)}
            onRenameNote={startRenameNote}
            onNewNote={() => void newNote()}
            onNewFolder={() => startNewFolder(null)}
            onFolderMenu={(id, x, y) => setRowMenu({ kind: 'folder', id, x, y, view: 'main' })}
            onNoteMenu={openNoteMenu}
          />
        )}
      </aside>

      {/* Resize handle between tree and editor */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize notebooks rail"
        className={cx(
          'shrink-0 w-1 cursor-col-resize transition-colors',
          railDragging ? 'bg-accent' : 'bg-border hover:bg-accent/60',
        )}
        title="Drag to resize"
        onMouseDown={onRailMouseDown}
      >
        <div className="h-full w-full" style={{ cursor: 'col-resize' }} />
      </div>

      {/* Editor */}
      <div className="flex min-w-0 flex-1 flex-col">
        {currentNote ? (
          <NoteEditor
            // One instance per note: a switch unmounts it, which saves what is pending.
            key={currentNote.id}
            ref={editor}
            note={currentNote}
            folders={folders}
            allTags={allTags}
            onDeleted={() => void refetchLists()}
            onTagCreated={() => void loadTags()}
            onNewNote={() => void newNote()}
            onOpenNote={(id) => void selectNote(id)}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-text-muted">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
              <NotebookPen size={28} className="text-accent/60" />
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-text-secondary">No note selected</p>
              <p className="mt-0.5 text-xs">Pick a note from the tree or create a new one.</p>
            </div>
            {/* A note no longer needs a notebook (it lands in Unfiled), so
                first-run users can start writing straight away. */}
            <div className="mt-1 flex items-center gap-2">
              <button
                onClick={() => void newNote()}
                className="flex items-center gap-1 rounded bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent/90"
              >
                <Plus size={12} /> New note
              </button>
              {!folders.length && (
                <button
                  onClick={() => startNewFolder(null)}
                  className="flex items-center gap-1 rounded border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
                >
                  <FolderPlus size={12} /> New notebook
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inside the root element so the route fade animates them with it. */}
      {confirmDialog}
      {rowMenu && (
        <ActionMenu
          // "Move to…" re-opens in place: a new menu takes the focus again.
          key={rowMenu.view}
          items={rowMenuItems(rowMenu)}
          x={rowMenu.x}
          y={rowMenu.y}
          title={rowMenuTitle}
          onSelect={(id) => onRowMenuSelect(rowMenu, id)}
          onClose={() => setRowMenu(null)}
        />
      )}
      {prompt && (
        <PromptDialog
          title={prompt.title}
          initial={prompt.initial}
          onConfirm={(v) => {
            setPrompt(null)
            prompt.run(v).catch(ignoreToasted)
          }}
          onCancel={() => setPrompt(null)}
        />
      )}
      {showSwitcher && (
        <NoteQuickSwitcher
          notes={notes}
          folderNames={folderNames}
          onOpen={(id) => {
            setShowSwitcher(false)
            void selectNote(id)
          }}
          onCreate={(title) => {
            setShowSwitcher(false)
            void newNote({ folderId: currentNote?.folder_id ?? null, title })
          }}
          onClose={() => setShowSwitcher(false)}
        />
      )}
    </div>
  )
}
