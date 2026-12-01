<script setup lang="ts">
/**
 * The chip row pinned at the bottom of the journal editor: it IS the tag
 * editor (explicit tags). State lives in useEntryTagEditor, owned by the
 * editor, so AI tag suggestions can attach through the same addTag.
 */
import { X } from 'lucide-vue-next'
import type { EntryTagEditor } from '../../composables/useEntryTagEditor'

const props = defineProps<{ editor: EntryTagEditor }>()
// Destructured refs stay reactive and auto-unwrap in the template.
const { chips, query, menuActive, menuIndex, menuRows, addTag, removeTag, onQueryKeydown } =
  props.editor
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5 px-3 pt-2 border-t border-border">
    <span
      v-for="t in chips"
      :key="t.id"
      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-accent/15 text-accent"
      >#{{ t.name
      }}<button
        class="hover:text-text-primary cursor-pointer"
        :aria-label="`Remove tag ${t.name}`"
        title="Remove tag"
        @click="removeTag(t.id)"
      >
        <X :size="10" /></button
    ></span>
    <div class="relative inline-flex items-center">
      <input
        v-model="query"
        class="w-24 px-2 py-0.5 rounded-full text-[11px] bg-surface-hover text-text-primary placeholder:text-text-muted/70 outline-none focus:ring-1 focus:ring-accent/50"
        placeholder="+ tag"
        aria-label="Add tag"
        @focus="menuActive = true; menuIndex = 0"
        @blur="menuActive = false"
        @input="menuIndex = 0"
        @keydown="onQueryKeydown"
      />
      <div
        v-if="menuActive && menuRows.length"
        class="absolute bottom-full left-0 mb-1 bg-surface border border-border rounded-lg shadow-xl p-1 z-50 min-w-40"
        role="listbox"
        aria-label="Tag suggestions"
      >
        <button
          v-for="(row, i) in menuRows"
          :key="row.id"
          type="button"
          role="option"
          :aria-selected="i === menuIndex"
          class="block w-full text-left px-2 py-1 rounded text-[11px] cursor-pointer transition-colors"
          :class="i === menuIndex ? 'bg-accent/15 text-accent' : 'text-text-secondary hover:bg-surface-hover'"
          @mousedown.prevent="addTag(row.name)"
          @mousemove="menuIndex = i"
        >
          #{{ row.name }}
        </button>
      </div>
    </div>
  </div>
</template>
