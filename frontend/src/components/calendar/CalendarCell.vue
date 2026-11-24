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

const MAX_CHIPS = 3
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
    @dblclick.stop="emit('newEvent', dateStr)"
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

    <!-- Event chips (EPIM-style: colour swatch + truncated title) -->
    <div v-if="showEvents && events.length" class="mt-0.5 space-y-0.5">
      <button
        v-for="occ in visibleEvents"
        :key="occ.event_id + occ.occurrence_start"
        class="flex items-center gap-1 w-full text-left px-1 py-px rounded-sm text-[9px] leading-snug cursor-pointer transition-colors"
        :class="occ.all_day ? 'bg-accent/20 text-accent' : 'bg-surface-hover text-text-primary hover:bg-accent/20'"
        :title="occ.title"
        @click.stop="emit('openEvent', occ.event_id)"
      >
        <span
          class="w-1.5 h-1.5 rounded-full shrink-0"
          :style="{ backgroundColor: occ.color ?? '#3b82f6' }"
        />
        <span class="truncate">{{ occ.title }}</span>
        <span v-if="!occ.all_day" class="text-text-muted shrink-0">
          {{ occ.occurrence_start.slice(11, 16) }}
        </span>
      </button>
      <span
        v-if="hiddenEventCount > 0"
        class="block text-[9px] text-text-muted"
        title="More events on this day"
      >
        +{{ hiddenEventCount }} more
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
