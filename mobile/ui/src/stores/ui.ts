import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { StorageSerializers, useLocalStorage, useWindowSize } from '@vueuse/core'
import router from '../router'
import { isNavigationFailure, NavigationFailureType } from 'vue-router'
import { isMobile } from '../utils/runtime'

export type ViewType =
  | 'today'
  | 'calendar'
  | 'timeline'
  | 'notes'
  | 'media'
  | 'trash'
  | 'settings'
  /** Phone-only hub (search, media, trash, settings). */
  | 'more'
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

export const useUiStore = defineStore('ui', () => {
  const activeView = useLocalStorage<ViewType>('lifelogr-view', isMobile ? 'today' : 'calendar')
  const sidebarCollapsed = useLocalStorage('lifelogr-sidebar-collapsed', false)
  // Persisted: reopening the app keeps the layout the user left it in.
  const detailPanelOpen = useLocalStorage('lifelogr-detail-panel-open', true)
  const editingEntryId = ref<number | null>(null)
  const newEntryDate = ref<string | null>(null)
  const darkMode = useLocalStorage('lifelogr-dark', true)
  const fontFamily = useLocalStorage<string>('lifelogr-font', 'system-ui')
  const fontSize = useLocalStorage<number>('lifelogr-font-size', 14)
  // Journal editor column. null = never dragged → a proportional default
  // (EDITOR_DEFAULT_RATIO of the window) so the editor isn't a narrow strip on
  // wide screens. A dragged width is remembered, clamped to the window live.
  // (New key: the old 'lifelogr-right-panel-width' stored 480 for everyone.)
  const editorWidthPref = useLocalStorage<number | null>(
    'lifelogr-editor-width',
    null,
    { serializer: StorageSerializers.object },
  )
  const { width: windowWidth } = useWindowSize()
  const rightPanelWidth = computed(() =>
    clampEditorWidth(
      editorWidthPref.value ?? windowWidth.value * EDITOR_DEFAULT_RATIO,
      windowWidth.value,
    ),
  )
  const defaultTitle = useLocalStorage<string>('lifelogr-default-title', '')
  // Daily word-count goal — 0 disables the goal chip in the editor status bar.
  const dailyWordGoal = useLocalStorage<number>('lifelogr-daily-word-goal', 0)
  // Composer context sidebar (local photos + ICS calendar). Master opt-in: when
  // false, the editor shows no entry point and the app never touches the
  // filesystem — the backend endpoints are stateless, so gating here is total.
  const contextSidebarEnabled = useLocalStorage('lifelogr-context-enabled', false)

  // Pending switch (used by save-prompt dialog)
  const pendingSwitch = ref<{ entryId: number; date?: string } | null>(null)
  const showSavePrompt = ref(false)
  // Shared editor-dirty flags, one per editor surface. The journal editor owns
  // `editorIsDirty`; the notes editor mirrors its `isDirty` into
  // `notesEditorIsDirty` so the router guard (see router.ts) can block route
  // changes that would silently drop unsaved edits from either surface.
  const editorIsDirty = ref(false)
  const notesEditorIsDirty = ref(false)
  const hasDirtyEditor = computed(
    () => editorIsDirty.value || notesEditorIsDirty.value,
  )

  /** The mounted notes editor's save, registered while it is mounted, so a
   *  route change can persist pending (autosave-window) edits before the
   *  guard decides whether anything would actually be lost. */
  let notesEditorFlush: (() => Promise<void>) | null = null
  function setNotesEditorFlush(fn: (() => Promise<void>) | null) {
    notesEditorFlush = fn
  }
  async function flushNotesEditor() {
    if (notesEditorIsDirty.value && notesEditorFlush) await notesEditorFlush()
  }

  /** Clear both dirty flags (the user chose to abandon the edits). */
  function clearDirtyEditors() {
    editorIsDirty.value = false
    notesEditorIsDirty.value = false
  }

  const showEditor = computed(() => editingEntryId.value !== null)

  // Global search palette
  const searchPaletteOpen = ref(false)

  // Lets a component (e.g. the health banner) jump straight to a Settings tab.
  const requestedSettingsTab = ref<string | null>(null)
  // Optional sub-pill for tabbed tabs (e.g. Data's "Maintenance" panel) so a
  // deep link can land on the exact panel, not whatever was last selected.
  // Consumed by SettingsView and passed down as a prop — DataTab itself stays
  // store-free (its mount test mounts without Pinia).
  const requestedDataPill = ref<string | null>(null)

  // Tool drawer (side panel — only one panel open at a time)
  const activeDrawer = ref<DrawerPanel | null>(null)

  // Scribble pad
  const scribbleOpen = useLocalStorage('lifelogr-scribble-open', false)

  // Distraction-free writing: hides sidebar + center list, full-width editor.
  // Distinct from the editor's own focusMode/fullscreen (a per-editor control).
  const zenMode = useLocalStorage('lifelogr-zen-mode', false)

  function openSearchPalette() {
    searchPaletteOpen.value = true
  }
  function closeSearchPalette() {
    searchPaletteOpen.value = false
  }

  function toggleDrawer(panel: DrawerPanel) {
    activeDrawer.value = activeDrawer.value === panel ? null : panel
  }
  function closeDrawer() {
    activeDrawer.value = null
  }

  function toggleScribble() {
    scribbleOpen.value = !scribbleOpen.value
  }

  function toggleZenMode() {
    zenMode.value = !zenMode.value
  }

  /**
   * Navigate to a view. `ViewType` doubles as the vue-router route name, so
   * the URL is the source of truth: this pushes the route (a no-op when
   * already there) and mirrors the flag on success only, so an aborted
   * navigation (the unsaved-edit guard) never leaves the sidebar pointing at
   * a view the user was kept out of. `router.afterEach` (main.ts) syncs the
   * flag back for browser Back/Forward and the initial load.
   */
  function setView(view: ViewType): Promise<boolean> {
    return router.push({ name: view }).then(
      (failure) => {
        // push resolves (not rejects) with a NavigationFailure when a guard
        // aborts it; only a confirmed (or already-there) navigation moves
        // the flag.
        if (!failure || isNavigationFailure(failure, NavigationFailureType.duplicated)) {
          activeView.value = view
          return true
        }
        return false
      },
      () => {
        // Navigation aborted/duplicated — leave current state untouched.
        return false
      },
    )
  }

  /** Switch to a specific Settings tab (used by the health banner's "View").
   *  `pill` optionally targets a sub-panel of tabbed tabs (Data's pills). */
  function requestSettingsTab(id: string, pill?: string) {
    requestedSettingsTab.value = id
    requestedDataPill.value = pill ?? null
    setView('settings')
  }

  /** Check dirty and request edit switch — returns true if switched immediately */
  function requestEdit(entryId: number, date?: string) {
    if (showEditor.value && editorIsDirty.value) {
      pendingSwitch.value = { entryId, date }
      showSavePrompt.value = true
      return false
    }
    startEditing(entryId, date)
    return true
  }

  /** Like requestEdit, but for a brand-new entry on a given date (the editor
   *  pre-fills that date via newEntryDate). Same dirty-editor guard. */
  function requestNewEntry(date?: string) {
    return requestEdit(-1, date)
  }

  function confirmSwitchSave() {
    showSavePrompt.value = false
    // Caller (AppShell) handles save then calls startEditing
  }

  function confirmSwitchDiscard() {
    showSavePrompt.value = false
    if (pendingSwitch.value) {
      startEditing(pendingSwitch.value.entryId, pendingSwitch.value.date)
      pendingSwitch.value = null
    }
  }

  function cancelSwitch() {
    showSavePrompt.value = false
    pendingSwitch.value = null
  }

  /** Bumped by every explicit startEditing, so a repeated identical request
   *  (Ctrl+N on a dirty new draft → Discard) still reloads the editor even
   *  though the id and date didn't change. */
  const editRequestNonce = ref(0)
  function startEditing(entryId: number | null, date?: string) {
    editingEntryId.value = entryId
    newEntryDate.value = date ?? null
    autoOpenedEditor.value = false
    editRequestNonce.value++
  }

  function toggleSidebar() {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  function toggleTheme() {
    darkMode.value = !darkMode.value
    applyTheme()
  }

  function applyTheme() {
    const el = document.documentElement
    el.classList.toggle('dark', darkMode.value)
    el.style.setProperty('--editor-font', fontFamily.value)
    el.style.setProperty('--editor-font-size', `${fontSize.value}px`)
  }

  function setFontFamily(f: string) {
    fontFamily.value = f
    document.documentElement.style.setProperty('--editor-font', f)
  }

  function setFontSize(s: number) {
    fontSize.value = s
    document.documentElement.style.setProperty('--editor-font-size', `${s}px`)
  }

  function setRightPanelWidth(w: number) {
    editorWidthPref.value = clampEditorWidth(w, windowWidth.value)
  }
  /** Back to the proportional default (double-click the splitter). */
  function resetRightPanelWidth() {
    editorWidthPref.value = null
  }

  // Ctrl+Shift+N from anywhere: NotesView consumes this once it has loaded
  // (or immediately, when it is already mounted) and creates a note.
  // Set only once Notes is actually reached: a navigation the unsaved-edit
  // guard cancels must not leave a stale request behind.
  const pendingNewNote = ref(false)
  async function requestNewNote() {
    if (pendingNewNote.value) return // one in flight already (key repeat)
    if (activeView.value === 'notes') {
      pendingNewNote.value = true
      return
    }
    pendingNewNote.value = true
    if (!(await setView('notes'))) pendingNewNote.value = false
  }

  // Apply on store creation so refresh keeps theme + font prefs
  applyTheme()

  // Auto-collapse sidebar on small screens
  if (window.innerWidth < 768) {
    sidebarCollapsed.value = true
  }

  // Default to new entry on first load so three-column layout is visible.
  // autoOpenedEditor marks this default-open (vs an explicit "New entry"
  // click): only the auto-open may be transparently re-pointed at an
  // existing entry for the same date (see EntryEditor's loadEntry).
  const autoOpenedEditor = ref(false)
  // Mobile never auto-opens the composer: the FAB is the entry point (PRD
  // G1) and a hidden editor state would suppress it.
  if (!isMobile && editingEntryId.value === null) {
    editingEntryId.value = -1
    autoOpenedEditor.value = true
  }

  return {
    activeView,
    sidebarCollapsed,
    detailPanelOpen,
    editingEntryId,
    newEntryDate,
    autoOpenedEditor,
    darkMode,
    fontFamily,
    fontSize,
    rightPanelWidth,
    defaultTitle,
    dailyWordGoal,
    contextSidebarEnabled,
    showEditor,
    showSavePrompt,
    pendingSwitch,
    editorIsDirty,
    notesEditorIsDirty,
    hasDirtyEditor,
    clearDirtyEditors,
    setNotesEditorFlush,
    flushNotesEditor,
    searchPaletteOpen,
    activeDrawer,
    scribbleOpen,
    zenMode,
    setView,
    startEditing,
    requestEdit,
    requestNewEntry,
    confirmSwitchSave,
    confirmSwitchDiscard,
    cancelSwitch,
    toggleSidebar,
    toggleTheme,
    setFontFamily,
    setFontSize,
    setRightPanelWidth,
    resetRightPanelWidth,
    pendingNewNote,
    editRequestNonce,
    requestNewNote,
    openSearchPalette,
    closeSearchPalette,
    toggleDrawer,
    closeDrawer,
    toggleScribble,
    toggleZenMode,
    requestedSettingsTab,
    requestedDataPill,
    requestSettingsTab,
  }
})
