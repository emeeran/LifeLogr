<script setup lang="ts">
// Mobile Notes — single-column list + full-screen editor sheet.
//
// The desktop NotesView is a resizable two-pane (tree rail + editor); on a
// 390px phone that renders three broken columns. Here: search, a notebook
// chip rail (roots; a root covers its sub-notebooks), sortable preview rows,
// and the SAME NoteEditor the desktop hosts in a sheet. No store forks.
//
// Touch model: tap opens; long-press a row or a notebook chip for its actions
// (bottom sheets via ActionMenu). The open note lives in the URL (?note=ID),
// so the Android back gesture closes the sheet instead of leaving Notes.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUiStore } from '../../stores/ui'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { notesApi } from '../../api/notes'
import { tagsApi } from '../../api/tags'
import { errorMessage } from '../../utils/errorMessage'
import { useConfirm } from '../../composables/useConfirm'
import { useLongPress } from '../../composables/useLongPress'
import type { NoteListItem, TagResponse } from '../../types'
import { flattenFolderTree, folderSubtreeIds } from '../../utils/folderTree'
import { sortNotes, type NoteSort } from '../../utils/noteMarkdown'
import { COLOR_SWATCHES, colorPatchValue, noteColorValue } from '../../utils/noteColors'
import { isDescendant } from '../../composables/useNotesTreeDrag'
import { useLocalStorage } from '@vueuse/core'
import NoteEditor from './NoteEditor.vue'
import NoteCardList from './NoteCardList.vue'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import PromptDialog from '../common/PromptDialog.vue'
import {
  NotebookPen,
  Search,
  Plus,
  X,
  FilePlus2,
  ChevronLeft,
  MoreHorizontal,
  ArrowDownUp,
  FolderCog,
  FolderPlus,
  Pencil,
  Pin,
  PinOff,
  FolderInput,
  Trash2,
  Check,
  BookOpen,
} from 'lucide-vue-next'

const ui = useUiStore()
const store = useNotesStore()
const toast = useToastStore()
const route = useRoute()
const router = useRouter()
const { confirm } = useConfirm()

const searchQuery = ref('')
/** Chip filter: every note, only unfiled ones, or a root notebook's subtree. */
const activeFolder = ref<'all' | 'unfiled' | number>('all')
const searchResults = ref<NoteListItem[] | null>(null)
const allTags = ref<TagResponse[]>([])
const editorRef = ref<InstanceType<typeof NoteEditor> | null>(null)
const closing = ref(false)
const noteSort = useLocalStorage<NoteSort>('lifelogr-notes-sort', 'updated')

/** Folder-filtered rows; search hits keep relevance order, else the chosen sort. */
const visibleNotes = computed(() => {
  const filter = activeFolder.value
  const scope =
    typeof filter === 'number' ? folderSubtreeIds(store.folders, filter) : null
  const list = (searchResults.value ?? store.notes).filter((n) =>
    filter === 'all'
      ? true
      : filter === 'unfiled'
        ? n.folder_id == null
        : n.folder_id != null && scope!.has(n.folder_id),
  )
  return searchResults.value ? list : sortNotes(list, noteSort.value)
})

/** Root notebooks only (a parent that isn't loaded promotes its child). */
const rootFolders = computed(() => {
  const ids = new Set(store.folders.map((f) => f.id))
  return store.folders.filter((f) => f.parent_id == null || !ids.has(f.parent_id))
})
const folderNames = computed(
  () => new Map(store.folders.map((f) => [f.id, f.name] as [number, string])),
)
function folderColor(folderId: number | null): string | null {
  if (folderId == null) return null
  return noteColorValue(store.folders.find((f) => f.id === folderId)?.color)
}

/** Per-chip counts: a root notebook counts its whole subtree. */
const folderCounts = computed(() => {
  const direct = new Map<number | null, number>()
  for (const n of store.notes) {
    direct.set(n.folder_id, (direct.get(n.folder_id) ?? 0) + 1)
  }
  const counts = new Map<number | null, number>([[null, direct.get(null) ?? 0]])
  for (const root of rootFolders.value) {
    let total = 0
    for (const id of folderSubtreeIds(store.folders, root.id)) total += direct.get(id) ?? 0
    counts.set(root.id, total)
  }
  return counts
})

// ── Search ──
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0
async function triggerSearch() {
  const trimmed = searchQuery.value.trim()
  const seq = ++searchSeq
  if (!trimmed) {
    searchResults.value = null
    return
  }
  try {
    const res = await notesApi.search(trimmed, 0, 100)
    if (seq !== searchSeq) return
    searchResults.value = res.items
  } catch (e) {
    if (seq !== searchSeq) return
    searchResults.value = []
    toast.error(`Note search failed: ${errorMessage(e)}`)
  }
}
watch(searchQuery, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(triggerSearch, 300)
})
onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

async function loadTags() {
  try {
    allTags.value = await tagsApi.list()
  } catch {
    allTags.value = []
  }
}

async function refresh() {
  await Promise.all([store.fetchNotes(), store.fetchFolders()])
  if (searchQuery.value.trim()) void triggerSearch()
}

onMounted(async () => {
  ui.setView('notes')
  await Promise.all([refresh(), loadTags()])
  // Deep link / reload with the sheet open.
  const id = Number(route.query.note)
  if (id && store.currentNote?.id !== id) await store.selectNote(id)
})

// ── Sheet ⇄ URL (Android back closes the sheet) ──
function sheetQuery(id: number | null) {
  const q = { ...route.query }
  if (id == null) delete q.note
  else q.note = String(id)
  return q
}
async function openNote(id: number) {
  if (store.currentNote && store.currentNote.id !== id) {
    // Following a [[link]] from an open note: save it first.
    await editorRef.value?.flush()
  }
  try {
    await store.selectNote(id)
  } catch (e) {
    toast.error(`Failed to open note: ${errorMessage(e)}`)
    return
  }
  if (route.query.note) await router.replace({ query: sheetQuery(id) })
  else await router.push({ query: sheetQuery(id) })
}
// Back gesture / history pop: the query lost its ?note → close the sheet.
watch(
  () => route.query.note,
  async (note) => {
    if (note || !store.currentNote) return
    // The global guard already flushed autosave; anything still dirty is
    // unsaved by choice (autosave off) or failed — it asked before leaving.
    store.currentNote = null
  },
)

async function newNote() {
  await editorRef.value?.flush()
  if (editorRef.value?.isDirty) {
    const proceed = await confirm({
      title: 'Discard unsaved changes?',
      message: 'This note has unsaved edits that will be lost.',
      confirmLabel: 'Discard',
    })
    if (!proceed) return
  }
  try {
    const payload: Record<string, unknown> = { title: '', body: '' }
    if (typeof activeFolder.value === 'number') payload.folder_id = activeFolder.value
    // The store's create inserts the new row into the list itself.
    const note = await store.createNote(payload)
    if (note) await openNote(note.id)
  } catch (e) {
    toast.error(`Failed to create note: ${errorMessage(e)}`)
  }
}

async function closeEditor() {
  closing.value = true
  try {
    // Done = save (whatever the autosave setting) then close.
    await editorRef.value?.saveNow()
  } catch (e) {
    toast.error(`Save failed: ${errorMessage(e)}`)
  } finally {
    closing.value = false
  }
  if (editorRef.value?.isDirty) {
    const proceed = await confirm({
      title: 'Discard unsaved changes?',
      message: 'This note could not be saved. Close it and lose the edits?',
      confirmLabel: 'Discard',
    })
    if (!proceed) return
    ui.notesEditorIsDirty = false
  }
  if (route.query.note) router.back()
  else store.currentNote = null
}

function onDeleted() {
  store.currentNote = null
  if (route.query.note) router.back()
  void refresh()
}

// ── Row actions (long-press a note) ──
type Menu =
  | { kind: 'note'; note: NoteListItem; view: 'main' | 'move' }
  | { kind: 'folder'; id: number; view: 'main' | 'move' }
  | { kind: 'notebooks' }
const menu = ref<Menu | null>(null)
const menuTitle = computed(() => {
  const m = menu.value
  if (!m) return ''
  if (m.kind === 'notebooks') return 'Notebooks'
  if (m.view === 'move') return 'Move to…'
  return m.kind === 'note'
    ? m.note.title?.trim() || 'Untitled note'
    : (folderNames.value.get(m.id) ?? 'Notebook')
})
const menuItems = computed<ActionMenuItem[]>(() => {
  const m = menu.value
  if (!m) return []
  if (m.kind === 'notebooks') {
    return [
      { id: 'nb-new', label: 'New notebook', icon: FolderPlus },
      ...(store.folders.length ? [{ id: 'h', label: 'Tap a notebook to manage it', heading: true }] : []),
      ...flattenFolderTree(store.folders).map(({ folder, depth }) => ({
        id: `nb:${folder.id}`,
        label: folder.name,
        depth,
      })),
    ]
  }
  if (m.kind === 'note') {
    const n = m.note
    if (m.view === 'move') {
      return [
        { id: 'to:', label: 'Unfiled', checked: n.folder_id == null },
        ...flattenFolderTree(store.folders).map(({ folder, depth }) => ({
          id: `to:${folder.id}`,
          label: folder.name,
          depth,
          checked: n.folder_id === folder.id,
        })),
      ]
    }
    return [
      { id: 'pin', label: n.is_pinned ? 'Unpin' : 'Pin to top', icon: n.is_pinned ? PinOff : Pin },
      { id: 'color', label: 'Colour', swatches: [...COLOR_SWATCHES], swatchValue: noteColorValue(n.color) ?? '' },
      { id: 'move', label: 'Move to notebook…', icon: FolderInput },
      { id: 'delete', label: 'Delete note', icon: Trash2, danger: true },
    ]
  }
  const folder = store.folders.find((f) => f.id === m.id)
  if (m.view === 'move') {
    return [
      { id: 'to:', label: 'Top level', checked: folder?.parent_id == null },
      ...flattenFolderTree(store.folders)
        .filter(({ folder: f }) => !isDescendant(store.folders, m.id, f.id))
        .map(({ folder: f, depth }) => ({
          id: `to:${f.id}`,
          label: f.name,
          depth,
          checked: folder?.parent_id === f.id,
        })),
    ]
  }
  return [
    { id: 'new-note', label: 'New note here', icon: FilePlus2 },
    { id: 'new-sub', label: 'New sub-notebook', icon: FolderPlus },
    { id: 'rename', label: 'Rename…', icon: Pencil },
    { id: 'color', label: 'Colour', swatches: [...COLOR_SWATCHES], swatchValue: noteColorValue(folder?.color) ?? '' },
    { id: 'move', label: 'Move to…', icon: FolderInput },
    { id: 'delete', label: 'Delete notebook', icon: Trash2, danger: true },
  ]
})

const prompt = ref<{ title: string; initial: string; run: (v: string) => Promise<void> } | null>(null)
async function onPrompt(v: string) {
  const p = prompt.value
  prompt.value = null
  await p?.run(v)
}

async function onMenu(id: string) {
  const m = menu.value
  menu.value = null
  if (!m) return
  try {
    if (m.kind === 'notebooks') {
      if (id === 'nb-new') return askNewFolder(null)
      if (id.startsWith('nb:')) menu.value = { kind: 'folder', id: Number(id.slice(3)), view: 'main' }
      return
    }
    if (id === 'move') {
      menu.value = { ...m, view: 'move' }
      return
    }
    if (m.kind === 'note') {
      const n = m.note
      if (id === 'pin') await store.togglePin(n.id, !n.is_pinned)
      else if (id.startsWith('color:'))
        await store.updateNote(n.id, { color: colorPatchValue(id.slice(6) || null) })
      else if (id.startsWith('to:')) {
        const to = id.slice(3)
        await store.updateNote(n.id, to ? { folder_id: Number(to) } : { clear_folder: true })
        await store.fetchFolders()
      } else if (id === 'delete') {
        const ok = await confirm({
          title: 'Delete note?',
          message: `Delete “${n.title?.trim() || 'Untitled note'}”? It can be restored from the trash.`,
          confirmLabel: 'Delete',
        })
        if (ok) await store.deleteNote(n.id)
      }
      if (searchQuery.value.trim()) void triggerSearch()
      return
    }
    const name = folderNames.value.get(m.id) ?? ''
    if (id === 'new-note') {
      activeFolder.value = rootOf(m.id)
      const note = await store.createNote({ title: '', body: '', folder_id: m.id })
      await openNote(note.id)
    } else if (id === 'new-sub') askNewFolder(m.id)
    else if (id === 'rename') {
      prompt.value = {
        title: 'Rename notebook',
        initial: name,
        run: async (v) => {
          await store.updateFolder(m.id, { name: v })
        },
      }
    } else if (id.startsWith('color:'))
      await store.updateFolder(m.id, { color: colorPatchValue(id.slice(6) || null) })
    else if (id.startsWith('to:')) {
      const to = id.slice(3)
      await store.updateFolder(m.id, to ? { parent_id: Number(to) } : { clear_parent: true })
    } else if (id === 'delete') {
      const ok = await confirm({
        title: 'Delete notebook?',
        message: `Delete “${name}”? Its notes become unfiled, not deleted.`,
        confirmLabel: 'Delete',
      })
      if (ok) {
        await store.deleteFolder(m.id)
        if (activeFolder.value === m.id) activeFolder.value = 'all'
        await store.fetchNotes()
      }
    }
  } catch {
    /* the store already toasted the failure */
  }
}

function rootOf(folderId: number): number {
  let cur = store.folders.find((f) => f.id === folderId)
  const seen = new Set<number>()
  while (cur?.parent_id != null && !seen.has(cur.id)) {
    seen.add(cur.id)
    const parent = store.folders.find((f) => f.id === cur!.parent_id)
    if (!parent) break
    cur = parent
  }
  return cur?.id ?? folderId
}

function askNewFolder(parentId: number | null) {
  prompt.value = {
    title: parentId == null ? 'New notebook' : 'New sub-notebook',
    initial: '',
    run: async (v) => {
      await store.createFolder(v, parentId)
    },
  }
}

// Long-press a notebook chip → its actions.
let pressedChip: number | null = null
const chipPress = useLongPress(() => {
  if (pressedChip != null) menu.value = { kind: 'folder', id: pressedChip, view: 'main' }
})
function onChipPointerdown(id: number, e: PointerEvent) {
  pressedChip = id
  chipPress.handlers.pointerdown(e)
}
function onChipClick(id: number, e: MouseEvent) {
  if (chipPress.consumeClick(e)) return
  activeFolder.value = id
}

const sortLabel = computed(
  () => ({ updated: 'Last edited', created: 'Created', title: 'Title' })[noteSort.value],
)
function cycleSort() {
  const order: NoteSort[] = ['updated', 'created', 'title']
  noteSort.value = order[(order.indexOf(noteSort.value) + 1) % order.length]
}

const saveStatus = computed(() => editorRef.value?.saveStatus ?? { kind: 'idle', text: '' })
const previewing = computed(() => editorRef.value?.viewMode === 'preview')
function togglePreview() {
  editorRef.value?.setViewMode(previewing.value ? 'edit' : 'preview')
}
</script>

<template>
  <div class="flex h-full flex-col bg-surface">
    <!-- Header -->
    <div class="flex items-center gap-2 px-4 pt-3 pb-2">
      <NotebookPen :size="18" class="text-accent shrink-0" aria-hidden="true" />
      <span class="text-[17px] font-semibold text-text-primary">Notes</span>
      <span class="text-[12px] text-text-muted">{{ store.notes.length }}</span>
      <span class="flex-1" />
      <button
        class="hdr-btn"
        :aria-label="`Sort: ${sortLabel}`"
        :title="`Sort: ${sortLabel}`"
        @click="cycleSort"
      >
        <ArrowDownUp :size="18" />
      </button>
      <button class="hdr-btn" aria-label="Manage notebooks" @click="menu = { kind: 'notebooks' }">
        <FolderCog :size="18" />
      </button>
    </div>

    <!-- Search -->
    <div class="px-4 pb-2">
      <div class="relative">
        <Search :size="15" class="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" aria-hidden="true" />
        <input
          v-model="searchQuery"
          type="search"
          placeholder="Search notes"
          aria-label="Search notes"
          class="w-full rounded-xl border border-border bg-surface-hover py-2.5 pl-9 pr-9 text-[15px] text-text-primary outline-none placeholder:text-text-muted focus:border-accent"
        />
        <button
          v-if="searchQuery"
          class="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center text-text-muted"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          <X :size="16" />
        </button>
      </div>
    </div>

    <!-- Notebook chip rail (All · Unfiled · roots); long-press a notebook to manage it -->
    <div class="chip-rail" role="tablist" aria-label="Notebooks">
      <button
        class="chip"
        role="tab"
        :aria-selected="activeFolder === 'all'"
        :class="{ on: activeFolder === 'all' }"
        @click="activeFolder = 'all'"
      >
        All <span class="n">{{ store.notes.length }}</span>
      </button>
      <button
        v-if="folderCounts.get(null)"
        class="chip"
        role="tab"
        :aria-selected="activeFolder === 'unfiled'"
        :class="{ on: activeFolder === 'unfiled' }"
        @click="activeFolder = 'unfiled'"
      >
        Unfiled <span class="n">{{ folderCounts.get(null) }}</span>
      </button>
      <button
        v-for="f in rootFolders"
        :key="f.id"
        class="chip"
        role="tab"
        :aria-selected="activeFolder === f.id"
        :class="{ on: activeFolder === f.id }"
        :style="noteColorValue(f.color) ? { '--chip-tint': noteColorValue(f.color)! } : undefined"
        @click="onChipClick(f.id, $event)"
        @pointerdown="onChipPointerdown(f.id, $event)"
        @pointermove="chipPress.handlers.pointermove"
        @pointerup="chipPress.handlers.pointerup"
        @pointercancel="chipPress.handlers.pointercancel"
        @pointerleave="chipPress.handlers.pointerleave"
        @contextmenu.prevent
      >
        <span v-if="noteColorValue(f.color)" class="dot" aria-hidden="true" />
        {{ f.name }} <span class="n">{{ folderCounts.get(f.id) ?? 0 }}</span>
      </button>
    </div>

    <!-- Note list -->
    <NoteCardList
      v-if="visibleNotes.length"
      large
      :notes="visibleNotes"
      :active-id="store.currentNote?.id ?? null"
      :query="searchQuery"
      :folder-names="activeFolder === 'all' ? folderNames : null"
      :folder-color="folderColor"
      @open="openNote"
      @menu="(n) => (menu = { kind: 'note', note: n, view: 'main' })"
    />
    <div v-else class="flex flex-1 flex-col items-center justify-center gap-3 px-8 pb-16 text-text-muted">
      <template v-if="searchResults">
        <Search :size="28" class="text-text-muted/60" />
        <p class="text-sm">No notes match “{{ searchQuery }}”.</p>
      </template>
      <template v-else>
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
          <NotebookPen :size="28" class="text-accent/60" />
        </div>
        <p class="text-sm font-medium text-text-secondary">
          {{ activeFolder === 'all' ? 'No notes yet' : 'Nothing here yet' }}
        </p>
        <p class="text-center text-xs">
          Create a note — it's stored on this device (and your desktop, if paired).
        </p>
        <button
          class="mt-1 flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2.5 text-[14px] font-medium text-white active:scale-95"
          @click="newNote"
        >
          <FilePlus2 :size="16" />
          New note
        </button>
      </template>
    </div>

    <!-- Editor sheet: the SAME NoteEditor the desktop right pane hosts. -->
    <!-- New note: the same bottom-right button the journal uses for a new
         entry, so writing anything starts from one place. -->
    <button
      v-if="!store.currentNote"
      class="compose-fab"
      aria-label="New note"
      @click="newNote"
    >
      <Plus :size="26" />
    </button>

    <Transition name="sheet">
      <div v-if="store.currentNote" class="note-sheet">
        <header class="sheet-bar">
          <button class="bar-btn" :disabled="closing" aria-label="Done — save and close" @click="closeEditor">
            <ChevronLeft :size="22" />
            <span class="text-[15px]">Notes</span>
          </button>
          <span class="sheet-status" :class="saveStatus.kind" role="status" :aria-label="saveStatus.text">
            <!-- Quiet when saved: a check; words only while something is happening. -->
            <Check v-if="saveStatus.kind === 'saved'" :size="15" />
            <template v-else>{{ saveStatus.text }}</template>
          </span>
          <button
            class="bar-btn"
            :aria-label="previewing ? 'Edit' : 'Preview'"
            :aria-pressed="previewing"
            @click="togglePreview"
          >
            <Pencil v-if="previewing" :size="20" />
            <BookOpen v-else :size="20" />
          </button>
          <button
            class="bar-btn"
            aria-label="Note actions"
            aria-haspopup="menu"
            @click="editorRef?.openActions()"
          >
            <MoreHorizontal :size="22" />
          </button>
        </header>
        <div class="sheet-body">
          <NoteEditor
            ref="editorRef"
            :key="store.currentNote.id"
            :note="store.currentNote"
            :folders="store.folders"
            :all-tags="allTags"
            @deleted="onDeleted"
            @tag-created="loadTags"
            @new-note="newNote"
            @open-note="openNote"
          />
        </div>
      </div>
    </Transition>

    <ActionMenu v-if="menu" sheet :items="menuItems" :title="menuTitle" @select="onMenu" @close="menu = null" />
    <PromptDialog
      v-if="prompt"
      :title="prompt.title"
      :initial="prompt.initial"
      @confirm="onPrompt"
      @cancel="prompt = null"
    />
  </div>
</template>

<style scoped>
.hdr-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  color: var(--color-text-secondary);
}
.hdr-btn:active {
  background: var(--color-surface-hover);
}
.chip-rail {
  display: flex;
  gap: 6px;
  padding: 0 16px 10px;
  overflow-x: auto;
  scrollbar-width: none;
}
.chip-rail::-webkit-scrollbar {
  display: none;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  min-height: 34px;
  padding: 0 12px;
  border-radius: 9999px;
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-secondary);
  background: var(--color-surface-hover);
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.chip.on {
  color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
}
.chip .n {
  font-size: 11px;
  opacity: 0.7;
}
.chip .dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: var(--chip-tint);
}
.note-sheet {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: var(--color-surface, #fff);
  padding-top: env(safe-area-inset-top);
}
.sheet-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
}
.bar-btn {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 44px;
  min-height: 44px;
  padding: 0 8px;
  color: var(--color-accent, #2563eb);
}
.bar-btn:disabled {
  opacity: 0.5;
}
.sheet-status {
  flex: 1;
  display: flex;
  justify-content: center;
  font-size: 12px;
  color: var(--color-text-muted);
}
.sheet-status.saved {
  opacity: 0.6;
}
.sheet-status.error {
  color: var(--color-danger, #ef4444);
}
.sheet-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  overscroll-behavior: contain;
}
.sheet-enter-active,
.sheet-leave-active {
  transition:
    transform 0.22s ease,
    opacity 0.22s ease;
}
.sheet-enter-from,
.sheet-leave-to {
  transform: translateX(12%);
  opacity: 0;
}
.compose-fab {
  position: fixed;
  right: 20px;
  /* Above the tab bar — the journal's compose button position. */
  bottom: calc(84px + env(safe-area-inset-bottom));
  width: 56px;
  height: 56px;
  border-radius: 18px;
  border: none;
  background: var(--color-sidebar);
  color: var(--color-sidebar-text);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.28);
  z-index: 50;
}
.compose-fab:active {
  transform: scale(0.95);
}
</style>
