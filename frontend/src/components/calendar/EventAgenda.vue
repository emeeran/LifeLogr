<script setup lang="ts">
/**
 * EventAgenda — chronological upcoming-events list (EPIM's Agenda view).
 *
 * Fetches its own 90-day window directly from the API rather than the shared
 * events store, so browsing the agenda never clobbers the month grid's
 * cached window. Groups occurrences by day: Today / Tomorrow / weekday.
 */
import { computed, onMounted, ref } from 'vue'
import { listEventOccurrences } from '../../api/events'
import type { EventOccurrence } from '../../types'
import { todayIsoKey } from '../../composables/useFormat'
import { errorMessage } from '../../utils/errorMessage'
import { CalendarDays, Clock } from 'lucide-vue-next'
import StateBanner from '../common/StateBanner.vue'

const emit = defineEmits<{ openEvent: [eventId: number] }>()

withDefaults(
  defineProps<{
    /** Empty-state hint; each surface explains its own create affordance. */
    emptyHint?: string
  }>(),
  {
    emptyHint:
      'Double-click a calendar day to create one — it shows up here.',
  },
)

const occurrences = ref<EventOccurrence[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

// Recurring occurrences carry their series colour/title only — the API has
// no per-occurrence recurrence flag, so we can't badge repeats here without
// a second fetch; the dot + title + time is the EPIM-agenda core.
interface DayGroup {
  key: string
  label: string
  items: EventOccurrence[]
}

const HORIZON_DAYS = 90

async function load() {
  loading.value = true
  try {
    const today = todayIsoKey()
    const to = new Date()
    to.setDate(to.getDate() + HORIZON_DAYS)
    occurrences.value = await listEventOccurrences(
      `${today}T00:00:00`,
      to.toISOString().slice(0, 19),
    )
    error.value = null
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

onMounted(load)

// Parent surfaces (the Event Scheduling module) refresh after an edit, since
// this list fetches its own window and never consumes the events store cache.
defineExpose({ reload: load })

const groups = computed<DayGroup[]>(() => {
  const map = new Map<string, EventOccurrence[]>()
  for (const occ of occurrences.value) {
    const key = occ.occurrence_start.slice(0, 10)
    ;(map.get(key) ?? map.set(key, []).get(key)!).push(occ)
  }
  const today = todayIsoKey()
  const tomorrow = (() => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    return d.toISOString().slice(0, 10)
  })()
  return [...map.entries()].map(([key, items]) => {
    let label: string
    if (key === today) label = 'Today'
    else if (key === tomorrow) label = 'Tomorrow'
    else {
      const d = new Date(`${key}T12:00:00`)
      label = d.toLocaleDateString(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      })
    }
    return { key, label, items }
  })
})

function timeOf(occ: EventOccurrence): string {
  return occ.all_day ? 'All day' : occ.occurrence_start.slice(11, 16)
}
</script>

<template>
  <div class="flex-1 overflow-auto px-4 py-3">
    <StateBanner v-if="loading" loading="Loading agenda…" />
    <StateBanner v-else-if="error" :error="error" />
    <div v-else-if="groups.length === 0" class="text-center py-16 space-y-2">
      <CalendarDays :size="36" class="mx-auto text-text-muted opacity-40" />
      <p class="text-text-secondary text-sm">No upcoming events</p>
      <p class="text-text-muted text-xs">
        {{ emptyHint }}
      </p>
    </div>

    <div v-else class="space-y-5">
      <section v-for="g in groups" :key="g.key">
        <h3 class="sticky top-0 bg-surface z-10 py-1 text-[11px] font-semibold text-text-secondary uppercase tracking-wide border-b border-border/50">
          {{ g.label }}
          <span class="text-text-muted font-normal normal-case">· {{ g.items.length }}</span>
        </h3>
        <button
          v-for="occ in g.items"
          :key="occ.event_id + occ.occurrence_start"
          class="w-full flex items-center gap-3 px-2 py-2 rounded-md text-left cursor-pointer transition-colors hover:bg-surface-hover"
          @click="emit('openEvent', occ.event_id)"
        >
          <span
            class="w-2.5 h-2.5 rounded-full shrink-0"
            :style="{ backgroundColor: occ.color ?? '#3b82f6' }"
          />
          <span class="flex-1 min-w-0">
            <span class="block text-xs text-text-primary truncate">{{ occ.title }}</span>
          </span>
          <span class="flex items-center gap-1 text-[11px] text-text-muted shrink-0">
            <Clock :size="11" />
            {{ timeOf(occ) }}
          </span>
        </button>
      </section>
    </div>
  </div>
</template>
