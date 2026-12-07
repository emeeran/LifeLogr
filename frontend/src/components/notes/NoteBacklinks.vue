<script setup lang="ts">
/**
 * NoteBacklinks — "Linked from": other notes whose text contains
 * `[[This note's title]]` (GET /notes/{id}/backlinks, both runtimes).
 * Collapsed to a one-line count; refetched when the note is saved.
 */
import { ref, watch } from 'vue'
import { ChevronRight, Link2 } from 'lucide-vue-next'
import { notesApi } from '../../api/notes'
import type { NoteListItem } from '../../types'

const props = defineProps<{
  noteId: number
  /** Re-fetch trigger: the note's title + last-save stamp. */
  refreshKey: string
}>()
const emit = defineEmits<{ open: [id: number] }>()

const items = ref<NoteListItem[]>([])
const open = ref(false)
let seq = 0

async function load() {
  const mine = ++seq
  try {
    const res = await notesApi.backlinks(props.noteId)
    if (mine === seq) items.value = res
  } catch (e) {
    // Non-critical panel: an older backend / store without the route just
    // shows nothing.
    if (mine === seq) items.value = []
    console.warn('Backlinks unavailable', e)
  }
}
watch(() => [props.noteId, props.refreshKey], load, { immediate: true })
</script>

<template>
  <div v-if="items.length" class="backlinks">
    <button
      class="flex w-full items-center gap-1.5 px-3 py-1 text-[11px] text-text-muted hover:text-text-primary"
      :aria-expanded="open"
      @click="open = !open"
    >
      <ChevronRight :size="11" class="transition-transform" :class="{ 'rotate-90': open }" />
      <Link2 :size="11" aria-hidden="true" />
      Linked from {{ items.length }} {{ items.length === 1 ? 'note' : 'notes' }}
    </button>
    <div v-if="open" class="flex flex-wrap gap-1.5 px-3 pb-2">
      <button
        v-for="n in items"
        :key="n.id"
        class="max-w-[16rem] truncate rounded-full border border-border px-2.5 py-1 text-[11px] text-text-secondary hover:border-accent hover:text-accent"
        :title="n.body_snippet"
        @click="emit('open', n.id)"
      >
        {{ n.title?.trim() || 'Untitled note' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.backlinks {
  border-top: 1px solid var(--color-border);
}
</style>
