<script setup lang="ts">
import { computed, ref } from 'vue'
import type { CalendarEntryResponse, EventOccurrence } from '../../types'
import EntryPicker from './EntryPicker.vue'

const props = defineProps<{
  date: number
  dateStr: string
  isCurrentMonth: boolean
  entries: CalendarEntryResponse[]
  events: EventOccurrence[]
  showEntries: boolean
  showEvents: boolean
  isToday: boolean
  isSelected: boolean
}>()

const emit = defineEmits<{
  selectDate: [dateStr: string]
  openEntry: [entryId: number]
  openNewEntry: [dateStr: string]
  openEvent: [eventId: number]
  newEvent: [dateStr: string]
}>()

const showPicker = ref(false)

const MAX_CHIPS = 8
const visibleEvents = computed(() => props.events.slice(0, MAX_CHIPS))
const hiddenEventCount = computed(() =>
  Math.max(0, props.events.length - MAX_CHIPS),
)

// Single click selects (highlights) the date AND opens it: the entry if
// there's one, the picker if there are several, or a new-entry editor
// pre-filled with this date if there are none. Chips handle their own clicks
// (stop) so an event tap never opens a journal entry. Double-click on the
// cell creates an event (EPIM idiom).
function handleClick() {
  emit('selectDate', props.dateStr)
  if (!props.showEntries) {
    // Events-only mode: an empty click starts a new event.
    if (props.events.length === 0) emit('newEvent', props.dateStr)
    return
  }
  if (props.entries.length > 1) {
    showPicker.value = true
  } else if (props.entries.length === 1) {
    emit('openEntry', props.entries[0].id)
  } else {
    emit('openNewEntry', props.dateStr)
  }
}

function handleOpenEntry(entryId: number) {
  showPicker.value = false
  emit('openEntry', entryId)
}

function handleNewEntry(dateStr: string) {
  showPicker.value = false
  emit('openNewEntry', dateStr)
}

const hasContent = computed(() =>
  (props.showEntries && props.entries.length > 0) ||
  (props.showEvents && props.events.length > 0),
)
</script>

<template>
  <div
    class="relative min-h-[60px] border border-border/50 rounded-sm p-1.5 cursor-pointer transition-colors duration-150"
    :class="[
      isCurrentMonth
        ? hasContent
          ? 'bg-accent/5'
          : 'bg-surface'
        : hasContent
          ? 'bg-accent/5'
          : 'bg-sidebar/50',
      isToday && !isSelected ? 'ring-2 ring-green-500 bg-green-500/10' : '',
      isSelected ? 'ring-2 ring-red-500 bg-red-500/10' : '',
      'hover:bg-surface-hover',
    ]"
    @click="handleClick"
    @dblclick.stop="showEvents && emit('newEvent', dateStr)"
  >
    <span
      class="text-[11px] font-semibold"
      :class="[
        isCurrentMonth ? 'text-text-primary' : 'text-text-muted',
        isToday ? 'text-green-600' : '',
      ]"
    >
      {{ date }}
    </span>

    <!-- Entry preview -->
    <div
      v-if="showEntries && entries.length > 0"
      class="mt-0.5 w-full rounded-sm overflow-hidden"
    >
      <p class="text-[10px] text-text-secondary/90 leading-snug line-clamp-2">
        {{
          entries[0].title ||
          (entries[0].is_encrypted ? 'Encrypted' : 'Journal entry')
        }}
      </p>
    </div>

    <!-- Entry count badge -->
    <div
      v-if="showEntries && entries.length > 1"
      class="absolute bottom-1 right-1 bg-accent text-white text-[9px] font-medium rounded-full w-4 h-4 flex items-center justify-center"
    >
      {{ entries.length }}
    </div>

    <!-- Event dots: one coloured dot per event; hover reveals the title -->
    <div v-if="showEvents && events.length" class="mt-1 flex flex-wrap items-center gap-1">
      <span
        v-for="occ in visibleEvents"
        :key="occ.event_id + occ.occurrence_start"
        class="relative group"
      >
        <button
          class="block w-2.5 h-2.5 rounded-full cursor-pointer transition-transform hover:scale-125"
          :style="{ backgroundColor: occ.color ?? '#3b82f6' }"
          :title="occ.title"
          :aria-label="occ.title"
          @click.stop="emit('openEvent', occ.event_id)"
        />
        <!-- Hover tooltip: title (+ time for timed events) -->
        <span
          class="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 z-30 hidden group-hover:flex items-center gap-1.5 whitespace-nowrap px-2 py-1 rounded-md bg-surface border border-border shadow-xl"
        >
          <span
            class="w-1.5 h-1.5 rounded-full shrink-0"
            :style="{ backgroundColor: occ.color ?? '#3b82f6' }"
          />
          <span class="text-[10px] font-medium text-text-primary">{{ occ.title }}</span>
          <span v-if="!occ.all_day" class="text-[10px] text-text-muted">
            {{ occ.occurrence_start.slice(11, 16) }}
          </span>
        </span>
      </span>
      <span
        v-if="hiddenEventCount > 0"
        class="text-[9px] text-text-muted leading-none"
        title="More events on this day"
      >
        +{{ hiddenEventCount }}
      </span>
    </div>

    <!-- Multi-entry picker -->
    <EntryPicker
      v-if="showPicker"
      :entries="entries"
      :date-str="dateStr"
      @open-entry="handleOpenEntry"
      @new-entry="handleNewEntry"
      @close="showPicker = false"
    />
  </div>
</template>
