<script setup lang="ts">
/**
 * NotePageTabs — the note's page tabs (EPIM-style leaves).
 *
 * One action menu serves both platforms: right-click (desktop) or long-press
 * (touch) opens Rename · Colour · Move left/right · Delete. Desktop keeps the
 * shortcuts it had (double-click rename, drag to reorder).
 */
import { computed, ref } from 'vue'
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2, X } from 'lucide-vue-next'
import ActionMenu, { type ActionMenuItem } from '../common/ActionMenu.vue'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { useLongPress } from '../../composables/useLongPress'
import { errorMessage } from '../../utils/errorMessage'
import {
  COLOR_SWATCHES,
  colorPatchValue,
  noteColorValue,
  pageTint,
} from '../../utils/noteColors'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import { isMobile } from '../../utils/runtime'
import type { NoteResponse, NotePageResponse } from '../../types'

const props = defineProps<{
  note: NoteResponse
  activePageId: number | null
}>()
const emit = defineEmits<{
  select: [id: number | null]
  add: []
  remove: [id: number]
  renamed: [id: number, title: string]
}>()

const store = useNotesStore()
const toast = useToastStore()

// Colour labels as bands (Settings → Appearance): every leaf gets a tinted
// band, and the Main tab carries the note's own colour (else its notebook's).
// Bands are desktop-only; the phone keeps the dots.
const { band: bandPref } = useNoteColourStyle()
const band = computed(() => bandPref.value && !isMobile)
const mainTint = computed(
  () =>
    noteColorValue(props.note.color) ??
    noteColorValue(store.folders.find((f) => f.id === props.note.folder_id)?.color),
)

// ── Inline rename ────────────────────────────────────────────────────────────
const editingPageId = ref<number | null>(null)
const editingTitle = ref('')
const vFocus = { mounted: (el: HTMLInputElement) => (el.focus(), el.select()) }
function startRename(p: NotePageResponse) {
  editingPageId.value = p.id
  editingTitle.value = p.title ?? ''
}
async function commitRename() {
  const id = editingPageId.value
  editingPageId.value = null
  const newTitle = editingTitle.value
  if (id == null || newTitle.trim() === '') return
  try {
    await store.updatePage(id, { title: newTitle })
    emit('renamed', id, newTitle)
  } catch {
    /* the store already toasted the failure */
  }
}

// ── Reorder ──────────────────────────────────────────────────────────────────
function reorder(ids: number[]) {
  void store.reorderPages(ids.map((id, i) => ({ id, sort_order: i })))
}
let dragPageId: number | null = null
function onDragStart(e: DragEvent, id: number) {
  dragPageId = id
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDrop(e: DragEvent, targetId: number) {
  e.preventDefault()
  const fromId = dragPageId
  dragPageId = null
  if (fromId == null || fromId === targetId) return
  const ids = props.note.pages.map((p) => p.id)
  const from = ids.indexOf(fromId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0) return
  const [moved] = ids.splice(from, 1)
  ids.splice(to, 0, moved)
  reorder(ids)
}
function shift(id: number, delta: -1 | 1) {
  const ids = props.note.pages.map((p) => p.id)
  const i = ids.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= ids.length) return
  ;[ids[i], ids[j]] = [ids[j], ids[i]]
  reorder(ids)
}

// ── Action menu (right-click / long-press) ───────────────────────────────────
const menu = ref<{ page: NotePageResponse; x: number; y: number } | null>(null)
function openMenu(p: NotePageResponse, x: number, y: number) {
  menu.value = { page: p, x, y }
}
const menuItems = computed<ActionMenuItem[]>(() => {
  const m = menu.value
  if (!m) return []
  const idx = props.note.pages.findIndex((p) => p.id === m.page.id)
  return [
    { id: 'rename', label: 'Rename', icon: Pencil },
    {
      id: 'color',
      label: 'Tab colour',
      swatches: [...COLOR_SWATCHES],
      swatchValue: noteColorValue(m.page.color) ?? '',
    },
    { id: 'left', label: 'Move left', icon: ArrowLeft, disabled: idx <= 0 },
    {
      id: 'right',
      label: 'Move right',
      icon: ArrowRight,
      disabled: idx < 0 || idx >= props.note.pages.length - 1,
    },
    { id: 'delete', label: 'Delete page', icon: Trash2, danger: true },
  ]
})
async function onMenuSelect(id: string) {
  const page = menu.value?.page
  menu.value = null
  if (!page) return
  if (id === 'rename') return startRename(page)
  if (id === 'left') return shift(page.id, -1)
  if (id === 'right') return shift(page.id, 1)
  if (id === 'delete') return emit('remove', page.id)
  if (id.startsWith('color:')) {
    try {
      await store.updatePage(page.id, { color: colorPatchValue(id.slice(6)) })
    } catch (e) {
      toast.error(`Couldn't set tab colour: ${errorMessage(e)}`)
    }
  }
}

// One long-press tracker per tab (the pressed page is captured on pointerdown).
let pressedPage: NotePageResponse | null = null
const longPress = useLongPress((x, y) => {
  if (pressedPage) openMenu(pressedPage, x, y)
})
function onTabPointerdown(p: NotePageResponse, e: PointerEvent) {
  pressedPage = p
  longPress.handlers.pointerdown(e)
}
function onTabClick(p: NotePageResponse, e: MouseEvent) {
  if (longPress.consumeClick(e)) return
  emit('select', p.id)
}
</script>

<template>
  <div
    class="page-tabs"
    :class="{ touch: isMobile, band }"
    role="tablist"
    aria-label="Pages"
  >
    <button
      class="ptab"
      role="tab"
      :aria-selected="activePageId === null"
      :class="{ active: activePageId === null, tinted: band && !!mainTint }"
      :style="band && mainTint ? { '--ptab-color': mainTint } : undefined"
      title="Main page"
      @click="emit('select', null)"
    >
      <span class="truncate">{{ note.title?.trim() || 'Main' }}</span>
    </button>
    <div
      v-for="p in note.pages"
      :key="p.id"
      class="ptab"
      role="tab"
      :aria-selected="activePageId === p.id"
      tabindex="0"
      :class="{ active: activePageId === p.id, tinted: band }"
      :style="{ '--ptab-color': pageTint(p) }"
      :draggable="!isMobile && editingPageId !== p.id"
      :title="
        isMobile
          ? undefined
          : 'Click to open · double-click to rename · right-click for more · drag to reorder'
      "
      @click="onTabClick(p, $event)"
      @keydown.enter.self="emit('select', p.id)"
      @dblclick="!isMobile && startRename(p)"
      @contextmenu.prevent="openMenu(p, $event.clientX, $event.clientY)"
      @pointerdown="onTabPointerdown(p, $event)"
      @pointermove="longPress.handlers.pointermove"
      @pointerup="longPress.handlers.pointerup"
      @pointercancel="longPress.handlers.pointercancel"
      @pointerleave="longPress.handlers.pointerleave"
      @dragstart="onDragStart($event, p.id)"
      @dragover.prevent
      @drop="onDrop($event, p.id)"
    >
      <input
        v-if="editingPageId === p.id"
        v-model="editingTitle"
        v-focus
        class="rename-input"
        aria-label="Page title"
        @click.stop
        @blur="commitRename"
        @keydown.enter.prevent="commitRename"
        @keydown.esc.prevent="editingPageId = null"
      />
      <template v-else>
        <span v-if="!band" class="ptab-dot" :style="{ background: pageTint(p) }" />
        <span class="truncate">{{ p.title?.trim() || 'Untitled' }}</span>
        <button
          v-if="!isMobile"
          class="ptab-x"
          title="Delete page"
          aria-label="Delete page"
          @click.stop="emit('remove', p.id)"
        >
          <X :size="11" />
        </button>
      </template>
    </div>
    <button
      class="ptab ptab-add"
      :title="note.is_encrypted ? 'Unlock the note to add pages' : 'Add page'"
      aria-label="Add page"
      :disabled="note.is_encrypted"
      @click="emit('add')"
    >
      <Plus :size="13" />
    </button>
    <ActionMenu
      v-if="menu"
      :items="menuItems"
      :x="menu.x"
      :y="menu.y"
      :title="menu.page.title?.trim() || 'Untitled page'"
      @select="onMenuSelect"
      @close="menu = null"
    />
  </div>
</template>

<style scoped>
.page-tabs {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 4px 8px 0;
  border-bottom: 1px solid var(--color-border);
  overflow-x: auto;
  scrollbar-width: none;
}
.page-tabs::-webkit-scrollbar {
  display: none;
}
.ptab {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  max-width: 170px;
  padding: 4px 9px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  font-size: 11px;
  color: var(--color-text-muted);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition:
    background-color 0.15s,
    color 0.15s;
}
.touch .ptab {
  min-height: 36px;
  padding: 6px 12px;
  font-size: 13px;
  max-width: 200px;
}
.ptab:hover {
  background-color: var(--color-surface-hover);
  color: var(--color-text-primary);
}
.ptab.active {
  background: var(--color-surface);
  border-color: var(--color-border);
  color: var(--color-text-primary);
  font-weight: 500;
  margin-bottom: -1px;
  box-shadow: inset 0 2px 0 var(--ptab-color, var(--color-accent));
}
/* Band mode: each leaf is a tinted tab with a solid colour edge on top. The
   tint is a background-image so hover/active background-colours still show. */
.ptab.tinted {
  background-image: linear-gradient(
    color-mix(in srgb, var(--ptab-color) 18%, transparent),
    color-mix(in srgb, var(--ptab-color) 18%, transparent)
  );
  box-shadow: inset 0 3px 0 var(--ptab-color);
  color: var(--color-text-secondary);
}
.ptab.tinted.active {
  background-color: var(--color-surface);
  background-image: linear-gradient(
    color-mix(in srgb, var(--ptab-color) 28%, transparent),
    color-mix(in srgb, var(--ptab-color) 28%, transparent)
  );
  color: var(--color-text-primary);
}
.ptab-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 9999px;
}
.ptab-x {
  display: flex;
  border-radius: 3px;
  padding: 1px;
  opacity: 0;
  color: var(--color-text-muted);
}
.ptab:hover .ptab-x,
.ptab.active .ptab-x,
.ptab-x:focus-visible {
  opacity: 1;
}
.ptab-x:hover {
  color: var(--color-danger, #ef4444);
  background: var(--color-surface-hover);
}
.ptab-add {
  padding: 4px 6px;
}
.ptab-add:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.rename-input {
  width: 110px;
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--color-accent);
  outline: none;
  font-size: inherit;
  color: var(--color-text-primary);
}
</style>
