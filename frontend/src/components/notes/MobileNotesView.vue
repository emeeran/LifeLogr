<script setup lang="ts">
// Mobile Notes (the "FIX mobile note UI" half of the mobile UI pass).
//
// The desktop NotesView is a resizable two-pane (tree rail + editor) —
// squeezed onto a 390px phone that renders three broken columns. This is
// the mobile layout profile instead: a single-column list (search + folder
// chip rail + note rows) that opens the SAME NoteEditor the desktop hosts
// in a full-screen sheet (MobileSheetHost's pattern). No store forks: the
// notes store drives both.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useUiStore } from '../../stores/ui'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { notesApi } from '../../api/notes'
import { tagsApi } from '../../api/tags'
import { errorMessage } from '../../utils/errorMessage'
import { useConfirm } from '../../composables/useConfirm'
import type { NoteListItem, TagResponse } from '../../types'
import NoteEditor from './NoteEditor.vue'
import { NotebookPen, Search, Plus, X, Check, Pin, FilePlus2 } from 'lucide-vue-next'

const ui = useUiStore()
const store = useNotesStore()
const toast = useToastStore()
const { confirm } = useConfirm()

const searchQuery = ref('')
const activeFolder = ref<number | null>(null) // null = All notes
const searchResults = ref<NoteListItem[] | null>(null)
const allTags = ref<TagResponse[]>([])
const editorRef = ref<InstanceType<typeof NoteEditor> | null>(null)
const saving = ref(false)

/** Folder-filtered, pinned first, then most recently edited. */
const sortedNotes = computed(() => {
  const list = (searchResults.value ?? store.notes).filter(
    (n) =>
      activeFolder.value === null ||
      // A nested note lives in its parent's notebook too — the chip row is
      // roots only, so children surface under their root (the desktop
      // tree's semantics, flattened).
      n.folder_id === activeFolder.value,
  )
  return [...list].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    return (b.updated_at ?? '').localeCompare(a.updated_at ?? '')
  })
})

/** Incremental rendering: 60 rows, then a load-more — a 10k-note library
 * must not build one giant DOM on a phone. */
const renderLimit = ref(60)
watch([searchQuery, activeFolder], () => {
  renderLimit.value = 60
})

/** Root folders only — nested notebooks open inside the editor sheet. */
const rootFolders = computed(() => store.folders)

const noteCount = computed(() => (searchResults.value ?? store.notes).length)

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

onMounted(async () => {
  ui.setView('notes')
  await Promise.all([store.fetchNotes(), store.fetchFolders(), loadTags()])
})

async function loadTags() {
  try {
    allTags.value = await tagsApi.list()
  } catch {
    allTags.value = []
  }
}

async function openNote(id: number) {
  try {
    await store.selectNote(id)
  } catch (e) {
    toast.error(`Failed to open note: ${errorMessage(e)}`)
  }
}

async function newNote() {
  // Never drop a dirty draft to create an empty note.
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
    if (activeFolder.value != null) payload.folder_id = activeFolder.value
    const note = await store.createNote(payload)
    if (note) {
      // The store's create does not touch the list — surface the new row
      // immediately (created notes were invisible until a refetch).
      if (!store.notes.some((n) => n.id === note.id)) {
        const { body: _b, pages: _p, ...rest } = note
        store.notes = [
          { ...rest, body_snippet: '' },
          ...store.notes,
        ]
      }
      await store.selectNote(note.id)
    }
  } catch (e) {
    toast.error(`Failed to create note: ${errorMessage(e)}`)
  }
}

function onDeleted() {
  void store.fetchNotes()
  // A deleted row must not linger in the active search result set.
  if (searchQuery.value.trim()) {
    void triggerSearch()
  }
}

async function saveAndClose() {
  if (!editorRef.value) return
  saving.value = true
  try {
    await editorRef.value.saveNow()
  } catch (e) {
    toast.error(`Save failed: ${errorMessage(e)}`)
  } finally {
    saving.value = false
  }
  // doSave swallows its errors (the store toasts them) — a still-dirty
  // editor means the save FAILED; keep it open so nothing is lost.
  if (!editorRef.value?.isDirty) store.currentNote = null
}

async function closeEditor() {
  if (editorRef.value?.isDirty) {
    // A swipe/back can't silently drop a draft — the same dirty-guard the
    // editor applies when switching pages.
    const proceed = await confirm({
      title: 'Discard unsaved changes?',
      message: 'This note has unsaved edits that will be lost.',
      confirmLabel: 'Discard',
    })
    if (!proceed) return
  }
  store.currentNote = null
}

const folderCounts = computed(() => {
  const counts = new Map<number | null, number>()
  for (const n of store.notes) {
    counts.set(n.folder_id, (counts.get(n.folder_id) ?? 0) + 1)
  }
  return counts
})
</script>

<template>
  <div class="flex h-full flex-col bg-surface">
    <!-- Header -->
    <div class="flex items-center gap-2 px-4 pt-3 pb-2">
      <NotebookPen :size="16" class="text-accent shrink-0" aria-hidden="true" />
      <span class="text-[15px] font-semibold text-text-primary">Notes</span>
      <span class="text-[10px] text-text-muted">({{ noteCount }})</span>
      <span class="flex-1" />
      <button
        class="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white shadow-sm active:scale-95"
        aria-label="New note"
        @click="newNote"
      >
        <Plus :size="18" />
      </button>
    </div>

    <!-- Search -->
    <div class="px-4 pb-2">
      <div class="relative">
        <Search
          :size="13"
          class="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted"
          aria-hidden="true"
        />
        <input
          v-model="searchQuery"
          placeholder="Search notes…"
          class="w-full rounded-lg border border-border bg-surface py-2 pl-8 pr-8 text-[13px] text-text-primary outline-none placeholder:text-text-muted focus:border-accent"
        />
        <button
          v-if="searchQuery"
          class="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          <X :size="13" />
        </button>
      </div>
    </div>

    <!-- Folder chip rail (All + roots) -->
    <div class="flex gap-1.5 overflow-x-auto px-4 pb-2 scrollbar-none" role="tablist">
      <button
        class="shrink-0 rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors"
        :class="
          activeFolder === null
            ? 'bg-accent/15 text-accent'
            : 'bg-surface-hover text-text-secondary'
        "
        @click="activeFolder = null"
      >
        All ({{ store.notes.length }})
      </button>
      <button
        v-for="f in rootFolders"
        :key="f.id"
        class="shrink-0 rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors"
        :class="
          activeFolder === f.id
            ? 'bg-accent/15 text-accent'
            : 'bg-surface-hover text-text-secondary'
        "
        @click="activeFolder = f.id"
      >
        {{ f.name }} ({{ folderCounts.get(f.id) ?? 0 }})
      </button>
    </div>

    <!-- Note list -->
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
      <button
        v-for="n in sortedNotes.slice(0, renderLimit)"
        :key="n.id"
        class="mb-1.5 flex w-full flex-col gap-0.5 rounded-lg border border-border bg-editor/30 px-3.5 py-2.5 text-left transition-colors active:bg-surface-hover"
        @click="openNote(n.id)"
      >
        <span class="flex items-center gap-1.5">
          <Pin
            v-if="n.is_pinned"
            :size="11"
            class="shrink-0 text-accent"
            aria-hidden="true"
          />
          <span class="truncate text-[13px] font-medium text-text-primary">
            {{ n.title || 'Untitled' }}
          </span>
        </span>
        <span class="truncate text-[11px] text-text-muted">
          {{ n.body_snippet || 'No content' }}
        </span>
      </button>

      <div
        v-if="noteCount === 0"
        class="flex flex-1 flex-col items-center justify-center gap-3 px-8 pt-16 text-text-muted"
      >
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
          <NotebookPen :size="28" class="text-accent/60" />
        </div>
        <p class="text-sm font-medium text-text-secondary">No notes yet</p>
        <p class="text-center text-xs">Create your first note — it stays on this device.</p>
        <button
          class="mt-1 flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-white active:scale-95"
          @click="newNote"
        >
          <FilePlus2 :size="14" />
          New note
        </button>
      </div>
      <button
        v-if="sortedNotes.length > renderLimit"
        class="mx-auto mb-4 rounded-lg border border-border bg-surface px-4 py-2 text-[12px] font-medium text-text-secondary"
        @click="renderLimit += 60"
      >
        Show more ({{ sortedNotes.length - renderLimit }})
      </button>
      <div class="h-4" />
    </div>

    <!-- Editor sheet: the SAME NoteEditor the desktop right pane hosts. -->
    <Transition name="sheet">
      <div v-if="store.currentNote" class="note-sheet">
        <header class="sheet-bar">
          <button
            class="bar-btn"
            :disabled="saving"
            aria-label="Close editor"
            @click="closeEditor"
          >
            <X :size="20" />
          </button>
          <span class="sheet-title truncate">
            {{ store.currentNote.title || 'Untitled' }}
          </span>
          <button
            class="bar-btn primary"
            :disabled="saving"
            aria-label="Save note"
            @click="saveAndClose"
          >
            <Check :size="20" />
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
          />
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.scrollbar-none {
  scrollbar-width: none;
}
.scrollbar-none::-webkit-scrollbar {
  display: none;
}
.note-sheet {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: var(--bg-primary, #fff);
  padding-top: env(safe-area-inset-top);
}
.sheet-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border, #e2e2e2);
}
.bar-btn {
  background: none;
  border: none;
  padding: 8px;
  color: var(--text-primary, #111);
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.bar-btn.primary {
  color: var(--accent, #2563eb);
}
.sheet-title {
  flex: 1;
  text-align: center;
  font-weight: 600;
  font-size: 14px;
}
.sheet-body {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.sheet-enter-active,
.sheet-leave-active {
  transition: transform 0.22s ease, opacity 0.22s ease;
}
.sheet-enter-from,
.sheet-leave-to {
  transform: translateY(8%);
  opacity: 0;
}
</style>
