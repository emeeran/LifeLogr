<script setup lang="ts">
import { onMounted, onUnmounted, watch, computed, ref } from 'vue'
import type { EventOccurrence } from '../../types'
import { useCalendar } from '../../composables/useCalendar'
import { useEntriesStore } from '../../stores/entries'
import { useEventsStore } from '../../stores/events'
import { useUiStore } from '../../stores/ui'
import { useTagsStore } from '../../stores/tags'
import { todayIsoKey } from '../../composables/useFormat'
import CalendarHeader from './CalendarHeader.vue'
import CalendarCell from './CalendarCell.vue'
import EventEditor from './EventEditor.vue'
import EventAgenda from './EventAgenda.vue'
import GoToDateModal from '../common/GoToDateModal.vue'
import { Tag, X } from 'lucide-vue-next'

const cal = useCalendar()
const entries = useEntriesStore()
const events = useEventsStore()
const ui = useUiStore()
const tagsStore = useTagsStore()
const filterTagId = ref<number | null>(null)
const showTagMenu = ref(false)
const tagMenuRoot = ref<HTMLElement | null>(null)
const selectedDate = ref<string | null>(null)
const showGoToDate = ref(false)
// Event editor: null = closed; {date} = new on that day; {eventId} = edit.
const editor = ref<{ date?: string; eventId?: number } | null>(null)
// Layer + view mode live in the header (persisted); grid reads via template
// ref — the header exposes `layer` and `mode`.
const header = ref<InstanceType<typeof CalendarHeader> | null>(null)
const layer = computed(
  () => header.value?.layer ?? ('both' as 'entries' | 'events' | 'both'),
)
const mode = computed(() => header.value?.mode ?? ('grid' as 'grid' | 'agenda'))

onMounted(() => tagsStore.fetchTree())

const activeTagName = computed(() => {
  if (filterTagId.value === null) return null
  return tagsStore.tags.find((t) => t.id === filterTagId.value)?.name ?? null
})

const todayStr = computed(() => todayIsoKey())

// Tag-filter dropdown dismissal — the codebase's popover pattern
// (NoteColorPicker / FolderMovePicker): document listeners registered while
// the menu is open, removed on close/unmount, outside clicks and Escape
// close it. The panel's own `@click.stop` only stops bubbling; without these,
// the dropdown never closed on outside click or Esc.
function onTagMenuPointer(e: Event) {
  if (!showTagMenu.value) return
  if (
    tagMenuRoot.value &&
    e.target instanceof Node &&
    tagMenuRoot.value.contains(e.target)
  ) {
    return
  }
  showTagMenu.value = false
}

function onTagMenuKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && showTagMenu.value) {
    e.stopPropagation()
    showTagMenu.value = false
  }
}

watch(showTagMenu, (isOpen) => {
  if (isOpen) {
    document.addEventListener('pointerdown', onTagMenuPointer, true)
    document.addEventListener('keydown', onTagMenuKeydown, true)
  } else {
    document.removeEventListener('pointerdown', onTagMenuPointer, true)
    document.removeEventListener('keydown', onTagMenuKeydown, true)
  }
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onTagMenuPointer, true)
  document.removeEventListener('keydown', onTagMenuKeydown, true)
})

/** Day-cell titles come from the body's first line and can carry the literal
 *  two-character `\n` sequence (AI output, pasted JSON, imports). CalendarCell
 *  renders `title` verbatim, so normalize here, at the grid's view model. */
function plainTitle(title: string | null): string | null {
  return title === null ? null : title.replace(/\\n/g, ' ')
}

const entryMap = computed(() => {
  if (layer.value === 'events') return {}
  const map: Record<string, typeof entries.calendarEntries> = {}
  for (const e of entries.calendarEntries) {
    if (filterTagId.value !== null) {
      if (!e.tags.some((t) => t.id === filterTagId.value)) continue
    }
    const key = e.entry_date
    ;(map[key] ??= []).push({ ...e, title: plainTitle(e.title) })
  }
  return map
})

/** The rendered grid may span 6 weeks — bleed ±7 days around the month. */
const eventMap = computed<Record<string, EventOccurrence[]>>(() => {
  if (layer.value === 'entries') return {}
  const map: Record<string, EventOccurrence[]> = {}
  for (const day of cal.grid.value) {
    map[day.dateStr] = events.occurrencesByDate[day.dateStr] ?? []
  }
  return map
})

function loadMonth() {
  entries.fetchCalendarMonth(cal.year.value, cal.month.value)
  // [from, to) covers the rendered grid's first/last cell (may bleed into
  // adjacent months for 6-week layouts).
  const first = cal.grid.value[0]?.dateStr
  const last = cal.grid.value[cal.grid.value.length - 1]?.dateStr
  if (first && last) {
    const to = new Date(last + 'T00:00:00')
    to.setDate(to.getDate() + 1)
    void events.fetchWindow(first, to.toISOString().slice(0, 19))
  }
}

onMounted(loadMonth)
watch(() => [cal.year.value, cal.month.value], loadMonth)
// `lastUpdated` bumps on EVERY save / upload / editor close — refetching the
// month on each one is a needless round-trip storm. Debounce it.
let refreshTimer: ReturnType<typeof setTimeout> | null = null
watch(() => entries.lastUpdated, () => {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(loadMonth, 800)
})
// Events change only through the editor (create/update/delete) — refetch
// immediately, it's one request per explicit action.
watch(
  () => events.lastUpdated,
  () => {
    if (!events.windowStart || !events.windowEnd) return
    void events.fetchWindow(events.windowStart, events.windowEnd)
  },
)
onUnmounted(() => {
  if (refreshTimer) clearTimeout(refreshTimer)
})

function selectDate(dateStr: string) {
  // Single-click only highlights the date; opening happens on double-click.
  selectedDate.value = dateStr
}

function openEntry(entryId: number) {
  selectedDate.value = null // entry selected, not date
  ui.requestEdit(entryId)
}

function openNewEntry(dateStr: string) {
  selectedDate.value = dateStr
  ui.requestNewEntry(dateStr)
}

function openEvent(eventId: number) {
  selectedDate.value = null
  editor.value = { eventId }
}

function newEvent(dateStr: string) {
  selectedDate.value = dateStr
  editor.value = { date: dateStr }
}

// Go-to-Date both navigates the grid AND opens the picked date — same
// resolution as clicking a cell: its entry, the picker if several, or a
// new-entry editor if none.
async function onGoToDate(dateStr: string) {
  const [y, m] = dateStr.split('-').map(Number)
  cal.year.value = y
  cal.month.value = m
  await entries.fetchCalendarMonth(y, m)
  const dayEntries = entries.calendarEntries.filter(
    (e) => e.entry_date === dateStr,
  )
  if (dayEntries.length === 1) {
    ui.requestEdit(dayEntries[0].id)
  } else if (dayEntries.length > 1) {
    // Multi-entry date: highlight it and let the user click once to get the
    // picker (the cell knows the entries for that date).
    selectedDate.value = dateStr
  } else {
    ui.requestNewEntry(dateStr)
  }
}
</script>

<template>
  <div class="flex flex-col h-full">
    <CalendarHeader
      ref="header"
      :label="cal.monthLabel.value"
      @prev="cal.prevMonth"
      @next="cal.nextMonth"
      @today="cal.goToday"
      @goto="showGoToDate = true"
    />

    <!-- Tag filter -->
    <div
      v-if="tagsStore.tags.length"
      ref="tagMenuRoot"
      class="px-3 py-1 flex items-center gap-1.5 border-b border-border/50 relative"
    >
      <button
        class="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors"
        :class="
          filterTagId !== null
            ? 'bg-accent text-white'
            : 'bg-surface-hover text-text-secondary hover:text-text-primary'
        "
        @click="showTagMenu = !showTagMenu"
      >
        <Tag :size="11" />
        <span v-if="activeTagName">#{{ activeTagName }}</span>
        <span v-else>Tags</span>
      </button>
      <button
        v-if="filterTagId !== null"
        class="text-text-muted hover:text-text-primary cursor-pointer"
        @click="filterTagId = null"
        title="Clear filter"
      >
        <X :size="12" />
      </button>

      <!-- Tag dropdown list -->
      <div
        v-if="showTagMenu"
        class="absolute top-full left-3 mt-1 bg-surface border border-border rounded-lg shadow-xl py-1 min-w-[140px] max-h-[200px] overflow-y-auto z-50"
        @click.stop
      >
        <button
          v-for="tag in tagsStore.tags"
          :key="tag.id"
          class="w-full text-left px-3 py-1 text-[11px] cursor-pointer transition-colors"
          :class="
            filterTagId === tag.id
              ? 'bg-accent/15 text-accent'
              : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          "
          @click="filterTagId = tag.id; showTagMenu = false"
        >
          #{{ tag.name }}
        </button>
        <div class="border-t border-border my-0.5" />
        <button
          class="w-full text-left px-3 py-1 text-[11px] text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
          @click="filterTagId = null; showTagMenu = false"
        >
          Show all
        </button>
      </div>
    </div>

    <!-- Agenda mode: chronological upcoming-events list instead of the grid -->
    <EventAgenda
      v-if="mode === 'agenda'"
      @open-event="openEvent"
    />
    <div v-else class="flex-1 p-3 overflow-auto">
      <!-- Day name headers -->
      <div class="grid grid-cols-7 mb-0.5">
        <div
          v-for="d in cal.dayNames"
          :key="d"
          class="text-center text-[11px] font-semibold text-text-muted py-1"
        >
          {{ d }}
        </div>
      </div>

      <!-- Calendar grid -->
      <div class="grid grid-cols-7 gap-px">
        <CalendarCell
          v-for="day in cal.grid.value"
          :key="day.dateStr"
          :date="day.date"
          :date-str="day.dateStr"
          :is-current-month="day.isCurrentMonth"
          :entries="entryMap[day.dateStr] ?? []"
          :events="eventMap[day.dateStr] ?? []"
          :show-entries="layer !== 'events'"
          :show-events="layer !== 'entries'"
          :is-today="day.dateStr === todayStr"
          :is-selected="day.dateStr === selectedDate"
          @select-date="selectDate"
          @open-entry="openEntry"
          @open-new-entry="openNewEntry"
          @open-event="openEvent"
          @new-event="newEvent"
        />
      </div>
    </div>

    <GoToDateModal v-model="showGoToDate" @select="onGoToDate" />
    <EventEditor
      v-if="editor"
      :date="editor.date ?? null"
      :event-id="editor.eventId ?? null"
      @close="editor = null"
    />
  </div>
</template>
