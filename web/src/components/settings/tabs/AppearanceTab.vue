<script setup lang="ts">
import { onMounted } from 'vue'
import { StorageSerializers, useLocalStorage } from '@vueuse/core'
import { useUiStore } from '../../../stores/ui'
import { useSearchStore } from '../../../stores/search'
import { useTemplatesStore } from '../../../stores/templates'
import {
  Sun,
  Moon,
  Type,
  Sliders,
  Clock,
  Eye,
  ScanText,
  Search,
  LayoutTemplate,
  Target,
  Keyboard,
  Palette,
} from 'lucide-vue-next'
import { useNoteColourStyle } from '../../../composables/useNoteColourStyle'
import { isMobile } from '../../../utils/runtime'
import SettingsSection from '../shared/SettingsSection.vue'
import SettingRow from '../shared/SettingRow.vue'
import ToggleSwitch from '../shared/ToggleSwitch.vue'
import AccordionItem from '../shared/AccordionItem.vue'
import SettingGroup from '../shared/SettingGroup.vue'

const ui = useUiStore()
const searchStore = useSearchStore()
const templatesStore = useTemplatesStore()

const emit = defineEmits<{
  toast: [type: 'success' | 'error' | 'info', message: string]
}>()

// ── Preferences ──
const defaultTemplateId = useLocalStorage<number | null>(
  'lifelogr-default-template',
  null,
  // JSON, not the null-default 'any' serializer: that read the id back as
  // the string "7", which never matched a template after a restart.
  { serializer: StorageSerializers.object },
)
// Choosing a default here is deliberate — the editor's one-time cleanup of
// the old silent auto-pick (see EntryEditor loadEntry) must leave it alone.
const templateAutoPickCleared = useLocalStorage(
  'lifelogr-template-autopick-cleared',
  false,
)

// ── Appearance ──
const fontOptions = [
  { value: 'system-ui', label: 'System UI' },
  { value: 'Georgia, serif', label: 'Georgia (Serif)' },
  { value: "'Merriweather', serif", label: 'Merriweather' },
  { value: "'Noto Serif', serif", label: 'Noto Serif' },
  { value: 'monospace', label: 'Monospace' },
]

// ── Editor ──
const autosaveInterval = useLocalStorage<number>(
  'lifelogr-autosave-interval',
  2,
)
const ocrLanguage = useLocalStorage<string>('lifelogr-ocr-language', 'eng')
const ocrLanguages = [
  { value: 'eng', label: 'English' },
  { value: 'tam', label: 'Tamil' },
]
// Whether image attachments are OCR'd automatically on add (entry inline-embed +
// note paste/drop). Default OFF — OCR is opt-in; manual per-image OCR
// (the hover pill) always works regardless, and a screen snip is always OCR'd.
const autoOcrImages = useLocalStorage<boolean>(
  'lifelogr-auto-ocr-images',
  false,
)
// Fill an empty title from the body's first meaningful line on save. Never
// overwrites a title the user typed or deliberately cleared.
const autoTitle = useLocalStorage<boolean>('lifelogr-auto-title', true)
// Notes autosave (same interval as the journal). Off = notes persist only on
// Ctrl+S / Save, with a reminder in the status bar.
const notesAutosave = useLocalStorage<boolean>('lifelogr-notes-autosave', true)
// How colour labels look in Notes (desktop): small dots or tinted bands.
const { style: noteColourStyle } = useNoteColourStyle()

const shortcuts = [
  { keys: 'Ctrl + K', desc: 'Open search palette' },
  { keys: 'Ctrl + .', desc: 'Toggle Zen mode' },
  { keys: 'Ctrl + ,', desc: 'Open Settings' },
  { keys: 'Ctrl + S', desc: 'Save now' },
  { keys: 'Ctrl + P', desc: 'Go to note (Notes view)' },
  { keys: '[[', desc: 'Link to another note (notes editor)' },
  { keys: 'Ctrl + F', desc: 'Find & replace' },
  { keys: 'Ctrl + B', desc: 'Bold text' },
  { keys: 'Ctrl + I', desc: 'Italic text' },
  { keys: 'Ctrl + U', desc: 'Strikethrough' },
  { keys: 'Ctrl + Alt + H', desc: 'Insert horizontal rule' },
  { keys: 'Ctrl + Z', desc: 'Undo' },
  { keys: 'Ctrl + Shift + Z', desc: 'Redo' },
  { keys: 'Escape', desc: 'Close panel / dialog' },
]

function resetAppearanceDefaults() {
  ui.setFontFamily('system-ui')
  ui.setFontSize(14)
  if (!ui.darkMode) ui.toggleTheme()
  emit('toast', 'success', 'Appearance reset to defaults')
}

function resetEditorDefaults() {
  autosaveInterval.value = 2
  notesAutosave.value = true
  noteColourStyle.value = 'dot'
  ocrLanguage.value = 'eng'
  ui.defaultTitle = ''
  ui.dailyWordGoal = 0
  emit('toast', 'success', 'Editor settings reset to defaults')
}

onMounted(() => {
  templatesStore.fetchAll()
})
</script>

<template>
  <SettingsSection
    title="Appearance"
    :icon="Sun"
    description="Customize the look and feel"
    setting-key="Appearance"
    reset-label="Reset"
    @reset="resetAppearanceDefaults"
  >
    <SettingRow label="Dark mode">
      <template #icon>
        <component
          :is="ui.darkMode ? Moon : Sun"
          :size="13"
          class="text-text-muted shrink-0"
          aria-hidden="true"
        />
      </template>
      <ToggleSwitch
        :model-value="ui.darkMode"
        label="Toggle dark mode"
        @update:model-value="ui.toggleTheme()"
      />
    </SettingRow>
    <SettingRow :icon="Type" label="Font family">
      <select
        :value="ui.fontFamily"
        @change="ui.setFontFamily(($event.target as HTMLSelectElement).value)"
        class="settings-select max-w-44"
      >
        <option v-for="f in fontOptions" :key="f.value" :value="f.value">
          {{ f.label }}
        </option>
      </select>
    </SettingRow>
    <SettingRow :icon="Type" :label="`Font size (${ui.fontSize}px)`">
      <input
        type="range"
        :value="ui.fontSize"
        @input="ui.setFontSize(+($event.target as HTMLInputElement).value)"
        min="12"
        max="20"
        step="1"
        class="w-28 accent-accent"
      />
    </SettingRow>
  </SettingsSection>

  <SettingsSection
    title="Editor & Writing"
    :icon="Sliders"
    description="Writing behavior, search, and preferences"
    reset-label="Reset"
    @reset="resetEditorDefaults"
    card-class="p-3"
  >
    <SettingGroup label="Writing">
      <SettingRow
        :icon="Clock"
        :label="`Auto-save (${autosaveInterval}s)`"
        description="How long after you stop typing entry and note changes are written to disk."
      >
        <input
          type="range"
          v-model.number="autosaveInterval"
          min="1"
          max="10"
          step="1"
          class="w-28 accent-accent"
        />
      </SettingRow>
      <SettingRow
        :icon="Clock"
        label="Auto-save notes"
        description="Off: notes are saved only when you press Ctrl+S or Save."
      >
        <ToggleSwitch v-model="notesAutosave" label="Auto-save notes" />
      </SettingRow>
      <SettingRow
        v-if="!isMobile"
        :icon="Palette"
        label="Note colour labels"
        description="Band shows a notebook's, note's or page's colour as a tinted band behind its name, page tab and title. Dot keeps the small marker."
      >
        <select
          v-model="noteColourStyle"
          class="settings-select w-36"
          aria-label="Note colour labels"
        >
          <option value="dot">Dot</option>
          <option value="band">Band</option>
        </select>
      </SettingRow>
      <SettingRow
        :icon="Eye"
        label="OCR language"
        description="Used when extracting text from attached images."
      >
        <select v-model="ocrLanguage" class="settings-select w-36">
          <option v-for="l in ocrLanguages" :key="l.value" :value="l.value">
            {{ l.label }}
          </option>
        </select>
      </SettingRow>
      <SettingRow
        :icon="ScanText"
        label="Auto-OCR images"
        description="Extract text from images automatically when you add them. Off keeps images as-is — you can still OCR any image manually."
      >
        <ToggleSwitch v-model="autoOcrImages" label="Auto-OCR images" />
      </SettingRow>
      <SettingRow :icon="Type" label="Default title">
        <input
          v-model="ui.defaultTitle"
          placeholder="e.g. Daily Journal"
          class="settings-input w-44"
        />
      </SettingRow>
      <SettingRow
        :icon="Type"
        label="Auto-title from first line"
        description="When the title is empty, use the body's first meaningful line (markdown stripped). A title you typed is never overwritten."
      >
        <ToggleSwitch v-model="autoTitle" label="Auto-title from first line" />
      </SettingRow>
      <SettingRow
        :icon="Target"
        label="Daily word goal"
        description="Shown in the editor status bar as today's running total. 0 disables it."
      >
        <input
          type="number"
          min="0"
          step="50"
          :value="ui.dailyWordGoal"
          @input="
            ui.dailyWordGoal = Math.max(0, Math.round(+($event.target as HTMLInputElement).value || 0))
          "
          class="settings-input w-24"
          aria-label="Daily word goal"
        />
      </SettingRow>
    </SettingGroup>

    <SettingGroup label="Search">
      <SettingRow :icon="Search" label="Search mode">
        <select v-model="searchStore.searchMode" class="settings-select w-32">
          <option value="hybrid">Hybrid</option>
          <option value="keyword">Keyword</option>
          <option value="semantic">Semantic</option>
        </select>
      </SettingRow>
      <p class="text-[10.5px] text-text-muted pl-[31px] leading-snug">
        <span v-if="searchStore.searchMode === 'hybrid'"
          >Combines keyword and semantic search for best results.</span
        >
        <span v-else-if="searchStore.searchMode === 'keyword'"
          >Fast text matching. Works without AI models.</span
        >
        <span v-else
          >Finds entries by meaning, not just words. Requires an embedding
          model.</span
        >
      </p>
    </SettingGroup>

    <SettingGroup label="Preferences">
      <SettingRow :icon="LayoutTemplate" label="Default template">
        <select
          v-model.number="defaultTemplateId"
          @change="templateAutoPickCleared = true"
          class="settings-select max-w-44"
        >
          <option :value="null">None</option>
          <option
            v-for="t in templatesStore.templates"
            :key="t.id"
            :value="t.id"
          >
            {{ t.name }}
          </option>
        </select>
      </SettingRow>
    </SettingGroup>
  </SettingsSection>

  <AccordionItem
    title="Keyboard Shortcuts"
    :icon="Keyboard"
    description="Quick reference for editor shortcuts"
  >
    <div class="divide-y divide-border -m-3">
      <div
        v-for="s in shortcuts"
        :key="s.keys"
        class="flex items-center justify-between px-3 py-1.5"
      >
        <span class="text-[12px] text-text-secondary">{{ s.desc }}</span>
        <kbd
          class="px-1.5 py-0.5 bg-surface-hover rounded-md text-[10px] font-mono text-text-muted border border-border"
          >{{ s.keys }}</kbd
        >
      </div>
    </div>
  </AccordionItem>
</template>
