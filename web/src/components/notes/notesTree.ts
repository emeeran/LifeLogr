/**
 * notesTree — the pure half of the Notes rail: ordering, nesting and
 * flattening notebooks + notes into the rows the virtualized tree renders.
 */
import type { NoteFolderResponse, NoteListItem } from '../../types'

export interface TreeItem {
  kind: 'header' | 'tree-row' | 'section' | 'newfolder' | 'empty' | 'empty-folder' | 'leaf'
  text?: string
  key?: string
  label?: string
  icon?: 'inbox' | 'file' | 'folder' | 'folderopen'
  count?: number
  expanded?: boolean
  folderId?: number
  note?: NoteListItem
  depth?: number
  /** Leaf section ('all' | 'unfiled' | `f<folderId>`) — identifies the reorder
   *  section (DND-3). */
  sectionKey?: string
}

/** Pinned-first, then manual drag order (DND-3), then most-recently-updated.
 *  Sections never reordered are all sort_order 0, so the tiebreak keeps the
 *  old recent-first behaviour untouched. */
export function sortedNotes(notes: readonly NoteListItem[]): NoteListItem[] {
  return [...notes].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order
    return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  })
}

export function leafLabel(n: NoteListItem): string {
  return n.title?.trim() || 'Untitled note'
}

/**
 * A section's notes in display order: each parent immediately followed by its
 * subtree, siblings in `sortedNotes` order. Reorder (DND-3) plans against the
 * same order, so drop lines land where the rows visually are.
 *
 * A child always lives in its parent's notebook (backend rule), so the parent
 * is in the same section; an orphan (parent trashed, or moved by an older
 * client) promotes to a root row instead of disappearing.
 */
export function nestNotes(notes: NoteListItem[]): { note: NoteListItem; depth: number }[] {
  const ids = new Set(notes.map((n) => n.id))
  const childrenOf = new Map<number, NoteListItem[]>()
  const roots: NoteListItem[] = []
  for (const n of notes) {
    if (n.parent_note_id == null || !ids.has(n.parent_note_id)) {
      roots.push(n)
      continue
    }
    const siblings = childrenOf.get(n.parent_note_id)
    if (siblings) siblings.push(n)
    else childrenOf.set(n.parent_note_id, [n])
  }
  const out: { note: NoteListItem; depth: number }[] = []
  const walk = (list: NoteListItem[], depth: number) => {
    for (const note of list) {
      out.push({ note, depth })
      walk(childrenOf.get(note.id) ?? [], depth + 1)
    }
  }
  walk(roots, 0)
  return out
}

export type NotesModel = ReturnType<typeof buildModel>

/** Everything the rail derives from the two store lists. */
export function buildModel(notes: NoteListItem[], folders: NoteFolderResponse[]) {
  const live = new Set(folders.map((f) => f.id))
  // A notebook whose parent isn't live is promoted to a root (same rule as
  // flattenFolderTree) instead of vanishing with it.
  const foldersByParent = new Map<number | null, NoteFolderResponse[]>()
  for (const f of folders) {
    const key = f.parent_id != null && live.has(f.parent_id) ? f.parent_id : null
    const siblings = foldersByParent.get(key)
    if (siblings) siblings.push(f)
    else foldersByParent.set(key, [f])
  }

  /** Notes of a leaf section: 'all', 'unfiled' or `f<folderId>`. A note whose
   *  notebook isn't live (deleted, or not synced yet) counts as Unfiled, so it
   *  can never drop out of the tree. */
  function section(sectionKey: string): NoteListItem[] {
    if (sectionKey === 'all') return sortedNotes(notes)
    if (sectionKey === 'unfiled')
      return sortedNotes(notes.filter((n) => n.folder_id == null || !live.has(n.folder_id)))
    const folderId = Number(sectionKey.slice(1))
    return sortedNotes(notes.filter((n) => n.folder_id === folderId))
  }

  return {
    foldersByParent,
    section,
    /** Ordered ids of a section, as displayed. */
    sectionNoteIds: (sectionKey: string) => nestNotes(section(sectionKey)).map((r) => r.note.id),
    /** Ordered sibling notebook ids under `parentId` (null = top level). */
    siblingFolderIds: (parentId: number | null) =>
      (foldersByParent.get(parentId) ?? []).map((f) => f.id),
    /** Stored parent of a notebook (null = top level or unknown). */
    folderParent: (folderId: number | null | undefined) =>
      folderId == null ? null : (folders.find((f) => f.id === folderId)?.parent_id ?? null),
  }
}

export interface TreeOptions {
  expanded: ReadonlySet<string>
  /** The inline "new notebook" row: under this parent (null = top level). */
  newFolder: { parentId: number | null } | null
  /** Search replaces the tree with a flat result list. */
  search: { query: string; results: NoteListItem[] } | null
}

/** Flatten the whole rail (search list OR the expand/collapse tree) into one
 *  virtualizable array so only the visible slice renders. */
export function buildRows(
  { foldersByParent, section }: NotesModel,
  { expanded, newFolder, search }: TreeOptions,
): TreeItem[] {
  const out: TreeItem[] = []
  if (search) {
    out.push({ kind: 'header', text: `Results · ${search.results.length}` })
    if (!search.results.length)
      out.push({ kind: 'empty', text: `No notes match “${search.query}”.`, depth: 1 })
    for (const note of search.results) out.push({ kind: 'leaf', note, depth: 1 })
    return out
  }

  function pushLeaves(notes: NoteListItem[], base: number, sectionKey: string) {
    for (const { note, depth } of nestNotes(notes))
      out.push({ kind: 'leaf', note, depth: base + depth, sectionKey })
  }
  function pushVirtual(key: string, label: string, icon: TreeItem['icon'], empty: string) {
    const notes = section(key)
    const open = expanded.has(key)
    out.push({ kind: 'tree-row', key, label, icon, count: notes.length, expanded: open, depth: 0 })
    if (!open) return
    if (!notes.length) out.push({ kind: 'empty', text: empty, depth: 1 })
    else pushLeaves(notes, 1, key)
  }
  function pushFolder(f: NoteFolderResponse, depth: number) {
    const key = String(f.id)
    const open = expanded.has(key)
    out.push({
      kind: 'tree-row',
      key,
      label: f.name,
      icon: open ? 'folderopen' : 'folder',
      count: f.note_count,
      expanded: open,
      folderId: f.id,
      depth,
    })
    if (!open) return
    const kids = foldersByParent.get(f.id) ?? []
    for (const c of kids) pushFolder(c, depth + 1)
    if (newFolder?.parentId === f.id) out.push({ kind: 'newfolder', depth: depth + 1 })
    const here = section(`f${f.id}`)
    if (!kids.length && !here.length) out.push({ kind: 'empty-folder', depth: depth + 1 })
    else pushLeaves(here, depth + 1, `f${f.id}`)
  }

  pushVirtual('all', 'All Notes', 'inbox', 'No notes yet.')
  pushVirtual('unfiled', 'Unfiled', 'file', 'Nothing unfiled.')
  out.push({ kind: 'section' })
  if (newFolder && newFolder.parentId === null) out.push({ kind: 'newfolder', depth: 0 })
  const roots = foldersByParent.get(null) ?? []
  if (!roots.length && !newFolder)
    out.push({ kind: 'empty', text: 'No notebooks — click + to create one.' })
  for (const f of roots) pushFolder(f, 0)
  return out
}
