import { lazy, Suspense, useRef, useState } from 'react'
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Database,
  Heart,
  Info,
  Palette,
  Search,
  Shield,
  Smartphone,
  Tags,
  X,
} from 'lucide-react'
import { useLocalStorage } from '../../composables/useLocalStorage'
import { useStableCallback } from '../../composables/useStableCallback'
import { useUnmounted } from '../../composables/useMounted'
import { useWatch } from '../../composables/useWatch'
import { useUiStore } from '../../stores/ui'
import { cx } from '../../utils/cx'
import Transition from '../common/Transition'
import { SEARCH_INDEX, type SearchEntry } from './searchIndex'
import { SettingsHighlightContext } from './shared/settingsHighlight'
import type { ToastType } from './shared/toast'
import AppearanceTab from './tabs/AppearanceTab'
import './SettingsView.css'

// Every tab but the default (Appearance) is lazy: only the open tab's chunk is
// fetched. Dedication in particular hosts the memorial tribute and its photo.
const TAB_LOADERS = {
  ai: () => import('./tabs/AITab'),
  data: () => import('./tabs/DataTab'),
  tags: () => import('./tabs/TagsTab'),
  sync: () => import('./tabs/SyncTab'),
  privacy: () => import('./tabs/PrivacyTab'),
  dedication: () => import('./tabs/DedicationTab'),
  about: () => import('./tabs/AboutTab'),
}
const AITab = lazy(TAB_LOADERS.ai)
const DataTab = lazy(TAB_LOADERS.data)
const TagsTab = lazy(TAB_LOADERS.tags)
const SyncTab = lazy(TAB_LOADERS.sync)
const PrivacyTab = lazy(TAB_LOADERS.privacy)
const DedicationTab = lazy(TAB_LOADERS.dedication)
const AboutTab = lazy(TAB_LOADERS.about)

// ── Tab navigation ──
const TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'ai', label: 'AI', icon: Brain },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'tags', label: 'Tags', icon: Tags },
  { id: 'sync', label: 'Sync', icon: Smartphone },
  { id: 'privacy', label: 'Privacy', icon: Shield },
  { id: 'dedication', label: 'Dedication', icon: Heart },
  { id: 'about', label: 'About', icon: Info },
]
// Map stale tab ids from the old 8-tab layout → the new one, so an existing
// user's persisted selection isn't a blank screen after upgrade.
const LEGACY_TAB: Record<string, string> = {
  general: 'appearance',
  notes: 'appearance',
  features: 'appearance',
  'data-backup': 'data',
  diagnostics: 'data',
}
function migrateTabId(id: string): string {
  return TABS.some((t) => t.id === id) ? id : (LEGACY_TAB[id] ?? 'appearance')
}

// ── Settings search ──
function filterTabs(query: string) {
  if (!query) return TABS
  const matched = new Set(
    SEARCH_INDEX.filter(
      (e) =>
        e.label.toLowerCase().includes(query) ||
        e.keywords.some((k) => k.includes(query) || query.includes(k)),
    ).map((e) => e.tab),
  )
  return TABS.filter((t) => matched.has(t.id) || t.label.toLowerCase().includes(query))
}

/** Best matching entry for the current query (for "jump to" highlight). */
function findBestMatch(query: string): SearchEntry | null {
  if (!query) return null
  // Prefer a label that starts with the query, then any label/keyword match.
  return (
    SEARCH_INDEX.find((e) => e.label.toLowerCase().startsWith(query)) ??
    SEARCH_INDEX.find(
      (e) =>
        e.label.toLowerCase().includes(query) || e.keywords.some((k) => k.includes(query)),
    ) ??
    null
  )
}

/** How long a jump waits for the target section to appear once its tab's chunk
 *  has loaded: React reveals a suspended tab a few frames later. */
const REVEAL_TIMEOUT_MS = 1000

export default function SettingsView() {
  const [storedTab, setStoredTab] = useLocalStorage('lifelogr-settings-tab', 'appearance')

  // Deep-linking: a component can request a Settings tab. The request wins over
  // the stored tab at once; the effect below then persists and consumes it.
  const requestedTab = useUiStore((s) => s.requestedSettingsTab)
  const activeTab = migrateTabId(requestedTab ?? storedTab)
  useWatch(
    requestedTab,
    (id) => {
      if (!id) return
      setStoredTab(id)
      useUiStore.setState({ requestedSettingsTab: null })
    },
    { immediate: true },
  )
  // Same idea for Data's sub-pills: consumed here, handed to DataTab as a prop
  // (which is only mounted while its tab is active — hence the local relay).
  const requestedPill = useUiStore((s) => s.requestedDataPill)
  const [dataPillRequest, setDataPillRequest] = useState<string | null>(null)
  useWatch(
    requestedPill,
    (pill) => {
      if (!pill) return
      setDataPillRequest(pill)
      useUiStore.setState({ requestedDataPill: null })
    },
    { immediate: true },
  )

  const [searchQuery, setSearchQuery] = useState('')
  const searchLower = searchQuery.toLowerCase().trim()
  const filteredTabs = filterTabs(searchLower)
  const [highlightKey, setHighlightKey] = useState<string | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const jumpSeq = useRef(0)

  function scrollToSetting(key: string) {
    const seq = jumpSeq.current
    const deadline = performance.now() + REVEAL_TIMEOUT_MS
    const attempt = () => {
      if (seq !== jumpSeq.current) return // superseded or unmounted
      const el = document.querySelector(`[data-setting-key="${key}"]`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      else if (performance.now() < deadline) requestAnimationFrame(attempt)
    }
    requestAnimationFrame(attempt)
  }

  /** When the user presses Enter in the search box, jump to the best match and
   *  briefly highlight its row. */
  async function jumpToMatch() {
    const m = findBestMatch(searchLower)
    if (!m) return
    const seq = ++jumpSeq.current
    clearTimeout(highlightTimer.current)
    setStoredTab(m.tab)
    setSearchQuery('')
    setHighlightKey(m.label)
    // Lazy tabs: wait for the target tab's chunk so its rows exist to scroll to.
    await (TAB_LOADERS as Record<string, (() => Promise<unknown>) | undefined>)[m.tab]?.()
    if (seq !== jumpSeq.current) return
    highlightTimer.current = setTimeout(() => setHighlightKey(null), 1800)
    scrollToSetting(m.label)
  }

  // ── Toast ──
  const [toast, setToast] = useState<{ type: ToastType; message: string } | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const showToast = useStableCallback((type: ToastType, message: string) => {
    clearTimeout(toastTimer.current)
    setToast({ type, message })
    toastTimer.current = setTimeout(() => setToast(null), 3000)
  })

  useUnmounted(() => {
    jumpSeq.current++
    clearTimeout(highlightTimer.current)
    clearTimeout(toastTimer.current)
  })

  return (
    <SettingsHighlightContext value={highlightKey}>
      <div className="flex flex-col h-full">
        <div className="px-4 py-2.5 border-b border-border">
          <h2 className="text-xs font-semibold text-text-primary tracking-wide">Settings</h2>
        </div>

        <div className="flex flex-1 min-h-0">
          <nav
            className="w-40 shrink-0 border-r border-border py-2 px-2 space-y-0.5 overflow-y-auto"
            aria-label="Settings sections"
          >
            <div className="mb-2">
              <div className="flex items-center gap-1.5 bg-surface border border-border rounded-md px-2 py-1">
                <Search size={12} className="text-text-muted shrink-0" aria-hidden="true" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search..."
                  className="bg-transparent text-[11px] text-text-primary outline-none w-full placeholder-text-muted"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void jumpToMatch()
                  }}
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="text-text-muted hover:text-text-primary cursor-pointer shrink-0"
                    aria-label="Clear search"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              {searchQuery && (
                <p className="text-[9px] text-text-muted mt-1 px-1">Press Enter to jump</p>
              )}
            </div>
            {filteredTabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setStoredTab(id)}
                aria-current={activeTab === id ? 'page' : undefined}
                className={cx(
                  'w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[12px] font-medium cursor-pointer transition-colors',
                  activeTab === id
                    ? 'bg-accent/15 text-accent'
                    : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                )}
              >
                <Icon size={14} aria-hidden="true" />
                {label}
              </button>
            ))}
            {!filteredTabs.length && (
              <div className="px-2 py-2 text-[11px] text-text-muted text-center">
                No matching settings.
              </div>
            )}
          </nav>

          <div
            className={cx(
              'flex-1 min-h-0',
              activeTab === 'dedication'
                ? 'overflow-hidden'
                : 'overflow-y-auto px-5 py-3 space-y-3',
            )}
          >
            {/* Keyed, so a loading tab never keeps the previous one mounted. */}
            <Suspense key={activeTab} fallback={null}>
              {activeTab === 'appearance' && <AppearanceTab onToast={showToast} />}
              {activeTab === 'ai' && <AITab onToast={showToast} />}
              {activeTab === 'data' && (
                <DataTab requestedPill={dataPillRequest} onToast={showToast} />
              )}
              {activeTab === 'tags' && <TagsTab onToast={showToast} />}
              {activeTab === 'sync' && <SyncTab onToast={showToast} />}
              {activeTab === 'privacy' && <PrivacyTab />}
              {activeTab === 'dedication' && <DedicationTab />}
              {activeTab === 'about' && <AboutTab onToast={showToast} />}
            </Suspense>
          </div>
        </div>

        <Transition name="settings-toast" show={!!toast}>
          {toast && (
            <div
              className={cx(
                'absolute bottom-3 left-3 right-3 flex items-center gap-2 px-3 py-1.5 rounded-md border text-[12px]',
                {
                  'bg-green-900/80 border-green-700 text-green-200': toast.type === 'success',
                  'bg-red-900/80 border-red-700 text-red-200': toast.type === 'error',
                  'bg-surface border-border text-text-primary': toast.type === 'info',
                },
              )}
            >
              {toast.type === 'success' ? (
                <CheckCircle2 size={14} />
              ) : toast.type === 'error' ? (
                <AlertTriangle size={14} />
              ) : (
                <Info size={14} />
              )}
              {toast.message}
              <button
                className="ml-auto p-0.5 cursor-pointer"
                aria-label="Dismiss notification"
                onClick={() => setToast(null)}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </Transition>
      </div>
    </SettingsHighlightContext>
  )
}
