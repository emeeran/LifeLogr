import { create } from 'zustand'
import { navigateTo, type ViewType } from '../navigation'
import { persistFields, readPersisted, withDerived } from './lib'

export type { ViewType }
export type DrawerPanel = 'ai' | 'attachments' | 'context'

/** Share of the window the journal editor takes until the user drags it. */
export const EDITOR_DEFAULT_RATIO = 0.45
/** The editor may grow to this share of the window (the calendar keeps the rest). */
export const EDITOR_MAX_RATIO = 0.7
export const EDITOR_MIN_WIDTH = 320

export function clampEditorWidth(w: number, windowWidth: number): number {
  const max = Math.max(EDITOR_MIN_WIDTH, windowWidth * EDITOR_MAX_RATIO)
  return Math.round(Math.min(max, Math.max(EDITOR_MIN_WIDTH, w)))
}

const PERSISTED = {
  activeView: { key: 'lifelogr-view', default: 'calendar' as ViewType },
  sidebarCollapsed: { key: 'lifelogr-sidebar-collapsed', default: false as boolean },
  // Persisted: reopening the app keeps the layout the user left it in.
  detailPanelOpen: { key: 'lifelogr-detail-panel-open', default: true as boolean },
  darkMode: { key: 'lifelogr-dark', default: true as boolean },
  fontFamily: { key: 'lifelogr-font', default: 'system-ui' as string },
  fontSize: { key: 'lifelogr-font-size', default: 14 as number },
  // Journal editor column. null = never dragged → a proportional default
  // (EDITOR_DEFAULT_RATIO of the window) so the editor isn't a narrow strip on
  // wide screens. A dragged width is remembered, clamped to the window live.
  // (New key: the old 'lifelogr-right-panel-width' stored 480 for everyone.)
  editorWidthPref: { key: 'lifelogr-editor-width', default: null as number | null },
  defaultTitle: { key: 'lifelogr-default-title', default: '' as string },
  // Daily word-count goal — 0 disables the goal chip in the editor status bar.
  dailyWordGoal: { key: 'lifelogr-daily-word-goal', default: 0 as number },
  // Composer context sidebar (local photos + ICS calendar). Master opt-in: when
  // false, the editor shows no entry point and the app never touches the
  // filesystem — the backend endpoints are stateless, so gating here is total.
  contextSidebarEnabled: { key: 'lifelogr-context-enabled', default: false as boolean },
  scribbleOpen: { key: 'lifelogr-scribble-open', default: false as boolean },
  // Distraction-free writing: hides sidebar + center list, full-width editor.
  // Distinct from the editor's own focusMode/fullscreen (a per-editor control).
  zenMode: { key: 'lifelogr-zen-mode', default: false as boolean },
}

type Persisted = { [K in keyof typeof PERSISTED]: (typeof PERSISTED)[K]['default'] }

export interface UiState extends Persisted {
  /** null = closed, -1 = a new entry, else the entry id. */
  editingEntryId: number | null
  newEntryDate: string | null
  /** Marks the default-open editor of the first load (vs an explicit "New
   *  entry" click): only the auto-open may be transparently re-pointed at an
   *  existing entry for the same date (see EntryEditor's loadEntry). */
  autoOpenedEditor: boolean
  windowWidth: number
  /** Pending switch (used by the save-prompt dialog). */
  pendingSwitch: { entryId: number; date?: string } | null
  showSavePrompt: boolean
  /** Shared editor-dirty flags, one per editor surface. Each editor mirrors its
   *  dirty state here so the router guard (router.tsx) can block route changes
   *  that would silently drop unsaved edits. */
  editorIsDirty: boolean
  notesEditorIsDirty: boolean
  searchPaletteOpen: boolean
  /** Lets a component jump straight to a Settings tab. */
  requestedSettingsTab: string | null
  /** Optional sub-pill for tabbed tabs (e.g. Data's "Maintenance" panel) so a
   *  deep link can land on the exact panel. Consumed by SettingsView and passed
   *  down as a prop. */
  requestedDataPill: string | null
  /** Tool drawer (side panel — only one panel open at a time). */
  activeDrawer: DrawerPanel | null
  /** Ctrl+Shift+N from anywhere: NotesView consumes this once it has loaded
   *  (or immediately, when it is already mounted) and creates a note. */
  pendingNewNote: boolean
  /** Bumped by every explicit startEditing, so a repeated identical request
   *  (new draft → Discard) still reloads the editor even though the id and
   *  date didn't change. */
  editRequestNonce: number

  // ── Derived (never set these) ──
  rightPanelWidth: number
  showEditor: boolean
  hasDirtyEditor: boolean

  /** Clear both dirty flags (the user chose to abandon the edits). */
  clearDirtyEditors: () => void
  /** The mounted notes editor's save, registered while it is mounted, so a
   *  route change can persist pending (autosave-window) edits before the
   *  guard decides whether anything would actually be lost. */
  setNotesEditorFlush: (fn: (() => Promise<void>) | null) => void
  flushNotesEditor: () => Promise<void>
  /** Navigate to a view; resolves false when the unsaved-edit guard kept the
   *  user in place. `activeView` moves on success only. */
  setView: (view: ViewType) => Promise<boolean>
  /** Open a Settings tab; `pill` optionally targets a sub-panel of it. */
  requestSettingsTab: (id: string, pill?: string) => void
  startEditing: (entryId: number | null, date?: string) => void
  /** Check dirty and request edit switch — returns true if switched immediately. */
  requestEdit: (entryId: number, date?: string) => boolean
  /** Like requestEdit, but for a brand-new entry on a given date (the editor
   *  pre-fills that date via newEntryDate). Same dirty-editor guard. */
  requestNewEntry: (date?: string) => boolean
  confirmSwitchSave: () => void
  confirmSwitchDiscard: () => void
  cancelSwitch: () => void
  toggleSidebar: () => void
  toggleTheme: () => void
  setFontFamily: (f: string) => void
  setFontSize: (s: number) => void
  setRightPanelWidth: (w: number) => void
  /** Back to the proportional default (double-click the splitter). */
  resetRightPanelWidth: () => void
  requestNewNote: () => Promise<void>
  openSearchPalette: () => void
  closeSearchPalette: () => void
  toggleDrawer: (panel: DrawerPanel) => void
  closeDrawer: () => void
  toggleScribble: () => void
  toggleZenMode: () => void
}

export const useUiStore = create<UiState>()(
  withDerived<UiState>(
    (set, get) => {
      let notesEditorFlush: (() => Promise<void>) | null = null

      function applyTheme() {
        const { darkMode, fontFamily, fontSize } = get()
        const el = document.documentElement
        el.classList.toggle('dark', darkMode)
        el.style.setProperty('--editor-font', fontFamily)
        el.style.setProperty('--editor-font-size', `${fontSize}px`)
      }

      return {
        ...readPersisted(PERSISTED),
        // Default to new entry on first load so three-column layout is visible.
        editingEntryId: -1,
        newEntryDate: null,
        autoOpenedEditor: true,
        windowWidth: window.innerWidth,
        pendingSwitch: null,
        showSavePrompt: false,
        editorIsDirty: false,
        notesEditorIsDirty: false,
        searchPaletteOpen: false,
        requestedSettingsTab: null,
        requestedDataPill: null,
        activeDrawer: null,
        pendingNewNote: false,
        editRequestNonce: 0,
        rightPanelWidth: 0,
        showEditor: true,
        hasDirtyEditor: false,

        clearDirtyEditors: () => set({ editorIsDirty: false, notesEditorIsDirty: false }),
        setNotesEditorFlush(fn) {
          notesEditorFlush = fn
        },
        async flushNotesEditor() {
          if (get().notesEditorIsDirty && notesEditorFlush) await notesEditorFlush()
        },

        async setView(view) {
          const ok = await navigateTo(`/${view}`)
          if (ok) set({ activeView: view })
          return ok
        },
        requestSettingsTab(id, pill) {
          set({ requestedSettingsTab: id, requestedDataPill: pill ?? null })
          void get().setView('settings')
        },

        startEditing: (entryId, date) =>
          set((s) => ({
            editingEntryId: entryId,
            newEntryDate: date ?? null,
            autoOpenedEditor: false,
            editRequestNonce: s.editRequestNonce + 1,
          })),
        requestEdit(entryId, date) {
          const { showEditor, editorIsDirty, startEditing } = get()
          if (showEditor && editorIsDirty) {
            set({ pendingSwitch: { entryId, date }, showSavePrompt: true })
            return false
          }
          startEditing(entryId, date)
          return true
        },
        requestNewEntry: (date) => get().requestEdit(-1, date),
        // The caller (AppShell) handles the save, then calls startEditing.
        confirmSwitchSave: () => set({ showSavePrompt: false }),
        confirmSwitchDiscard() {
          const { pendingSwitch, startEditing } = get()
          set({ showSavePrompt: false, pendingSwitch: null })
          if (pendingSwitch) startEditing(pendingSwitch.entryId, pendingSwitch.date)
        },
        cancelSwitch: () => set({ showSavePrompt: false, pendingSwitch: null }),

        toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
        toggleTheme() {
          set((s) => ({ darkMode: !s.darkMode }))
          applyTheme()
        },
        setFontFamily(f) {
          set({ fontFamily: f })
          document.documentElement.style.setProperty('--editor-font', f)
        },
        setFontSize(s) {
          set({ fontSize: s })
          document.documentElement.style.setProperty('--editor-font-size', `${s}px`)
        },
        setRightPanelWidth: (w) =>
          set((s) => ({ editorWidthPref: clampEditorWidth(w, s.windowWidth) })),
        resetRightPanelWidth: () => set({ editorWidthPref: null }),

        async requestNewNote() {
          if (get().pendingNewNote) return // one in flight already (key repeat)
          set({ pendingNewNote: true })
          if (get().activeView === 'notes') return
          // A navigation the unsaved-edit guard cancels must not leave a stale
          // request behind.
          if (!(await get().setView('notes'))) set({ pendingNewNote: false })
        },

        openSearchPalette: () => set({ searchPaletteOpen: true }),
        closeSearchPalette: () => set({ searchPaletteOpen: false }),
        toggleDrawer: (panel) =>
          set((s) => ({ activeDrawer: s.activeDrawer === panel ? null : panel })),
        closeDrawer: () => set({ activeDrawer: null }),
        toggleScribble: () => set((s) => ({ scribbleOpen: !s.scribbleOpen })),
        toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode })),
      }
    },
    (s) => ({
      rightPanelWidth: clampEditorWidth(
        s.editorWidthPref ?? s.windowWidth * EDITOR_DEFAULT_RATIO,
        s.windowWidth,
      ),
      showEditor: s.editingEntryId !== null,
      hasDirtyEditor: s.editorIsDirty || s.notesEditorIsDirty,
    }),
  ),
)
persistFields(useUiStore, PERSISTED)

window.addEventListener('resize', () => useUiStore.setState({ windowWidth: window.innerWidth }))

// Apply on store creation so refresh keeps theme + font prefs.
{
  const { darkMode, fontFamily, fontSize } = useUiStore.getState()
  const el = document.documentElement
  el.classList.toggle('dark', darkMode)
  el.style.setProperty('--editor-font', fontFamily)
  el.style.setProperty('--editor-font-size', `${fontSize}px`)
}

// Auto-collapse sidebar on small screens.
if (window.innerWidth < 768) useUiStore.setState({ sidebarCollapsed: true })
