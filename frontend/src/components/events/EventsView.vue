<script setup lang="ts">
/**
 * EventsView — the Event Scheduling module.
 *
 * Owns the whole event surface, fully split from the Journal calendar:
 * a month grid (events only) with a Grid/Agenda switch, plus the create/edit
 * modal. The Journal calendar is entries-only; nothing here reads or writes
 * journal entries.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import {
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  List,
  Plus,
} from 'lucide-vue-next'
import type { EventOccurrence } from '../../types'
import { useCalendar } from '../../composables/useCalendar'
import { useEventsStore } from '../../stores/events'
import { todayIsoKey } from '../../composables/useFormat'
import CalendarCell from '../calendar/CalendarCell.vue'
import EventAgenda from '../calendar/EventAgenda.vue'
import EventEditor from '../calendar/EventEditor.vue'
import GoToDateModal from '../common/GoToDateModal.vue'

const cal = useCalendar()
const events = useEventsStore()

const mode = useLocalStorage<'grid' | 'agenda'>('lifelogr-events-mode', 'grid')
const selectedDate = ref<string | null>(null)
const showGoToDate = ref(false)
// Event editor: null = closed; {date} = new on that day; {eventId} = edit.
const editor = ref<{ date?: string | null; eventId?: number } | null>(null)
const agenda = ref<InstanceType<typeof EventAgenda> | null>(null)

const todayStr = computed(() => todayIsoKey())

/** Rendered grid may span 6 weeks — bleed into adjacent months. */
const eventMap = computed<Record<string, EventOccurrence[]>>(() => {
  const map: Record<string, EventOccurrence[]> = {}
  for (const day of cal.grid.value) {
    map[day.dateStr] = events.occurrencesByDate[day.dateStr] ?? []
  }
  return map
})

function loadWindow() {
  // [from, to) covers the rendered grid's first/last cell (may bleed into
  // adjacent months for 6-week layouts).
  const first = cal.grid.value[0]?.dateStr
  const last = cal.grid.value[cal.grid.value.length - 1]?.dateStr
  if (!first || !last) return
  const to = new Date(last + 'T00:00:00')
  to.setDate(to.getDate() + 1)
  void events.fetchWindow(first, to.toISOString().slice(0, 19))
}

onMounted(loadWindow)
watch(() => [cal.year.value, cal.month.value], loadWindow)

// A mutation invalidates whichever surface is visible. The agenda fetches its
// own 90-day window (it never consumes the grid cache), so it reloads through
// its exposed handle; the grid refetches its window.
watch(
  () => events.lastUpdated,
  () => {
    if (mode.value === 'agenda') {
      agenda.value?.reload()
      return
    }
    if (!events.windowStart || !events.windowEnd) return
    void events.fetchWindow(events.windowStart, events.windowEnd)
  },
)

// Switching back to the grid must pull a fresh window (edits made while the
// agenda was open only bumped the store's mutation counter).
watch(mode, (m) => {
  if (m === 'grid') loadWindow()
})

function selectDate(dateStr: string) {
  selectedDate.value = dateStr
}

function newEvent(dateStr?: string) {
  editor.value = { date: dateStr ?? null }
}

function openEvent(eventId: number) {
  selectedDate.value = null
  editor.value = { eventId }
}

async function onGoToDate(dateStr: string) {
  const [y, m] = dateStr.split('-').map(Number)
  cal.year.value = y
  cal.month.value = m
  selectedDate.value = dateStr
}
</script>

<template>
  <div class="flex h-full flex-col">
    <header
      class="flex flex-wrap items-center justify-between gap-y-1 border-b border-border px-4 py-3"
    >
      <div class="flex items-center gap-3">
        <h2 class="flex items-center gap-2 text-lg font-semibold text-text-primary">
          <CalendarDays :size="18" class="text-accent" />
          Event Scheduling
        </h2>
        <!-- Grid / Agenda view switch -->
        <div class="flex rounded-md border border-border overflow-hidden">
          <button
            class="flex items-center gap-1 px-2 py-1 text-[10px] font-medium cursor-pointer transition-colors"
            :class="
              mode === 'grid'
                ? 'bg-accent text-white'
                : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
            "
            title="Month grid"
            @click="mode = 'grid'"
          >
            <Calendar :size="11" />
            Grid
          </button>
          <button
            class="flex items-center gap-1 px-2 py-1 text-[10px] font-medium cursor-pointer transition-colors"
            :class="
              mode === 'agenda'
                ? 'bg-accent text-white'
                : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
            "
            title="Upcoming events list"
            @click="mode = 'agenda'"
          >
            <List :size="11" />
            Agenda
          </button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1">
        <template v-if="mode === 'grid'">
          <span class="mr-1 text-sm font-semibold text-text-primary">
            {{ cal.monthLabel.value }}
          </span>
          <button
            class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
            @click="cal.goToday"
          >
            Today
          </button>
          <button
            class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
            title="Go to date"
            aria-label="Go to date"
            @click="showGoToDate = true"
          >
            <Calendar :size="16" />
          </button>
          <button
            class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
            title="Previous month"
            aria-label="Previous month"
            @click="cal.prevMonth"
          >
            <ChevronLeft :size="18" />
          </button>
          <button
            class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
            title="Next month"
            aria-label="Next month"
            @click="cal.nextMonth"
          >
            <ChevronRight :size="18" />
          </button>
        </template>
        <button
          class="ml-1 flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent/90 cursor-pointer"
          @click="newEvent()"
        >
          <Plus :size="14" />
          New event
        </button>
      </div>
    </header>

    <!-- Agenda mode: chronological upcoming-events list -->
    <EventAgenda
      v-if="mode === 'agenda'"
      ref="agenda"
      empty-hint="Create one with the New event button — it shows up here."
      @open-event="openEvent"
    />

    <!-- Grid mode: month grid of events only -->
    <div v-else class="flex-1 p-3 overflow-auto">
      <div class="grid grid-cols-7 mb-0.5">
        <div
          v-for="d in cal.dayNames"
          :key="d"
          class="text-center text-[11px] font-semibold text-text-muted py-1"
        >
          {{ d }}
        </div>
      </div>

      <div class="grid grid-cols-7 gap-px">
        <CalendarCell
          v-for="day in cal.grid.value"
          :key="day.dateStr"
          :date="day.date"
          :date-str="day.dateStr"
          :is-current-month="day.isCurrentMonth"
          :entries="[]"
          :events="eventMap[day.dateStr] ?? []"
          :show-entries="false"
          :show-events="true"
          :is-today="day.dateStr === todayStr"
          :is-selected="day.dateStr === selectedDate"
          @select-date="selectDate"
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
