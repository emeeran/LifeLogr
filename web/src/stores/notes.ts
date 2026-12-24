import { create } from 'zustand'
import type {
  NoteResponse,
  NoteListItem,
  NoteFolderResponse,
  NoteFolderUpdate,
  NoteCreate,
  NoteUpdate,
  NoteListParams,
  NotePageCreate,
  NotePageUpdate,
  NotePageReorderItem,
  NotePageResponse,
  ReorderItem,
} from '../types'
import { notesApi } from '../api/notes'
import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from './toast'

/** Map a full note (from create/update) to the lightweight list-item shape
 *  (body -> truncated snippet, pages dropped) for optimistic list updates. */
function toListItem(note: NoteResponse): NoteListItem {
  const { body, pages: _pages, ...rest } = note
  return { ...rest, body_snippet: body.slice(0, 300) }
}

/** Page size for the list fetches. The tree is virtualized, so the store loads
 *  every page rather than capping the visible list at one page. Must stay at
 *  or below the backend's `le=100` cap on the `limit` query param. */
const PAGE_SIZE = 100
/** Hard stop so a misbehaving `total` can never loop forever. */
const MAX_NOTES = 10_000

interface NotesState {
  notes: NoteListItem[]
  folders: NoteFolderResponse[]
  currentNote: NoteResponse | null
  total: number
  loading: boolean
  error: string | null
  /** Fetch every note (all pages) into `notes`; explicit offset/limit = one page. */
  fetchNotes: (params?: NoteListParams) => Promise<void>
  fetchFolders: () => Promise<void>
  selectNote: (id: number | null) => Promise<void>
  createNote: (data: NoteCreate) => Promise<NoteResponse>
  updateNote: (id: number, data: NoteUpdate) => Promise<NoteResponse>
  deleteNote: (id: number) => Promise<void>
  togglePin: (id: number, is_pinned: boolean) => Promise<NoteResponse>
  createFolder: (name: string, parentId?: number | null) => Promise<void>
  updateFolder: (id: number, data: NoteFolderUpdate) => Promise<NoteFolderResponse>
  deleteFolder: (id: number) => Promise<void>
  createPage: (data: NotePageCreate) => Promise<NotePageResponse | null>
  updatePage: (pageId: number, data: NotePageUpdate) => Promise<void>
  deletePage: (pageId: number) => Promise<void>
  reorderPages: (items: NotePageReorderItem[]) => Promise<void>
  reorderNotes: (items: ReorderItem[]) => Promise<void>
  reorderFolders: (items: ReorderItem[]) => Promise<void>
}

export const useNotesStore = create<NotesState>()((set, get) => {
  // Failures are surfaced app-wide through the toast host (the store's `error`
  // field stays for state/tests, but is no longer the only place they land).
  function fail(fallback: string, e: unknown, toastMessage?: string) {
    const message = errorMessage(e) || fallback
    set({ error: message })
    useToastStore.getState().error(`${toastMessage ?? fallback}: ${message}`)
  }

  /** Fetch every note (all pages) into `notes`. The tree/list is virtualized,
   *  so the header's true total and the rendered list always agree — the old
   *  `limit: 100` fetch silently hid everything past the first hundred. */
  async function fetchNotes(params?: NoteListParams) {
    set({ loading: true })
    set({ error: null })
    try {
      // Explicit params (filters, search-style narrow queries) behave as before.
      if (params && (params.offset != null || params.limit != null)) {
        const res = await notesApi.list(params)
        set({ notes: res.items, total: res.total })
        return
      }
      const first = await notesApi.list({ offset: 0, limit: PAGE_SIZE })
      const items = [...first.items]
      set({ total: first.total })
      let offset = PAGE_SIZE
      while (
        items.length < Math.min(first.total, MAX_NOTES) &&
        offset < MAX_NOTES
      ) {
        const res = await notesApi.list({ offset, limit: PAGE_SIZE })
        if (!res.items.length) break // server stopped returning — don't spin
        items.push(...res.items)
        offset += PAGE_SIZE
      }
      set({ notes: items })
    } catch (e: unknown) {
      fail('Failed to load notes', e)
    } finally {
      set({ loading: false })
    }
  }

  async function fetchFolders() {
    try {
      set({ folders: await notesApi.listFolders() })
    } catch (e: unknown) {
      fail('Failed to load folders', e)
    }
  }

  async function selectNote(id: number | null) {
    if (id == null) {
      set({ currentNote: null })
      return
    }
    try {
      set({ currentNote: await notesApi.get(id) })
    } catch (e: unknown) {
      fail('Failed to load note', e)
    }
  }

  async function createNote(data: NoteCreate) {
    set({ error: null })
    try {
      const note = await notesApi.create(data)
      // Surface the new row immediately so callers don't refetch the whole
      // library (up to MAX_NOTES) just to show one note.
      if (!get().notes.some((n) => n.id === note.id)) {
        set((s) => ({ notes: [toListItem(note), ...s.notes], total: s.total + 1 }))
      }
      return note
    } catch (e: unknown) {
      fail('Failed to create note', e)
      throw e
    }
  }

  async function updateNote(id: number, data: NoteUpdate) {
    set({ error: null })
    try {
      const note = await notesApi.update(id, data)
      set((s) => ({ notes: s.notes.map((n) => (n.id === id ? toListItem(note) : n)) }))
      if (get().currentNote?.id === id) set({ currentNote: note })
      return note
    } catch (e: unknown) {
      fail('Failed to save note', e)
      throw e
    }
  }

  async function deleteNote(id: number) {
    set({ error: null })
    try {
      await notesApi.delete(id)
      set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }))
      if (get().currentNote?.id === id) set({ currentNote: null })
    } catch (e: unknown) {
      fail('Failed to delete note', e)
      throw e
    }
  }

  async function togglePin(id: number, is_pinned: boolean) {
    set({ error: null })
    try {
      const note = await notesApi.setPinned(id, is_pinned)
      set((s) => ({ notes: s.notes.map((n) => (n.id === id ? toListItem(note) : n)) }))
      if (get().currentNote?.id === id) set({ currentNote: note })
      return note
    } catch (e: unknown) {
      fail('Failed to pin note', e)
      throw e
    }
  }

  async function createFolder(name: string, parentId?: number | null) {
    set({ error: null })
    try {
      await notesApi.createFolder({ name, parent_id: parentId ?? null })
      await fetchFolders()
    } catch (e: unknown) {
      fail('Failed to create notebook', e)
      throw e
    }
  }

  async function updateFolder(id: number, data: NoteFolderUpdate) {
    set({ error: null })
    try {
      const folder = await notesApi.updateFolder(id, data)
      await fetchFolders()
      return folder
    } catch (e: unknown) {
      fail('Failed to update notebook', e)
      throw e
    }
  }

  async function deleteFolder(id: number) {
    set({ error: null })
    try {
      await notesApi.deleteFolder(id)
      await fetchFolders()
    } catch (e: unknown) {
      fail('Failed to delete notebook', e)
      throw e
    }
  }

  // ── Sub-pages (EPIM-style page tabs) ──────────────────────────────────────
  // Pages belong to the active note; CRUD updates currentNote.pages in place.
  function _patchPages(fn: (pages: NotePageResponse[]) => NotePageResponse[]) {
    set((s) =>
      s.currentNote
        ? { currentNote: { ...s.currentNote, pages: fn(s.currentNote.pages) } }
        : s,
    )
  }

  async function createPage(
    data: NotePageCreate,
  ): Promise<NotePageResponse | null> {
    const note = get().currentNote
    if (!note) return null
    set({ error: null })
    try {
      const page = await notesApi.createPage(note.id, data)
      _patchPages((pages) => [...pages, page])
      return page
    } catch (e: unknown) {
      fail('Failed to create page', e)
      throw e
    }
  }

  async function updatePage(
    pageId: number,
    data: NotePageUpdate,
  ): Promise<void> {
    const note = get().currentNote
    if (!note) return
    set({ error: null })
    try {
      const page = await notesApi.updatePage(note.id, pageId, data)
      _patchPages((pages) => pages.map((p) => (p.id === pageId ? page : p)))
    } catch (e: unknown) {
      fail('Failed to save page', e)
      throw e
    }
  }

  async function deletePage(pageId: number): Promise<void> {
    const note = get().currentNote
    if (!note) return
    set({ error: null })
    try {
      await notesApi.deletePage(note.id, pageId)
      _patchPages((pages) => pages.filter((p) => p.id !== pageId))
    } catch (e: unknown) {
      fail('Failed to delete page', e)
      throw e
    }
  }

  async function reorderPages(items: NotePageReorderItem[]): Promise<void> {
    const note = get().currentNote
    if (!note) return
    set({ error: null })
    try {
      await notesApi.reorderPages(note.id, items)
      const order = new Map(items.map((i) => [i.id, i.sort_order]))
      _patchPages((pages) =>
        [...pages].sort(
          (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
        ),
      )
    } catch (e: unknown) {
      fail('Failed to reorder pages', e)
      throw e
    }
  }

  // ── Rail reorder (DND-3) ──────────────────────────────────────────────────
  async function reorderNotes(items: ReorderItem[]): Promise<void> {
    set({ error: null })
    try {
      await notesApi.reorderNotes(items)
      const order = new Map(items.map((i) => [i.id, i.sort_order]))
      set((s) => ({
        notes: s.notes.map((n) =>
          order.has(n.id) ? { ...n, sort_order: order.get(n.id)! } : n,
        ),
      }))
    } catch (e: unknown) {
      fail('Failed to reorder notes', e)
      throw e
    }
  }

  async function reorderFolders(items: ReorderItem[]): Promise<void> {
    set({ error: null })
    try {
      await notesApi.reorderFolders(items)
      const order = new Map(items.map((i) => [i.id, i.sort_order]))
      // Same ordering the backend list uses: sort_order, then name.
      set((s) => ({
        folders: s.folders
          .map((f) => (order.has(f.id) ? { ...f, sort_order: order.get(f.id)! } : f))
          .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)),
      }))
    } catch (e: unknown) {
      fail('Failed to reorder notebooks', e)
      throw e
    }
  }

  return {
    notes: [],
    folders: [],
    currentNote: null,
    total: 0,
    loading: false,
    error: null,
    fetchNotes,
    fetchFolders,
    selectNote,
    createNote,
    updateNote,
    deleteNote,
    togglePin,
    createFolder,
    updateFolder,
    deleteFolder,
    createPage,
    updatePage,
    deletePage,
    reorderPages,
    reorderNotes,
    reorderFolders,
  }
})
