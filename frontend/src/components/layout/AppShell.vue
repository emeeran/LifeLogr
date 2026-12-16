<script setup lang="ts">
import {
  useUiStore,
  EDITOR_MAX_RATIO,
  EDITOR_MIN_WIDTH,
} from '../../stores/ui'
import { todayIsoKey } from '../../composables/useFormat'
import { isDesktop } from '../../utils/runtime'
import { mediaApi } from '../../api/media'
import Sidebar from './Sidebar.vue'
import PanelSplitter from './PanelSplitter.vue'
import EntryDetail from '../entry/EntryDetail.vue'
import EntryEditor from '../entry/EntryEditor.vue'
const AiDrawerPanel = defineAsyncComponent(
  () => import('../entry/AiDrawerPanel.vue'),
)
const AttachmentsPanel = defineAsyncComponent(
  () => import('../entry/AttachmentsPanel.vue'),
)
const ContextDrawerPanel = defineAsyncComponent(
  () => import('../entry/ContextDrawerPanel.vue'),
)
import SearchPalette from '../search/SearchPalette.vue'
import ErrorBoundary from '../common/ErrorBoundary.vue'
import CrashProbe from '../common/CrashProbe.vue'
import { useToastStore } from '../../stores/toast'
import { APP_VERSION } from '../../version'
import ScribblePad from '../scribble/ScribblePad.vue'
const WhatsNewDialog = defineAsyncComponent(
  () => import('../settings/dialogs/WhatsNewDialog.vue'),
)
const KeyboardShortcutsDialog = defineAsyncComponent(
  () => import('../common/KeyboardShortcutsDialog.vue'),
)
import { useEntriesStore } from '../../stores/entries'
import { useUpdateChecker } from '../../composables/useUpdateChecker'
import {
  computed,
  ref,
  onMounted,
  defineAsyncComponent,
} from 'vue'
import { useRoute } from 'vue-router'
import {
  AlertTriangle,
  Save,
  Trash2,
  X,
  Sparkles,
  Paperclip,
  CalendarClock,
} from 'lucide-vue-next'
import { useLocalStorage, useWindowSize } from '@vueuse/core'
import type { Component } from 'vue'
import { errorMessage } from '../../utils/errorMessage'
import { useModalFocus } from '../../composables/useModalFocus'
import { useHotkey } from '../../composables/useHotkey'

const ui = useUiStore()
const entries = useEntriesStore()
const toast = useToastStore()
// e2e hook (BLANK-8): ?crash=1 swaps the routed view for a component that
// throws, proving the ErrorBoundary catches it (see CrashProbe.vue).
const route = useRoute()
const crashProbe = computed(() => route.query.crash === '1')
const editorRef = ref<InstanceType<typeof EntryEditor> | null>(null)
// OCR language from Settings → Appearance (same key the settings tab writes).
const ocrLang = useLocalStorage<string>('lifelogr-ocr-language', 'eng')

const showDetail = computed(
  () => ui.detailPanelOpen && entries.currentEntry && !ui.showEditor,
)
const showEditor = computed(() => ui.showEditor)
const showDrawer = computed(() => ui.activeDrawer !== null && showEditor.value)

// The shared journal editor + detail surface belongs only to the Journal
// (calendar) view. Notes has its own editor inside NotesView; every other view
// is full-bleed, so the right panel + splitter stay hidden off-calendar.
const isJournalView = computed(() => ui.activeView === 'calendar')

const drawerTitle = computed(() => {
  switch (ui.activeDrawer) {
    case 'ai':
      return 'AI Assistant'
    case 'attachments':
      return 'Attachments'
    case 'context':
      return 'Context'
    default:
      return ''
  }
})

const drawerIcon = computed<Component>(() => {
  switch (ui.activeDrawer) {
    case 'ai':
      return Sparkles
    case 'attachments':
      return Paperclip
    case 'context':
      return CalendarClock
    default:
      return Sparkles
  }
})

// ── Global shortcuts (useHotkey: one shared keydown listener, auto-cleaned) ──
// The typing guard keeps these out of the editors' textareas, so Ctrl+K stays
// inline code while typing and opens search everywhere else.
const showShortcuts = ref(false)
function openShortcuts() {
  showShortcuts.value = true
}
useHotkey('mod+k', () => ui.openSearchPalette())
useHotkey('mod+.', () => ui.toggleZenMode())
useHotkey('mod+,', () => ui.setView('settings'))
useHotkey('mod+/', openShortcuts)
useHotkey('?', openShortcuts)
// Start writing from anywhere — also while typing in an editor. Ctrl+N is a
// new journal entry dated today; Ctrl+Shift+N a new note.
// Desktop app only: in a browser these keys belong to the browser (new
// window / private window) and must not be swallowed. Held keys repeat —
// only the first press acts.
async function newEntryToday(e: KeyboardEvent) {
  if (e.repeat) return
  // Leave the current view first; a cancelled unsaved-edit prompt must not
  // leave the journal pointed at a fresh draft.
  if (ui.activeView !== 'calendar' && !(await ui.setView('calendar'))) return
  ui.requestNewEntry(todayIsoKey())
}
if (isDesktop) {
  useHotkey('mod+n', newEntryToday, { allowInInput: true })
  useHotkey(
    'mod+shift+n',
    (e) => {
      if (!e.repeat) void ui.requestNewNote()
    },
    { allowInInput: true },
  )
}

const { width: windowWidth } = useWindowSize()
const editorMaxWidth = computed(() =>
  Math.max(EDITOR_MIN_WIDTH, Math.round(windowWidth.value * EDITOR_MAX_RATIO)),
)

// ── First-run "What's New" dialog + weekly auto update check ──
const { hasUnseenVersion, maybeAutoCheck } = useUpdateChecker()
const showWhatsNew = ref(false)
// The dialog's chunk embeds the changelog, so it stays unloaded until the
// first open — and mounted from then on, so the close fade still plays.
const whatsNewMounted = ref(false)
onMounted(() => {
  // Show the changelog dialog once per version upgrade (or on fresh install).
  // APP_VERSION 'unknown' = dev/manual webview run with no build-time version
  // injected — showing a "welcome to vunknown" modal there is just noise.
  if (hasUnseenVersion && APP_VERSION !== 'unknown') {
    // Defer a tick so the app shell renders first.
    setTimeout(() => {
      whatsNewMounted.value = true
      showWhatsNew.value = true
    }, 300)
  }
  // Best-effort weekly background check (opt-in via General settings).
  // Fire-and-forget — must never interrupt startup or the user.
  void maybeAutoCheck()
})

// ── Save prompt actions ──
async function handleSave() {
  // save() resolves false when nothing was written — switching anyway would
  // abandon the edits the user just asked to save.
  const saved = (await editorRef.value?.save()) !== false
  if (!saved) {
    toast.error('Save failed — staying on this entry.')
    ui.cancelSwitch()
    return
  }
  const pending = ui.pendingSwitch
  ui.confirmSwitchSave()
  if (pending) ui.startEditing(pending.entryId, pending.date)
}

function handleDiscard() {
  ui.confirmSwitchDiscard()
}

function handleCancel() {
  ui.cancelSwitch()
}

// Save-prompt dialog a11y: focus trap + Esc + focus restore.
const savePromptModal = useModalFocus(
  () => ui.showSavePrompt,
  () => handleCancel(),
)

// ── Drawer panel callbacks ──
function onAttachmentView(index: number) {
  editorRef.value?.openViewer?.(index)
}

async function onExtractText(id: number) {
  try {
    const { text } = await mediaApi.extractText(id, ocrLang.value)
    // Append through the editor's own input chain (dirty flag, autosave,
    // preview re-render) instead of mutating its internals from outside.
    const appended = editorRef.value?.appendTextWithOcr(text)
    if (!appended) toast.info('No text was detected in this image.')
  } catch (e: unknown) {
    toast.error(`OCR failed: ${errorMessage(e)}`)
  }
}
</script>

<template>
  <div class="flex h-screen overflow-hidden bg-surface">
    <!-- Sidebar -->
    <Sidebar v-show="!ui.zenMode" />

    <!-- Scribble Pad (slide-in panel) -->
    <Transition name="scribble-slide">
      <div
        v-if="ui.scribbleOpen && !ui.zenMode"
        class="shrink-0 w-[280px] overflow-hidden"
      >
        <ScribblePad @close="ui.scribbleOpen = false" />
      </div>
    </Transition>

    <!-- Center panel (kept mounted even when drawer is open; just narrows) -->
    <main
      v-show="!showDrawer && !ui.zenMode"
      class="flex-1 flex flex-col min-w-0 bg-surface relative"
    >
      <ErrorBoundary>
        <router-view v-slot="{ Component: RouteComponent }">
          <!-- No mode="out-in": with lazy route chunks it can leave the routed
               slot empty between leave and enter (a permanent blank panel,
               BLANK-9). The leave is instant (see .route-fade-leave-* below),
               so this is an enter-only fade and a view is always mounted. -->
          <Transition name="route-fade">
            <CrashProbe v-if="crashProbe" />
            <component :is="RouteComponent" v-else />
          </Transition>
        </router-view>
      </ErrorBoundary>

      <!-- Save prompt overlay -->
      <Transition name="prompt">
        <div
          v-if="ui.showSavePrompt"
          class="absolute inset-0 bg-black/30 flex items-center justify-center z-50"
        >
          <div
            ref="savePromptModal.container"
            role="dialog"
            aria-modal="true"
            aria-label="Unsaved changes"
            tabindex="-1"
            class="glass-panel rounded-lg p-4 w-72 space-y-3"
            @keydown="savePromptModal.onKeydown"
          >
            <div
              class="flex items-center gap-2 text-sm font-medium text-text-primary"
            >
              <AlertTriangle :size="16" class="text-amber-400" />
              Unsaved changes
            </div>
            <p class="text-xs text-text-secondary">
              You have unsaved content. Save before switching?
            </p>
            <div class="flex gap-2 justify-end">
              <button
                class="flex items-center gap-1 px-2.5 py-1 text-xs bg-danger/15 text-danger hover:bg-danger/25 rounded cursor-pointer transition-colors"
                @click="handleDiscard"
              >
                <Trash2 :size="12" /> Discard
              </button>
              <button
                class="flex items-center gap-1 px-2.5 py-1 text-xs bg-surface-hover text-text-secondary hover:text-text-primary rounded cursor-pointer transition-colors"
                @click="handleCancel"
              >
                <X :size="12" /> Cancel
              </button>
              <button
                class="flex items-center gap-1 px-2.5 py-1 text-xs bg-accent text-white hover:bg-accent/90 rounded cursor-pointer transition-colors"
                @click="handleSave"
              >
                <Save :size="12" /> Save
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </main>

    <!-- Tool Drawer (side panel between calendar and editor) -->
    <Transition name="ai-drawer">
      <div
        v-if="showDrawer"
        class="shrink-0 w-80 bg-surface border-l border-r border-border overflow-y-auto overflow-x-hidden flex flex-col relative z-10"
      >
        <div
          class="flex items-center justify-between px-3 py-2 border-b border-border"
        >
          <span
            class="text-xs font-medium text-text-primary flex items-center gap-1"
          >
            <component :is="drawerIcon" :size="14" /> {{ drawerTitle }}
          </span>
          <button
            @click="ui.closeDrawer()"
            class="text-text-muted hover:text-text-primary cursor-pointer"
          >
            <X :size="14" />
          </button>
        </div>
        <!-- Dynamic panel content -->
        <AiDrawerPanel
          v-if="ui.activeDrawer === 'ai'"
          :get-selection="() => editorRef?.getSelection?.() ?? ''"
          :apply-text="
            (t: string) => {
              editorRef?.applyToSelection?.(t)
            }
          "
        />
        <AttachmentsPanel
          v-if="ui.activeDrawer === 'attachments'"
          :attachments="editorRef?.attachments ?? []"
          @add="editorRef?.triggerFileInput?.()"
          @remove="(id: number) => editorRef?.removeAttachment?.(id)"
          @view="onAttachmentView"
          @extract-text="onExtractText"
        />
        <ContextDrawerPanel
          v-if="ui.activeDrawer === 'context'"
          :entry-date="editorRef?.entryDate ?? ''"
          :entry-id="editorRef?.entryId ?? null"
          @insert-text="(t: string) => editorRef?.applyToSelection?.(t)"
          @refresh-attachments="editorRef?.loadAttachments?.()"
        />
      </div>
    </Transition>

    <!-- Panel splitter -->
    <PanelSplitter
      v-if="!ui.zenMode && isJournalView && (showDetail || showEditor)"
      :model-value="ui.rightPanelWidth"
      :min="EDITOR_MIN_WIDTH"
      :max="editorMaxWidth"
      side="right"
      title="Drag to resize · double-click to reset"
      @update:model-value="ui.setRightPanelWidth"
      @reset="ui.resetRightPanelWidth()"
    />

    <!-- Right panel: entry detail or editor (full-width when Zen Mode is on) -->
    <div
      v-if="
        isJournalView && (ui.zenMode ? showEditor : showDetail || showEditor)
      "
      class="bg-editor overflow-y-auto transition-all duration-200"
      :class="ui.zenMode ? 'flex-1 min-w-0' : 'shrink-0 border-l border-border'"
      :style="ui.zenMode ? undefined : { width: ui.rightPanelWidth + 'px' }"
    >
      <EntryEditor v-if="showEditor" ref="editorRef" />
      <EntryDetail v-else />
    </div>

    <!-- Global search palette -->
    <SearchPalette v-if="ui.searchPaletteOpen" />

    <!-- First-run / upgrade "What's New" dialog. Not mounted until first opened:
         its async chunk embeds the changelog and used to load at every startup. -->
    <WhatsNewDialog v-if="whatsNewMounted" v-model="showWhatsNew" />

    <!-- Keyboard shortcuts cheatsheet (? / Ctrl+/) -->
    <KeyboardShortcutsDialog
      v-if="showShortcuts"
      @close="showShortcuts = false"
    />

    <!-- Zen mode exit affordance -->
    <button
      v-if="ui.zenMode"
      class="fixed top-3 right-3 z-50 flex items-center gap-1 px-2.5 py-1.5 rounded-full glass-panel text-xs text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
      title="Exit Zen Mode (Ctrl+.)"
      @click="ui.toggleZenMode()"
    >
      <X :size="12" /> Exit Zen
    </button>
  </div>
</template>

<style scoped>
.prompt-enter-active,
.prompt-leave-active {
  transition: all 0.2s ease;
}
.prompt-enter-from,
.prompt-leave-to {
  opacity: 0;
}
.ai-drawer-enter-active,
.ai-drawer-leave-active {
  transition: all 0.2s ease;
}
.ai-drawer-enter-from,
.ai-drawer-leave-to {
  opacity: 0;
  width: 0;
}
.scribble-slide-enter-active,
.scribble-slide-leave-active {
  transition: all 0.2s ease;
}
.scribble-slide-enter-from,
.scribble-slide-leave-to {
  opacity: 0;
  width: 0;
}

/* Route transition — fade the incoming view in, swap the outgoing one out
   instantly. A leave transition here would need mode="out-in" to look right,
   and out-in + lazy route chunks intermittently leaves the routed slot empty
   (blank panel, no error — see the router-view comment above). */
.route-fade-enter-active {
  transition: opacity 0.15s ease;
}
.route-fade-enter-from {
  opacity: 0;
}
</style>
