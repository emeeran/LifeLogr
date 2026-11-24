<script setup lang="ts">
import { ChevronLeft, ChevronRight, Calendar, List } from 'lucide-vue-next'
import { useLocalStorage } from '@vueuse/core'

defineProps<{ label: string }>()
const emit = defineEmits<{ prev: []; next: []; today: []; goto: [] }>()

// Layer toggle (plan D1): the grid renders entries, events, or both.
// Persisted like the other view prefs. `mode` switches the month grid for
// the Agenda list (EPIM's agenda-style view).
const layer = useLocalStorage<'entries' | 'events' | 'both'>('lifelogr-cal-layer', 'both')
const mode = useLocalStorage<'grid' | 'agenda'>('lifelogr-cal-mode', 'grid')
defineExpose({ layer, mode })
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-y-1 px-4 py-3 border-b border-border"
  >
    <h2 class="text-lg font-semibold text-text-primary">{{ label }}</h2>
    <div class="flex flex-wrap items-center gap-1">
      <!-- Grid / Agenda view switch -->
      <div class="flex mr-2 rounded-md border border-border overflow-hidden">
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
      <!-- Entries / Events / Both toggle -->
      <div class="flex mr-2 rounded-md border border-border overflow-hidden">
        <button
          v-for="opt in [
            { v: 'entries', label: 'Entries' },
            { v: 'events', label: 'Events' },
            { v: 'both', label: 'Both' },
          ]"
          :key="opt.v"
          class="px-2 py-1 text-[10px] font-medium cursor-pointer transition-colors"
          :class="
            layer === opt.v
              ? 'bg-accent text-white'
              : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          "
          @click="layer = opt.v as 'entries' | 'events' | 'both'"
        >
          {{ opt.label }}
        </button>
      </div>
      <button
        class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        @click="emit('today')"
      >
        Today
      </button>
      <button
        class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        title="Go to date"
        aria-label="Go to date"
        @click="emit('goto')"
      >
        <Calendar :size="16" />
      </button>
      <button
        class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        title="Previous month"
        aria-label="Previous month"
        @click="emit('prev')"
      >
        <ChevronLeft :size="18" />
      </button>
      <button
        class="p-1.5 rounded hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        title="Next month"
        aria-label="Next month"
        @click="emit('next')"
      >
        <ChevronRight :size="18" />
      </button>
    </div>
  </div>
</template>
