import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import {
  AlertTriangle,
  CalendarClock,
  Paperclip,
  Save,
  Sparkles,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { mediaApi } from '../../api/media'
import { useHotkey } from '../../composables/useHotkey'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useModalFocus } from '../../composables/useModalFocus'
import { useMounted } from '../../composables/useMounted'
import { useUpdateChecker } from '../../composables/useUpdateChecker'
import { useWindowSize } from '../../composables/useWindowSize'
import { useEntriesStore } from '../../stores/entries'
import { useToastStore } from '../../stores/toast'
import {
  EDITOR_MAX_RATIO,
  EDITOR_MIN_WIDTH,
  useUiStore,
  type DrawerPanel,
} from '../../stores/ui'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import { APP_VERSION } from '../../version'
import CrashProbe from '../common/CrashProbe'
import ErrorBoundary from '../common/ErrorBoundary'
import Transition from '../common/Transition'
import { runTransition } from '../common/transitionClasses'
import EntryDetail from '../entry/EntryDetail'
import EntryEditor from '../entry/EntryEditor'
import type { EntryEditorHandle, EntryEditorLive } from '../entry/entryEditorHandle'
import ScribblePad from '../scribble/ScribblePad'
import SearchPalette from '../search/SearchPalette'
import PanelSplitter from './PanelSplitter'
import Sidebar from './Sidebar'
import './AppShell.css'

const AiDrawerPanel = lazy(() => import('../entry/AiDrawerPanel'))
const AttachmentsPanel = lazy(() => import('../entry/AttachmentsPanel'))
const ContextDrawerPanel = lazy(() => import('../entry/ContextDrawerPanel'))
const WhatsNewDialog = lazy(() => import('../settings/dialogs/WhatsNewDialog'))
const KeyboardShortcutsDialog = lazy(() => import('../common/KeyboardShortcutsDialog'))

const DRAWERS: Record<DrawerPanel, { title: string; icon: LucideIcon }> = {
  ai: { title: 'AI Assistant', icon: Sparkles },
  attachments: { title: 'Attachments', icon: Paperclip },
  context: { title: 'Context', icon: CalendarClock },
}

const NO_LIVE: EntryEditorLive = { attachments: [], entryDate: '', entryId: null }

/** Everything beside the routed view: a crash there must not take the shell
 *  down, and its chunk may still be loading. */
function Panel({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary silent>
      <Suspense fallback={null}>{children}</Suspense>
    </ErrorBoundary>
  )
}

export default function AppShell() {
  const ui = useUiStore()
  const hasCurrentEntry = useEntriesStore((s) => s.currentEntry !== null)
  // e2e hook (BLANK-8): ?crash=1 swaps the routed view for a component that
  // throws, proving the ErrorBoundary catches it (see CrashProbe.tsx).
  const { pathname, search } = useLocation()
  const crashProbe = new URLSearchParams(search).get('crash') === '1'

  const editor = useRef<EntryEditorHandle>(null)
  const [live, setLive] = useState(NO_LIVE)
  // OCR language from Settings → Appearance (same key the settings tab writes).
  const [ocrLang] = useLocalStorage('lifelogr-ocr-language', 'eng')

  const { showEditor, zenMode } = ui
  const showDetail = ui.detailPanelOpen && hasCurrentEntry && !showEditor
  const drawer = showEditor && ui.activeDrawer ? DRAWERS[ui.activeDrawer] : null
  // The shared journal editor + detail surface belongs only to the Journal
  // (calendar) view. Notes has its own editor inside NotesView; every other view
  // is full-bleed, so the right panel + splitter stay hidden off-calendar.
  const isJournalView = ui.activeView === 'calendar'

  // ── Global shortcuts (useHotkey: one shared keydown listener) ──
  // The typing guard keeps these out of the editors' textareas, so Ctrl+K stays
  // inline code while typing and opens search everywhere else. Ctrl+N and
  // Ctrl+Shift+N are left to the browser (new window, private window).
  const [showShortcuts, setShowShortcuts] = useState(false)
  useHotkey('mod+k', () => ui.openSearchPalette())
  useHotkey('mod+.', () => ui.toggleZenMode())
  useHotkey('mod+,', () => void ui.setView('settings'))
  useHotkey('mod+/', () => setShowShortcuts(true))
  useHotkey('?', () => setShowShortcuts(true))

  const { width: windowWidth } = useWindowSize()
  const editorMaxWidth = Math.max(EDITOR_MIN_WIDTH, Math.round(windowWidth * EDITOR_MAX_RATIO))

  // ── First-run "What's New" dialog + weekly auto update check ──
  const { hasUnseenVersion, maybeAutoCheck } = useUpdateChecker()
  const [showWhatsNew, setShowWhatsNew] = useState(false)
  // The dialog's chunk embeds the changelog, so it stays unloaded until the
  // first open — and mounted from then on, so the close fade still plays.
  const [whatsNewMounted, setWhatsNewMounted] = useState(false)
  useMounted(() => {
    // Best-effort weekly background check (opt-in via General settings).
    // Fire-and-forget — must never interrupt startup or the user.
    void maybeAutoCheck()
    // Show the changelog dialog once per version upgrade (or on fresh install).
    // APP_VERSION 'unknown' = dev run with no build-time version injected —
    // showing a "welcome to vunknown" modal there is just noise.
    if (!hasUnseenVersion || APP_VERSION === 'unknown') return
    // Defer a tick so the app shell renders first.
    const timer = setTimeout(() => {
      setWhatsNewMounted(true)
      setShowWhatsNew(true)
    }, 300)
    return () => clearTimeout(timer)
  })

  // ── Route transition: an enter-only fade on the routed view ──
  const main = useRef<HTMLElement>(null)
  const fadedPath = useRef(pathname)
  useLayoutEffect(() => {
    if (fadedPath.current === pathname) return
    fadedPath.current = pathname
    const view = main.current?.firstElementChild
    if (view) return runTransition(view, 'route-fade', 'enter')
  }, [pathname])

  // ── Save prompt actions ──
  async function handleSave() {
    // save() resolves false when nothing was written — switching anyway would
    // abandon the edits the user just asked to save.
    const saved = (await editor.current?.save()) !== false
    if (!saved) {
      useToastStore.getState().error('Save failed — staying on this entry.')
      ui.cancelSwitch()
      return
    }
    const pending = useUiStore.getState().pendingSwitch
    ui.confirmSwitchSave()
    if (pending) ui.startEditing(pending.entryId, pending.date)
  }

  // Save-prompt dialog a11y: focus trap + Esc + focus restore.
  const savePromptModal = useModalFocus(ui.showSavePrompt, ui.cancelSwitch)

  // ── Drawer panel callbacks ──
  async function onExtractText(id: number) {
    const toast = useToastStore.getState()
    try {
      const { text } = await mediaApi.extractText(id, ocrLang)
      // Append through the editor's own input chain (dirty flag, autosave,
      // preview re-render) instead of mutating its internals from outside.
      const appended = editor.current?.appendTextWithOcr(text)
      if (!appended) toast.info('No text was detected in this image.')
    } catch (e: unknown) {
      toast.error(`OCR failed: ${errorMessage(e)}`)
    }
  }

  return (
    <div className="flex h-screen overflow-hidden bg-surface">
      {/* Sidebar */}
      <Sidebar hidden={zenMode} />

      {/* Scribble Pad (slide-in panel) */}
      <Transition name="scribble-slide" show={ui.scribbleOpen && !zenMode}>
        <div className="shrink-0 w-[280px] overflow-hidden">
          <Panel>
            <ScribblePad onClose={() => useUiStore.setState({ scribbleOpen: false })} />
          </Panel>
        </div>
      </Transition>

      {/* Center panel (kept mounted even when drawer is open; just hidden) */}
      <main
        ref={main}
        className="flex-1 flex flex-col min-w-0 bg-surface relative"
        style={{ display: drawer || zenMode ? 'none' : undefined }}
      >
        <ErrorBoundary>{crashProbe ? <CrashProbe /> : <Outlet />}</ErrorBoundary>

        {/* Save prompt overlay */}
        <Transition name="prompt" show={ui.showSavePrompt}>
          <div className="absolute inset-0 bg-black/30 flex items-center justify-center z-50">
            <div
              ref={savePromptModal.container}
              role="dialog"
              aria-modal="true"
              aria-label="Unsaved changes"
              tabIndex={-1}
              className="glass-panel rounded-lg p-4 w-72 space-y-3"
              onKeyDown={savePromptModal.onKeydown}
            >
              <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <AlertTriangle size={16} className="text-amber-400" />
                Unsaved changes
              </div>
              <p className="text-xs text-text-secondary">
                You have unsaved content. Save before switching?
              </p>
              <div className="flex gap-2 justify-end">
                <button
                  className="flex items-center gap-1 px-2.5 py-1 text-xs bg-danger/15 text-danger hover:bg-danger/25 rounded cursor-pointer transition-colors"
                  onClick={ui.confirmSwitchDiscard}
                >
                  <Trash2 size={12} /> Discard
                </button>
                <button
                  className="flex items-center gap-1 px-2.5 py-1 text-xs bg-surface-hover text-text-secondary hover:text-text-primary rounded cursor-pointer transition-colors"
                  onClick={ui.cancelSwitch}
                >
                  <X size={12} /> Cancel
                </button>
                <button
                  className="flex items-center gap-1 px-2.5 py-1 text-xs bg-accent text-white hover:bg-accent/90 rounded cursor-pointer transition-colors"
                  onClick={handleSave}
                >
                  <Save size={12} /> Save
                </button>
              </div>
            </div>
          </div>
        </Transition>
      </main>

      {/* Tool Drawer (side panel between calendar and editor) */}
      <Transition name="ai-drawer" show={drawer !== null}>
        <div className="shrink-0 w-80 bg-surface border-l border-r border-border overflow-y-auto overflow-x-hidden flex flex-col relative z-10">
          <div className="flex items-center justify-between px-3 py-2 border-b border-border">
            <span className="text-xs font-medium text-text-primary flex items-center gap-1">
              {drawer && <drawer.icon size={14} />} {drawer?.title}
            </span>
            <button
              onClick={ui.closeDrawer}
              className="text-text-muted hover:text-text-primary cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
          {/* Dynamic panel content */}
          <Panel key={ui.activeDrawer}>
            {ui.activeDrawer === 'ai' && (
              <AiDrawerPanel
                getSelection={() => editor.current?.getSelection() ?? ''}
                applyText={(t) => editor.current?.applyToSelection(t)}
              />
            )}
            {ui.activeDrawer === 'attachments' && (
              <AttachmentsPanel
                attachments={live.attachments}
                onAdd={() => editor.current?.triggerFileInput()}
                onRemove={(id) => void editor.current?.removeAttachment(id)}
                onView={(index) => editor.current?.openViewer(index)}
                onExtractText={onExtractText}
              />
            )}
            {ui.activeDrawer === 'context' && (
              <ContextDrawerPanel
                entryDate={live.entryDate}
                entryId={live.entryId}
                onInsertText={(t) => editor.current?.applyToSelection(t)}
                onRefreshAttachments={() => void editor.current?.loadAttachments()}
              />
            )}
          </Panel>
        </div>
      </Transition>

      {/* Panel splitter */}
      {!zenMode && isJournalView && (showDetail || showEditor) && (
        <PanelSplitter
          modelValue={ui.rightPanelWidth}
          min={EDITOR_MIN_WIDTH}
          max={editorMaxWidth}
          side="right"
          title="Drag to resize · double-click to reset"
          onUpdateModelValue={ui.setRightPanelWidth}
          onReset={ui.resetRightPanelWidth}
        />
      )}

      {/* Right panel: entry detail or editor (full-width when Zen Mode is on) */}
      {isJournalView && (showEditor || (!zenMode && showDetail)) && (
        <div
          className={cx(
            'bg-editor overflow-y-auto transition-all duration-200',
            zenMode ? 'flex-1 min-w-0' : 'shrink-0 border-l border-border',
          )}
          style={zenMode ? undefined : { width: `${ui.rightPanelWidth}px` }}
        >
          <Panel key={showEditor ? 'editor' : 'detail'}>
            {showEditor ? <EntryEditor ref={editor} onLiveChange={setLive} /> : <EntryDetail />}
          </Panel>
        </div>
      )}

      {/* Global search palette */}
      {ui.searchPaletteOpen && (
        <Panel>
          <SearchPalette />
        </Panel>
      )}

      {/* First-run / upgrade "What's New" dialog. Not mounted until first opened:
          its async chunk embeds the changelog and used to load at every startup. */}
      {whatsNewMounted && (
        <Panel>
          <WhatsNewDialog modelValue={showWhatsNew} onUpdateModelValue={setShowWhatsNew} />
        </Panel>
      )}

      {/* Keyboard shortcuts cheatsheet (? / Ctrl+/) */}
      {showShortcuts && (
        <Panel>
          <KeyboardShortcutsDialog onClose={() => setShowShortcuts(false)} />
        </Panel>
      )}

      {/* Zen mode exit affordance */}
      {zenMode && (
        <button
          className="fixed top-3 right-3 z-50 flex items-center gap-1 px-2.5 py-1.5 rounded-full glass-panel text-xs text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
          title="Exit Zen Mode (Ctrl+.)"
          onClick={ui.toggleZenMode}
        >
          <X size={12} /> Exit Zen
        </button>
      )}
    </div>
  )
}
