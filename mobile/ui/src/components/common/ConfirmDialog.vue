<script setup lang="ts">
import { useHotkey } from '../../composables/useHotkey'

withDefaults(
  defineProps<{
    title: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
    /** 'danger' (default: delete/discard) or 'primary' (a constructive action). */
    tone?: 'danger' | 'primary'
  }>(),
  { confirmLabel: 'Confirm', cancelLabel: 'Cancel', tone: 'danger' },
)
const emit = defineEmits<{ confirm: []; cancel: [] }>()

// `modal` scope outranks the editors/global, and Esc must work while the focus
// sits in the dialog's own text fields — hence allowInInput.
useHotkey(
  'escape',
  () => emit('cancel'),
  { scope: 'modal', allowInInput: true },
)
</script>

<template>
  <div
    class="fixed inset-0 z-[350] flex items-center justify-center bg-black/50"
    @click.self="emit('cancel')"
  >
    <div class="bg-surface rounded-lg shadow-xl w-80 border border-border p-4">
      <h3 class="text-sm font-semibold text-text-primary mb-2">{{ title }}</h3>
      <p class="text-xs text-text-secondary mb-4">{{ message }}</p>
      <div class="flex justify-end gap-2">
        <button
          class="px-3 py-1.5 rounded text-xs text-text-secondary hover:text-text-primary cursor-pointer"
          @click="emit('cancel')"
        >
          {{ cancelLabel }}
        </button>
        <button
          class="px-3 py-1.5 rounded text-white text-xs cursor-pointer transition-colors"
          :class="tone === 'primary' ? 'bg-accent hover:bg-accent/90' : 'bg-danger hover:bg-red-600'"
          @click="emit('confirm')"
        >
          {{ confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>
