<script setup lang="ts">
import { ChevronLeft, ChevronRight, Calendar } from 'lucide-vue-next'
import { useLocalStorage } from '@vueuse/core'

defineProps<{ label: string }>()
const emit = defineEmits<{ prev: []; next: []; today: []; goto: [] }>()

// Layer toggle (plan D1): the grid renders entries, events, or both.
// Persisted like the other view prefs.
const layer = useLocalStorage<'entries' | 'events' | 'both'>('lifelogr-cal-layer', 'both')
defineExpose({ layer })
</script>

<template>
  <div
    class="flex items-center justify-between px-4 py-3 border-b border-border"
  >
    <h2 class="text-lg font-semibold text-text-primary">{{ label }}</h2>
    <div class="flex items-center gap-1">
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
