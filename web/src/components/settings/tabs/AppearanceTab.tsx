import {
  Clock,
  Eye,
  Keyboard,
  LayoutTemplate,
  Palette,
  ScanText,
  Search,
  Sliders,
  Sun,
  Target,
  Type,
} from 'lucide-react'
import type { SearchMode } from '../../../api/search'
import { useLocalStorage } from '../../../composables/useLocalStorage'
import { useMounted } from '../../../composables/useMounted'
import {
  useNoteColourStyle,
  type NoteColourStyle,
} from '../../../composables/useNoteColourStyle'
import { useSearchStore } from '../../../stores/search'
import { useTemplatesStore } from '../../../stores/templates'
import { useUiStore } from '../../../stores/ui'
import AccordionItem from '../shared/AccordionItem'
import SettingGroup from '../shared/SettingGroup'
import SettingRow from '../shared/SettingRow'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'
import ToggleSwitch from '../shared/ToggleSwitch'

const fontOptions = [
  { value: 'system-ui', label: 'System UI' },
  { value: 'Georgia, serif', label: 'Georgia (Serif)' },
  { value: "'Merriweather', serif", label: 'Merriweather' },
  { value: "'Noto Serif', serif", label: 'Noto Serif' },
  { value: 'monospace', label: 'Monospace' },
]

const ocrLanguages = [
  { value: 'eng', label: 'English' },
  { value: 'tam', label: 'Tamil' },
]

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

export interface AppearanceTabProps {
  onToast?: ToastHandler
}

export default function AppearanceTab({ onToast }: AppearanceTabProps) {
  const darkMode = useUiStore((s) => s.darkMode)
  const fontFamily = useUiStore((s) => s.fontFamily)
  const fontSize = useUiStore((s) => s.fontSize)
  const defaultTitle = useUiStore((s) => s.defaultTitle)
  const dailyWordGoal = useUiStore((s) => s.dailyWordGoal)
  const searchMode = useSearchStore((s) => s.searchMode)
  const templates = useTemplatesStore((s) => s.templates)
  const { setFontFamily, setFontSize, toggleTheme } = useUiStore.getState()

  // ── Preferences ──
  const [defaultTemplateId, setDefaultTemplateId] = useLocalStorage<number | null>(
    'lifelogr-default-template',
    null,
  )
  // Choosing a default here is deliberate — the editor's one-time cleanup of
  // the old silent auto-pick (see EntryEditor loadEntry) must leave it alone.
  const [, setTemplateAutoPickCleared] = useLocalStorage(
    'lifelogr-template-autopick-cleared',
    false,
  )

  // ── Editor ──
  const [autosaveInterval, setAutosaveInterval] = useLocalStorage(
    'lifelogr-autosave-interval',
    2,
  )
  const [ocrLanguage, setOcrLanguage] = useLocalStorage('lifelogr-ocr-language', 'eng')
  // Whether image attachments are OCR'd automatically on add (entry inline-embed +
  // note paste/drop). Default OFF — OCR is opt-in; manual per-image OCR
  // (the hover pill) always works regardless.
  const [autoOcrImages, setAutoOcrImages] = useLocalStorage('lifelogr-auto-ocr-images', false)
  // Fill an empty title from the body's first meaningful line on save. Never
  // overwrites a title the user typed or deliberately cleared.
  const [autoTitle, setAutoTitle] = useLocalStorage('lifelogr-auto-title', true)
  // Notes autosave (same interval as the journal). Off = notes persist only on
  // Ctrl+S / Save, with a reminder in the status bar.
  const [notesAutosave, setNotesAutosave] = useLocalStorage('lifelogr-notes-autosave', true)
  // How colour labels look in Notes: small dots or tinted bands.
  const { style: noteColourStyle, setStyle: setNoteColourStyle } = useNoteColourStyle()

  function resetAppearanceDefaults() {
    setFontFamily('system-ui')
    setFontSize(14)
    if (!darkMode) toggleTheme()
    onToast?.('success', 'Appearance reset to defaults')
  }

  function resetEditorDefaults() {
    setAutosaveInterval(2)
    setNotesAutosave(true)
    setNoteColourStyle('dot')
    setOcrLanguage('eng')
    useUiStore.setState({ defaultTitle: '', dailyWordGoal: 0 })
    onToast?.('success', 'Editor settings reset to defaults')
  }

  useMounted(() => {
    void useTemplatesStore.getState().fetchAll()
  })

  return (
    <>
      <SettingsSection
        title="Appearance"
        icon={Sun}
        description="Customize the look and feel"
        settingKey="Appearance"
        resetLabel="Reset"
        onReset={resetAppearanceDefaults}
      >
        <SettingRow label="Dark mode">
          <ToggleSwitch
            modelValue={darkMode}
            label="Toggle dark mode"
            onUpdateModelValue={() => toggleTheme()}
          />
        </SettingRow>
        <SettingRow icon={Type} label="Font family">
          <select
            value={fontFamily}
            onChange={(e) => setFontFamily(e.target.value)}
            className="settings-select max-w-44"
          >
            {fontOptions.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow icon={Type} label={`Font size (${fontSize}px)`}>
          <input
            type="range"
            min="12"
            max="20"
            step="1"
            value={fontSize}
            onChange={(e) => setFontSize(+e.target.value)}
            className="w-28 accent-accent"
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Editor & Writing"
        icon={Sliders}
        description="Writing behavior, search, and preferences"
        resetLabel="Reset"
        onReset={resetEditorDefaults}
        cardClass="p-3"
      >
        <SettingGroup label="Writing">
          <SettingRow
            icon={Clock}
            label={`Auto-save (${autosaveInterval}s)`}
            description="How long after you stop typing entry and note changes are written to disk."
          >
            <input
              type="range"
              min="1"
              max="10"
              step="1"
              value={autosaveInterval}
              onChange={(e) => setAutosaveInterval(+e.target.value)}
              className="w-28 accent-accent"
            />
          </SettingRow>
          <SettingRow
            icon={Clock}
            label="Auto-save notes"
            description="Off: notes are saved only when you press Ctrl+S or Save."
          >
            <ToggleSwitch
              modelValue={notesAutosave}
              onUpdateModelValue={setNotesAutosave}
              label="Auto-save notes"
            />
          </SettingRow>
          <SettingRow
            icon={Palette}
            label="Note colour labels"
            description="Band shows a notebook's, note's or page's colour as a tinted band behind its name, page tab and title. Dot keeps the small marker."
          >
            <select
              value={noteColourStyle}
              onChange={(e) => setNoteColourStyle(e.target.value as NoteColourStyle)}
              className="settings-select w-36"
              aria-label="Note colour labels"
            >
              <option value="dot">Dot</option>
              <option value="band">Band</option>
            </select>
          </SettingRow>
          <SettingRow
            icon={Eye}
            label="OCR language"
            description="Used when extracting text from attached images."
          >
            <select
              value={ocrLanguage}
              onChange={(e) => setOcrLanguage(e.target.value)}
              className="settings-select w-36"
            >
              {ocrLanguages.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </SettingRow>
          <SettingRow
            icon={ScanText}
            label="Auto-OCR images"
            description="Extract text from images automatically when you add them. Off keeps images as-is — you can still OCR any image manually."
          >
            <ToggleSwitch
              modelValue={autoOcrImages}
              onUpdateModelValue={setAutoOcrImages}
              label="Auto-OCR images"
            />
          </SettingRow>
          <SettingRow icon={Type} label="Default title">
            <input
              value={defaultTitle}
              onChange={(e) => useUiStore.setState({ defaultTitle: e.target.value })}
              placeholder="e.g. Daily Journal"
              className="settings-input w-44"
            />
          </SettingRow>
          <SettingRow
            icon={Type}
            label="Auto-title from first line"
            description="When the title is empty, use the body's first meaningful line (markdown stripped). A title you typed is never overwritten."
          >
            <ToggleSwitch
              modelValue={autoTitle}
              onUpdateModelValue={setAutoTitle}
              label="Auto-title from first line"
            />
          </SettingRow>
          <SettingRow
            icon={Target}
            label="Daily word goal"
            description="Shown in the editor status bar as today's running total. 0 disables it."
          >
            <input
              type="number"
              min="0"
              step="50"
              // A string, so a retyped "05" is normalised to "5" right away.
              value={String(dailyWordGoal)}
              onChange={(e) =>
                useUiStore.setState({
                  dailyWordGoal: Math.max(0, Math.round(+e.target.value || 0)),
                })
              }
              className="settings-input w-24"
              aria-label="Daily word goal"
            />
          </SettingRow>
        </SettingGroup>

        <SettingGroup label="Search">
          <SettingRow icon={Search} label="Search mode">
            <select
              value={searchMode}
              onChange={(e) =>
                useSearchStore.setState({ searchMode: e.target.value as SearchMode })
              }
              className="settings-select w-32"
            >
              <option value="hybrid">Hybrid</option>
              <option value="keyword">Keyword</option>
              <option value="semantic">Semantic</option>
            </select>
          </SettingRow>
          <p className="text-[10.5px] text-text-muted pl-[31px] leading-snug">
            {searchMode === 'hybrid' ? (
              <span>Combines keyword and semantic search for best results.</span>
            ) : searchMode === 'keyword' ? (
              <span>Fast text matching. Works without AI models.</span>
            ) : (
              <span>Finds entries by meaning, not just words. Requires an embedding model.</span>
            )}
          </p>
        </SettingGroup>

        <SettingGroup label="Preferences">
          <SettingRow icon={LayoutTemplate} label="Default template">
            <select
              value={defaultTemplateId ?? ''}
              onChange={(e) => {
                setDefaultTemplateId(e.target.value ? Number(e.target.value) : null)
                setTemplateAutoPickCleared(true)
              }}
              className="settings-select max-w-44"
            >
              <option value="">None</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </SettingRow>
        </SettingGroup>
      </SettingsSection>

      <AccordionItem
        title="Keyboard Shortcuts"
        icon={Keyboard}
        description="Quick reference for editor shortcuts"
      >
        <div className="divide-y divide-border -m-3">
          {shortcuts.map((s) => (
            <div key={s.keys} className="flex items-center justify-between px-3 py-1.5">
              <span className="text-[12px] text-text-secondary">{s.desc}</span>
              <kbd className="px-1.5 py-0.5 bg-surface-hover rounded-md text-[10px] font-mono text-text-muted border border-border">
                {s.keys}
              </kbd>
            </div>
          ))}
        </div>
      </AccordionItem>
    </>
  )
}
