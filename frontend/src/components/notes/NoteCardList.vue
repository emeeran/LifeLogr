<script setup lang="ts">
/**
 * NoteCardList — virtualized note rows with a preview: title, snippet, date,
 * tags, colour, pin/lock. Shared by the desktop rail's List mode and the
 * mobile Notes screen (larger rows there). Search hits are highlighted.
 *
 * Secondary actions: right-click (desktop) or long-press (touch) emits `menu`.
 */
import { computed, ref } from 'vue'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { Lock, Pin } from 'lucide-vue-next'
import { useLongPress } from '../../composables/useLongPress'
import { highlightParts, plainSnippet, shortDate } from '../../utils/noteMarkdown'
import { noteColorValue } from '../../utils/noteColors'
import { useNoteColourStyle } from '../../composables/useNoteColourStyle'
import { isMobile } from '../../utils/runtime'
import type { NoteListItem } from '../../types'

const props = withDefaults(
  defineProps<{
    notes: NoteListItem[]
    activeId?: number | null
    query?: string
    /** Touch sizing (mobile). */
    large?: boolean
    /** Notebook name per id, shown on each row when listing across notebooks. */
    folderNames?: Map<number, string> | null
    /** Fallback tint from the note's notebook. */
    folderColor?: (folderId: number | null) => string | null
  }>(),
  { activeId: null, query: '', large: false, folderNames: null, folderColor: undefined },
)
const emit = defineEmits<{
  open: [id: number]
  menu: [note: NoteListItem, x: number, y: number]
}>()

const scrollEl = ref<HTMLElement | null>(null)
const rowHeight = computed(() => (props.large ? 84 : 66))
const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.notes.length,
    getScrollElement: () => scrollEl.value,
    estimateSize: () => rowHeight.value,
    overscan: 8,
  })),
)

// Band mode (Settings → Appearance) tints the whole card, desktop only.
const { band: bandPref } = useNoteColourStyle()
const band = computed(() => bandPref.value && !isMobile)

function tint(n: NoteListItem): string | null {
  return noteColorValue(n.color) ?? props.folderColor?.(n.folder_id) ?? null
}
function snippet(n: NoteListItem): string {
  if (n.is_encrypted) return 'Encrypted'
  return plainSnippet(n.body_snippet, n.title) || 'No content'
}
function meta(n: NoteListItem): string {
  const parts = [shortDate(n.updated_at)]
  const folder = n.folder_id != null ? props.folderNames?.get(n.folder_id) : null
  if (folder) parts.push(folder)
  return parts.filter(Boolean).join(' · ')
}

let pressed: NoteListItem | null = null
const longPress = useLongPress((x, y) => {
  if (pressed) emit('menu', pressed, x, y)
})
function onPointerdown(n: NoteListItem, e: PointerEvent) {
  pressed = n
  longPress.handlers.pointerdown(e)
}
function onClick(n: NoteListItem, e: MouseEvent) {
  if (longPress.consumeClick(e)) return
  emit('open', n.id)
}
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const rows = Array.from(scrollEl.value?.querySelectorAll<HTMLElement>('.note-card') ?? [])
  const i = rows.indexOf(document.activeElement as HTMLElement)
  const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)]
  if (next) {
    e.preventDefault()
    next.focus()
  }
}
</script>

<template>
  <div
    ref="scrollEl"
    class="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain"
    :class="large ? 'px-3 pb-24' : 'px-1.5 py-1'"
    role="listbox"
    aria-label="Notes"
    @keydown="onKeydown"
  >
    <div :style="{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }">
      <div
        v-for="vr in virtualizer.getVirtualItems()"
        :key="notes[vr.index].id"
        :style="{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: `${rowHeight}px`,
          transform: `translateY(${vr.start}px)`,
          paddingBottom: large ? '6px' : '2px',
        }"
      >
        <button
          class="note-card"
          :class="{
            large,
            active: notes[vr.index].id === activeId,
            banded: band && !!tint(notes[vr.index]),
          }"
          role="option"
          :aria-selected="notes[vr.index].id === activeId"
          :style="tint(notes[vr.index]) ? { '--card-tint': tint(notes[vr.index])! } : undefined"
          @click="onClick(notes[vr.index], $event)"
          @contextmenu.prevent="emit('menu', notes[vr.index], $event.clientX, $event.clientY)"
          @pointerdown="onPointerdown(notes[vr.index], $event)"
          @pointermove="longPress.handlers.pointermove"
          @pointerup="longPress.handlers.pointerup"
          @pointercancel="longPress.handlers.pointercancel"
          @pointerleave="longPress.handlers.pointerleave"
        >
          <span class="row1">
            <Pin v-if="notes[vr.index].is_pinned" :size="large ? 12 : 10" class="shrink-0 text-accent" aria-label="Pinned" />
            <span class="title">
              <template v-for="(p, i) in highlightParts(notes[vr.index].title?.trim() || 'Untitled', query)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template>
              </template>
            </span>
            <Lock v-if="notes[vr.index].is_encrypted" :size="large ? 12 : 10" class="shrink-0 text-text-muted" aria-label="Encrypted" />
            <span class="date">{{ meta(notes[vr.index]) }}</span>
          </span>
          <span class="snippet">
            <template v-for="(p, i) in highlightParts(snippet(notes[vr.index]), query)" :key="i">
              <mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template>
            </template>
          </span>
          <span v-if="notes[vr.index].tags.length" class="tags">
            <span v-for="t in notes[vr.index].tags.slice(0, 3)" :key="t.id" class="tag">#{{ t.name }}</span>
            <span v-if="notes[vr.index].tags.length > 3" class="tag">+{{ notes[vr.index].tags.length - 3 }}</span>
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.note-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  width: 100%;
  height: 100%;
  padding: 6px 8px 6px 11px;
  border-radius: 6px;
  text-align: left;
  position: relative;
  overflow: hidden;
  color: var(--color-text-secondary);
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition: background-color 0.15s;
}
.note-card::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 2px;
  background: var(--card-tint, transparent);
}
.note-card:hover,
.note-card:focus-visible {
  background-color: var(--color-surface-hover);
  outline: none;
}
.note-card.active {
  background-color: color-mix(in srgb, var(--color-accent) 14%, transparent);
}
/* Band mode: a tinted card behind the name; the ::before edge stays solid.
   A background-image, so hover/active background-colours still show. */
.note-card.banded {
  background-image: linear-gradient(
    color-mix(in srgb, var(--card-tint) 14%, transparent),
    color-mix(in srgb, var(--card-tint) 14%, transparent)
  );
}
.note-card.large {
  padding: 10px 12px 10px 15px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-editor) 40%, transparent);
}
.note-card.large:active {
  background: var(--color-surface-hover);
}
.row1 {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-primary);
}
.large .title {
  font-size: 15px;
}
.date {
  flex-shrink: 0;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.large .date {
  font-size: 12px;
}
.snippet {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--color-text-muted);
}
.large .snippet {
  font-size: 13px;
}
.tags {
  display: flex;
  gap: 4px;
  overflow: hidden;
}
.tag {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--color-accent);
  opacity: 0.85;
}
.large .tag {
  font-size: 11px;
}
mark {
  background: color-mix(in srgb, var(--color-accent) 28%, transparent);
  color: inherit;
  border-radius: 2px;
}
</style>
