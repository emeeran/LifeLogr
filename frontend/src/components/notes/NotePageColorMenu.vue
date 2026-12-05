<script setup lang="ts">
/**
 * Right-click colour menu for a note's page tabs. The parent opens it through
 * the exposed `open(page, event)`; picking a swatch (or None) patches the
 * page's colour label. Closes on outside pointerdown or Escape.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { useNotesStore } from '../../stores/notes'
import { useToastStore } from '../../stores/toast'
import { errorMessage } from '../../utils/errorMessage'
import { NOTE_COLORS, pageTabColor } from '../../utils/noteColors'
import type { NotePageResponse } from '../../types'

const props = defineProps<{ pages: NotePageResponse[] }>()
const store = useNotesStore()
const toast = useToastStore()

const menu = ref<{ id: number; x: number; y: number } | null>(null)
const current = computed(() => {
  if (!menu.value) return null
  const page = props.pages.find((p) => p.id === menu.value!.id)
  return page ? pageTabColor(page) : null
})

function open(p: NotePageResponse, e: MouseEvent) {
  menu.value = { id: p.id, x: e.clientX, y: e.clientY }
}
async function setColor(pageId: number, value: string | null) {
  menu.value = null
  try {
    // '' clears the label — PATCH treats JSON null as "leave unchanged"
    // (same convention as Note/Folder colour).
    await store.updatePage(pageId, { color: value ?? '' })
  } catch (e) {
    toast.error(`Couldn't set tab colour: ${errorMessage(e)}`)
  }
}
function onDocPointer(e: Event) {
  if (!menu.value) return
  if (e.target instanceof Element && e.target.closest('.page-color-menu')) return
  menu.value = null
}
function onDocKey(e: KeyboardEvent) {
  if (menu.value && e.key === 'Escape') menu.value = null
}
onMounted(() => {
  document.addEventListener('pointerdown', onDocPointer, true)
  document.addEventListener('keydown', onDocKey, true)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocPointer, true)
  document.removeEventListener('keydown', onDocKey, true)
})

defineExpose({ open })
</script>

<template>
  <div
    v-if="menu"
    class="page-color-menu"
    :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
    role="menu"
    aria-label="Page tab colour"
    @click.stop
  >
    <button
      v-for="c in NOTE_COLORS"
      :key="c.id"
      type="button"
      role="menuitemradio"
      :aria-checked="current?.toLowerCase() === c.value.toLowerCase()"
      :aria-label="c.label"
      :title="c.label"
      class="swatch"
      :style="{ background: c.value }"
      @click="setColor(menu.id, c.value)"
    >
      <Check
        v-if="current?.toLowerCase() === c.value.toLowerCase()"
        :size="10"
        class="text-white"
      />
    </button>
    <button
      type="button"
      role="menuitem"
      class="none"
      :class="{ active: !current }"
      @click="setColor(menu.id, null)"
    >
      None
    </button>
  </div>
</template>

<style scoped>
.page-color-menu {
  position: fixed;
  z-index: 80;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.page-color-menu .swatch {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  cursor: pointer;
  border: 1px solid color-mix(in srgb, #000 18%, transparent);
}
.page-color-menu .swatch:hover {
  transform: scale(1.08);
}
.page-color-menu .none {
  grid-column: 1 / -1;
  padding: 2px 4px;
  border-radius: 4px;
  font-size: 10px;
  color: var(--color-text-secondary);
  cursor: pointer;
}
.page-color-menu .none:hover,
.page-color-menu .none.active {
  background: var(--color-surface-hover);
  color: var(--color-text-primary);
}
</style>
