<script setup lang="ts">
/** NoteOutline — the note's headings as a jump list (long notes). */
import { List, X } from 'lucide-vue-next'
import type { OutlineItem } from '../../utils/noteMarkdown'

defineProps<{ items: OutlineItem[] }>()
const emit = defineEmits<{ jump: [item: OutlineItem]; close: [] }>()
</script>

<template>
  <aside class="outline" aria-label="Outline">
    <div class="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
      <List :size="12" class="text-text-muted" aria-hidden="true" />
      <span class="flex-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
        Outline
      </span>
      <button
        class="rounded p-0.5 text-text-muted hover:text-text-primary"
        aria-label="Close outline"
        @click="emit('close')"
      >
        <X :size="12" />
      </button>
    </div>
    <nav class="custom-scrollbar flex-1 overflow-y-auto p-1">
      <button
        v-for="(h, i) in items"
        :key="i + ':' + h.offset"
        class="outline-item"
        :style="{ paddingLeft: `${6 + (h.level - 1) * 10}px` }"
        :class="{ top: h.level === 1 }"
        :title="h.text"
        @click="emit('jump', h)"
      >
        {{ h.text }}
      </button>
      <p v-if="!items.length" class="px-2 py-3 text-[11px] text-text-muted">
        Add headings (# Title) to build an outline.
      </p>
    </nav>
  </aside>
</template>

<style scoped>
.outline {
  display: flex;
  flex-direction: column;
  width: 200px;
  flex-shrink: 0;
  border-left: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-surface) 92%, var(--color-text-primary));
}
.outline-item {
  display: block;
  width: 100%;
  padding-top: 3px;
  padding-bottom: 3px;
  padding-right: 6px;
  border-radius: 4px;
  text-align: left;
  font-size: 11px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.outline-item.top {
  font-weight: 600;
  color: var(--color-text-primary);
}
.outline-item:hover {
  background: var(--color-surface-hover);
  color: var(--color-accent);
}
</style>
