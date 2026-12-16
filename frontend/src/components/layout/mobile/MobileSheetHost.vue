<script setup lang="ts">
// Full-screen sheet host for the mobile editor surface (PRD §8 "full-screen
// sheets for editors"). Mounts the SAME EntryEditor/EntryDetail the desktop
// right panel hosts — state lives in the ui store, only the chrome differs:
// a top bar with Save (save + close) and a close affordance.
import { computed, ref } from 'vue'
import { useUiStore } from '../../../stores/ui'
import { useToastStore } from '../../../stores/toast'
import { errorMessage } from '../../../utils/errorMessage'
import EntryEditor from '../../entry/EntryEditor.vue'
import EntryDetail from '../../entry/EntryDetail.vue'
import { useEntriesStore } from '../../../stores/entries'
import { X, Check, Pencil, MoreHorizontal, ChevronDown } from 'lucide-vue-next'
import { dayLabel } from './mobileJournal'

const ui = useUiStore()
const toast = useToastStore()
const entries = useEntriesStore()
const editorRef = ref<InstanceType<typeof EntryEditor> | null>(null)
const saving = ref(false)

const showEditor = computed(() => ui.showEditor && !ui.autoOpenedEditor)
// Detail sheet: entry selected from the timeline, editor not open.
const showDetail = computed(
  () => !ui.showEditor && ui.detailPanelOpen && !!entries.currentEntry,
)

// The editor's date as a chip; tapping it opens the system date picker.
const editorDate = computed(() => editorRef.value?.entryDate ?? '')
const editorDateLabel = computed(() => {
  if (!editorDate.value) return 'Entry'
  const d = dayLabel(editorDate.value)
  return `${d.weekday.slice(0, 3)}, ${d.day} ${d.monthYear}`
})
function onPickDate(e: Event) {
  editorRef.value?.pickDate((e.target as HTMLInputElement).value)
}

const detailDate = computed(() => dayLabel(entries.currentEntry?.entry_date ?? '1970-01-01'))

async function saveAndClose() {
  saving.value = true
  try {
    const saved = (await editorRef.value?.save()) !== false
    if (saved) ui.startEditing(null)
  } catch (e) {
    toast.error(`Save failed: ${errorMessage(e)}`)
  } finally {
    saving.value = false
  }
}

async function closeEditor() {
  // The editor's own dirty-guard drives the save prompt via useConfirm when
  // switching; a manual close saves first so a swipe can't lose a draft.
  await saveAndClose()
}
</script>

<template>
  <Transition name="sheet">
    <div v-if="showEditor" class="mobile-sheet">
      <header class="sheet-bar">
        <button class="bar-btn" :disabled="saving" aria-label="Close editor" @click="closeEditor">
          <X :size="20" />
        </button>
        <label class="date-chip">
          <span>{{ editorDateLabel }}</span>
          <ChevronDown :size="14" />
          <input
            type="date"
            class="date-input"
            aria-label="Entry date"
            :value="editorDate"
            @change="onPickDate"
          />
        </label>
        <span class="bar-end">
          <button class="bar-btn" aria-label="More actions" @click="editorRef?.openActions()">
            <MoreHorizontal :size="20" />
          </button>
          <button
            class="bar-btn primary"
            :disabled="saving"
            aria-label="Done"
            @click="saveAndClose"
          >
            <Check :size="22" />
          </button>
        </span>
      </header>
      <div class="sheet-body">
        <EntryEditor ref="editorRef" />
      </div>
    </div>

    <div v-else-if="showDetail" class="mobile-sheet">
      <!-- Read view: a branded date header (the day page's look) with
           close and edit; EntryDetail renders bare beneath it. -->
      <header class="detail-header">
        <div class="detail-actions">
          <button class="bar-btn on-brand" aria-label="Close entry" @click="ui.detailPanelOpen = false">
            <X :size="22" />
          </button>
          <button
            class="bar-btn on-brand"
            aria-label="Edit entry"
            @click="ui.startEditing(entries.currentEntry!.id)"
          >
            <Pencil :size="20" />
          </button>
        </div>
        <div class="detail-date">
          <span class="detail-day">{{ detailDate.day }}</span>
          <span class="detail-date-text">
            <span class="detail-weekday">{{ detailDate.weekday }}</span>
            <span class="detail-month">{{ detailDate.monthYear }}</span>
          </span>
        </div>
      </header>
      <div class="sheet-body">
        <EntryDetail bare />
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mobile-sheet {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
  color: var(--color-text-primary);
  padding-top: env(safe-area-inset-top);
}
.sheet-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-border);
}
.bar-btn {
  background: none;
  border: none;
  padding: 8px;
  color: var(--color-text-primary);
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.date-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border-radius: 999px;
  font-size: 15px;
  font-weight: 700;
  color: var(--color-text-primary);
  background: var(--color-surface-hover);
}
.date-input {
  /* The whole chip is the hit target; the native picker opens on tap. */
  position: absolute;
  inset: 0;
  opacity: 0;
  width: 100%;
  height: 100%;
}
.bar-end {
  display: flex;
  align-items: center;
}
.detail-header {
  background: var(--color-sidebar);
  color: var(--color-sidebar-text);
  padding: 4px 8px 18px;
  border-radius: 0 0 24px 24px;
}
.detail-actions {
  display: flex;
  justify-content: space-between;
}
.bar-btn.on-brand {
  color: var(--color-sidebar-text);
}
.detail-date {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 14px;
}
.detail-day {
  font-size: 48px;
  font-weight: 750;
  line-height: 1;
}
.detail-date-text {
  display: flex;
  flex-direction: column;
}
.detail-weekday {
  font-size: 18px;
  font-weight: 700;
}
.detail-month {
  font-size: 13px;
  color: var(--color-sidebar-text-secondary);
}
.bar-btn.primary {
  color: var(--color-sidebar);
}
.dark .bar-btn.primary {
  color: var(--color-sidebar-text-secondary);
}
.sheet-title {
  font-weight: 600;
  font-size: 14px;
}
.sheet-body {
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.sheet-enter-active,
.sheet-leave-active {
  transition: transform 0.22s ease, opacity 0.22s ease;
}
.sheet-enter-from,
.sheet-leave-to {
  transform: translateY(8%);
  opacity: 0;
}
</style>
