import { useMemo, type KeyboardEvent } from 'react'
import DOMPurify from 'dompurify'
import { ArrowRight, Calendar, Clock, NotebookPen, Search as SearchIcon } from 'lucide-react'
import { confirm } from '../../composables/useConfirm'
import { formatDDMMYYYY } from '../../composables/useFormat'
import { useModalFocus } from '../../composables/useModalFocus'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { currentView, navigateTo } from '../../navigation'
import { useNotesStore } from '../../stores/notes'
import { useSearchStore } from '../../stores/search'
import { useUiStore } from '../../stores/ui'
import type { SearchResultEntry } from '../../types'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'

const MODES = [
  { id: 'keyword', label: 'Aa', title: 'Exact text match' },
  { id: 'semantic', label: 'AI', title: 'AI meaning-based' },
  { id: 'hybrid', label: 'Mix', title: 'Combined results' },
] as const

const KBD = 'bg-surface-hover border border-border rounded px-1 py-px'

/** Titles and snippets come straight from the stored body (first line / raw
 *  slice) and can carry the literal two-character `\n` sequence — pasted
 *  JSON, AI output, imports. Render it as a space; a raw backslash-n in the
 *  result rows is never meaningful. */
function stripEscapedNewlines(text: string | null | undefined): string {
  return (text ?? '').replace(/\\n/g, ' ')
}

function formatDateTime(d: string) {
  return new Date(d).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function wordCount(snippet: string): number {
  return snippet.trim().split(/\s+/).length
}

/** The matched excerpt; only the backend's `<mark>` highlights survive. */
function Snippet({ text }: { text: string }) {
  const html = useMemo(
    () => ({
      __html: DOMPurify.sanitize(stripEscapedNewlines(text), {
        ALLOWED_TAGS: ['mark'],
        ALLOWED_ATTR: [],
      }),
    }),
    [text],
  )
  return (
    <p
      className="text-[11px] text-text-muted leading-relaxed mt-0.5 line-clamp-2"
      dangerouslySetInnerHTML={html}
    />
  )
}

async function openNote(item: SearchResultEntry) {
  const ui = useUiStore.getState()
  // Notes autosave is OFF, so switching notes with unsaved edits drops them.
  // When we're elsewhere, the router's dirty-editor guard prompts on the
  // push; when already on /notes the push is a duplicate (guards skipped),
  // so confirm directly — same contract as NotesView's guarded selectNote.
  if (currentView() === 'notes') {
    if (ui.notesEditorIsDirty) {
      const discard = await confirm({
        title: 'Unsaved changes',
        message: 'You have unsaved changes in this note. Discard them and switch?',
        confirmLabel: 'Discard',
      })
      if (!discard) return
      ui.clearDirtyEditors()
    }
  } else if (!(await navigateTo('/notes'))) {
    return // the guard's confirm was declined — stay put.
  }
  await useNotesStore.getState().selectNote(item.id)
  ui.closeSearchPalette()
}

function openEntry(item: SearchResultEntry) {
  const ui = useUiStore.getState()
  // The editor only renders on the Journal view, so jump there to edit.
  // requestEdit (not startEditing): an unsaved entry in the editor must raise
  // the AppShell save prompt instead of being silently discarded — the same
  // guard CalendarGrid and Timeline already route through.
  ui.requestEdit(item.id)
  void ui.setView('calendar')
  ui.closeSearchPalette()
}

export default function SearchPalette() {
  const { results, total, loading, error, searchMode, searchHistory, queryDuration } =
    useSearchStore()
  const close = useUiStore((s) => s.closeSearchPalette)

  const [query, setQuery, queryRef] = useStateRef('')
  const [selectedIndex, setSelectedIndex, selectedIndexRef] = useStateRef(0)

  // Modal a11y: role="dialog", focus trap, Esc + focus restore. It also puts
  // the caret in the input, the dialog's first focusable element.
  const modal = useModalFocus(true, close)

  useWatch(query, (q) => {
    const store = useSearchStore.getState()
    if (!q.trim()) {
      store.clear()
      return
    }
    setSelectedIndex(0)
    const timer = setTimeout(() => void store.search(q), 200)
    return () => clearTimeout(timer)
  })

  function openResult(item: SearchResultEntry) {
    // History records explicit intent only — opening a result (or pressing Enter
    // on one), never the intermediate keystrokes that ran the search.
    useSearchStore.getState().addToHistory(queryRef.current)
    if (item.type === 'note') void openNote(item)
    else openEntry(item)
  }

  function onKeydown(e: KeyboardEvent) {
    // Esc is handled by the dialog's own keydown.
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((i) => Math.min(i + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      const item = results[selectedIndexRef.current]
      if (item) openResult(item)
    }
  }

  const showHistory = !query.trim() && searchHistory.length > 0

  return (
    <div
      className="fixed inset-0 z-[300] flex items-start justify-center pt-[15vh] bg-black/40"
      onClick={onSelf(close)}
    >
      <div
        ref={modal.container}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        className="bg-surface border border-border rounded-xl w-[560px] max-h-[60vh] flex flex-col shadow-2xl overflow-hidden"
        onKeyDown={modal.onKeydown}
      >
        {/* Input */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <SearchIcon size={18} className="text-text-muted shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
            placeholder="Search journals & notes… (Ctrl+K)"
            onKeyDown={onKeydown}
          />
          {/* Search mode toggle */}
          <div className="flex bg-surface-hover rounded-md overflow-hidden border border-border text-[10px]">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  useSearchStore.setState({ searchMode: m.id })
                  if (query) void useSearchStore.getState().search(query)
                }}
                className={cx(
                  'px-1.5 py-0.5 transition-colors',
                  searchMode === m.id
                    ? 'bg-accent text-white'
                    : 'text-text-muted hover:text-text-primary',
                )}
                title={m.title}
              >
                {m.label}
              </button>
            ))}
          </div>
          <kbd className="hidden sm:inline text-[10px] text-text-muted bg-surface-hover border border-border rounded px-1.5 py-0.5">
            Esc
          </kbd>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="px-4 py-8 text-center text-text-muted text-xs flex items-center justify-center gap-2">
              <SearchIcon size={12} className="animate-pulse" /> Searching...
            </div>
          ) : error ? (
            <div className="px-4 py-8 text-center text-xs text-danger" role="alert">
              Search failed: {error}
            </div>
          ) : query && !results.length ? (
            <div className="px-4 py-8 text-center text-text-muted text-xs">
              No results for "{query}"
            </div>
          ) : showHistory ? (
            /* Search history (when no query) */
            <div className="px-4 py-3">
              <div className="text-[9px] font-bold text-text-muted uppercase tracking-wider mb-2">
                Recent Searches
              </div>
              <div className="space-y-0.5">
                {searchHistory.map((h) => (
                  <button
                    key={h}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-xs text-text-secondary hover:bg-surface-hover cursor-pointer transition-colors"
                    onClick={() => setQuery(h)}
                  >
                    <Clock size={11} className="text-text-muted shrink-0" />
                    <span className="truncate">{h}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            !query && (
              <div className="px-4 py-6 text-center text-text-muted text-xs">
                Type to search across journals & notes
              </div>
            )
          )}

          {results.map((item, i) => {
            const Icon = item.type === 'note' ? NotebookPen : Calendar
            return (
              <div
                key={`${item.type}-${item.id}`}
                className={cx(
                  'flex items-start gap-3 px-4 py-2.5 cursor-pointer transition-colors',
                  i === selectedIndex ? 'bg-accent/10' : 'hover:bg-surface-hover',
                )}
                onClick={() => openResult(item)}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                <Icon size={13} className="text-text-muted mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-text-primary">
                      {item.type === 'note'
                        ? stripEscapedNewlines(item.title) || 'Untitled note'
                        : item.entry_date
                          ? formatDDMMYYYY(item.entry_date)
                          : ''}
                    </span>
                    {item.type === 'note' && item.updated_at ? (
                      <span className="text-[10px] text-text-muted truncate">
                        {formatDateTime(item.updated_at)}
                      </span>
                    ) : (
                      item.type === 'entry' &&
                      item.title && (
                        <span className="text-xs text-text-secondary truncate">
                          {stripEscapedNewlines(item.title)}
                        </span>
                      )
                    )}
                  </div>
                  <Snippet text={item.snippet} />
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-[9px] text-text-muted">
                      {wordCount(item.snippet)} words
                    </span>
                  </div>
                </div>
                {i === selectedIndex && (
                  <ArrowRight size={12} className="text-accent mt-1 shrink-0" />
                )}
              </div>
            )
          })}
        </div>

        {/* Footer */}
        {(results.length > 0 || queryDuration > 0) && (
          <div className="flex items-center justify-between px-4 py-2 border-t border-border text-[10px] text-text-muted">
            {results.length > 0 && (
              <span>
                {total} result{total === 1 ? '' : 's'}
              </span>
            )}
            {queryDuration > 0 && (
              <span className="text-text-muted/60">{queryDuration}ms</span>
            )}
            {results.length > 0 && (
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <kbd className={KBD}>&uarr;&darr;</kbd> navigate
                </span>
                <span className="flex items-center gap-1">
                  <kbd className={KBD}>Enter</kbd> open
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
