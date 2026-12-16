<script setup lang="ts">
import { ChevronLeft, ChevronRight, Calendar, PenLine } from 'lucide-vue-next'

defineProps<{ label: string; todayHasEntry?: boolean }>()
const emit = defineEmits<{
  prev: []
  next: []
  today: []
  goto: []
  write: []
}>()
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-y-1 px-4 py-3 border-b border-border"
  >
    <h2 class="text-lg font-semibold text-text-primary">{{ label }}</h2>
    <div class="flex flex-wrap items-center gap-1">
      <button
        class="flex items-center gap-1.5 mr-1 px-3 py-1.5 rounded-md bg-accent text-white text-xs font-medium hover:bg-accent-hover cursor-pointer transition-colors"
        :title="
          todayHasEntry
            ? 'Open today\'s entry'
            : 'Start today\'s entry (Ctrl+N for another new entry)'
        "
        @click="emit('write')"
      >
        <PenLine :size="14" />
        {{ todayHasEntry ? 'Continue today' : 'Write today' }}
      </button>
      <button
        class="px-2 py-1.5 rounded text-xs font-medium hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        title="Show this month"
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
