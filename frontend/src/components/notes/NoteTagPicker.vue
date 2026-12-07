<script setup lang="ts">
/**
 * NoteTagPicker — filter / toggle / create the note's #tags.
 *
 * Note tags live in the text (AGENTS.md): toggling writes or removes a
 * `#token` in the body via the parent; this component only picks names.
 * Desktop: a popover above the status bar. Mobile: a bottom sheet.
 */
import { computed, onMounted, ref } from 'vue'
import { Check, Plus } from 'lucide-vue-next'
import { useHotkey } from '../../composables/useHotkey'
import { isMobile } from '../../utils/runtime'
import type { TagResponse } from '../../types'

const props = defineProps<{
  allTags: TagResponse[]
  selected: Set<string>
}>()
const emit = defineEmits<{ toggle: [name: string]; create: [name: string]; close: [] }>()

const query = ref('')
const input = ref<HTMLInputElement | null>(null)
useHotkey('escape', () => emit('close'), { scope: 'modal', allowInInput: true })
onMounted(() => {
  if (!isMobile) input.value?.focus()
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = q
    ? props.allTags.filter((t) => t.name.toLowerCase().includes(q))
    : props.allTags
  // Tags already in the note first.
  return [...list].sort(
    (a, b) => Number(props.selected.has(b.name)) - Number(props.selected.has(a.name)),
  )
})
const canCreate = computed(() => {
  const q = query.value.trim().replace(/^#/, '')
  return !!q && !props.allTags.some((t) => t.name.toLowerCase() === q.toLowerCase())
})
function create() {
  const name = query.value.trim().replace(/^#/, '')
  if (!name) return
  emit('create', name)
  query.value = ''
}
function onEnter() {
  if (canCreate.value) return create()
  const first = filtered.value[0]
  if (first) emit('toggle', first.name)
}
</script>

<template>
  <div class="fixed inset-0 z-30" :class="{ 'bg-black/40': isMobile }" @click="emit('close')" />
  <div class="tag-picker" :class="isMobile ? 'sheet' : 'pop'" role="dialog" aria-label="Tags">
    <div class="border-b border-border p-1.5">
      <input
        ref="input"
        v-model="query"
        placeholder="Filter or create tag…"
        aria-label="Filter or create tag"
        class="tag-filter"
        @keydown.enter.prevent="onEnter"
      />
    </div>
    <div class="list custom-scrollbar">
      <button
        v-for="t in filtered"
        :key="t.id"
        class="tag-item"
        :class="{ sel: selected.has(t.name) }"
        :aria-pressed="selected.has(t.name)"
        @click="emit('toggle', t.name)"
      >
        <span class="flex-1 truncate text-left">#{{ t.name }}</span>
        <Check v-if="selected.has(t.name)" :size="isMobile ? 16 : 11" />
      </button>
      <div v-if="!filtered.length && !canCreate" class="px-2 py-3 text-center text-[11px] text-text-muted">
        No matching tags
      </div>
    </div>
    <button v-if="canCreate" class="tag-create" @click="create">
      <Plus :size="11" /> Create
      <span class="truncate font-medium">#{{ query.trim().replace(/^#/, '') }}</span>
    </button>
  </div>
</template>

<style scoped>
.tag-picker {
  z-index: 40;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.3);
}
.pop {
  position: absolute;
  bottom: 100%;
  right: 0;
  margin-bottom: 4px;
  width: 14rem;
  border-radius: 8px;
}
.sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  max-height: 70vh;
  border-radius: 16px 16px 0 0;
  padding-bottom: env(safe-area-inset-bottom);
}
.list {
  max-height: 13rem;
  overflow-y: auto;
  padding: 4px;
}
.sheet .list {
  max-height: 50vh;
}
.tag-filter {
  width: 100%;
  padding: 4px 8px;
  border-radius: 4px;
  border: 1px solid var(--color-border);
  background: var(--color-surface-hover);
  font-size: 11px;
  color: var(--color-text-primary);
  outline: none;
}
.sheet .tag-filter {
  padding: 10px 12px;
  font-size: 15px;
}
.tag-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--color-text-secondary);
}
.sheet .tag-item {
  min-height: 44px;
  font-size: 15px;
  padding: 0 12px;
}
.tag-item:hover {
  background: var(--color-surface-hover);
}
.tag-item.sel {
  color: var(--color-accent);
  font-weight: 500;
}
.tag-create {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 8px;
  border-top: 1px solid var(--color-border);
  font-size: 11px;
  color: var(--color-accent);
}
.sheet .tag-create {
  min-height: 48px;
  font-size: 15px;
}
</style>
