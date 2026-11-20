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
import { X, Check } from 'lucide-vue-next'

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
        <span class="sheet-title">Entry</span>
        <button
          class="bar-btn primary"
          :disabled="saving"
          aria-label="Save entry"
          @click="saveAndClose"
        >
          <Check :size="20" />
        </button>
      </header>
      <div class="sheet-body">
        <EntryEditor ref="editorRef" />
      </div>
    </div>

    <div v-else-if="showDetail" class="mobile-sheet">
      <header class="sheet-bar">
        <button
          class="bar-btn"
          aria-label="Close detail"
          @click="ui.detailPanelOpen = false"
        >
          <X :size="20" />
        </button>
        <span class="sheet-title">Entry</span>
        <span class="bar-spacer" />
      </header>
      <div class="sheet-body">
        <EntryDetail />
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
  background: var(--bg-primary, #fff);
  padding-top: env(safe-area-inset-top);
}
.sheet-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border, #e2e2e2);
}
.bar-btn {
  background: none;
  border: none;
  padding: 8px;
  color: var(--text-primary, #111);
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.bar-btn.primary {
  color: var(--accent, #2563eb);
}
.bar-spacer {
  width: 44px;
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
