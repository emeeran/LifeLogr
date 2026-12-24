import { useCallback, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  LayoutTemplate,
  Tag,
  X,
  type LucideIcon,
} from 'lucide-react'
import { entriesApi } from '../../api/entries'
import { mediaApi } from '../../api/media'
import { formatDDMMYYYY } from '../../composables/useFormat'
import { useMounted } from '../../composables/useMounted'
import { usePagination } from '../../composables/usePagination'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { useUiStore } from '../../stores/ui'
import type { EntryListItem } from '../../types'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import GoToDateModal from '../common/GoToDateModal'
import StateBanner from '../common/StateBanner'

// ≤320px cached thumbnail — not the original (full files here decoded
// gigabytes in WebKit and OOM-killed the machine, 2026-10-27) and not the
// 640px variant (a 56px row image has no use for a 640px bitmap).
const thumbUrl = (mediaId: number) => mediaApi.thumbUrl(mediaId, 320)

function bodyPreview(body: string): string {
  const lines = body.split('\n').filter((l) => l.trim())
  const first2 = lines.slice(0, 2).join(' / ')
  return first2.length > 140 ? first2.slice(0, 140) + '...' : first2
}

interface FilterMenuProps {
  icon: LucideIcon
  /** Button text while no filter is set. */
  placeholder: string
  clearTitle: string
  /** Prepended to every item name (`#` for tags). */
  prefix?: string
  items: { id: number; name: string }[]
  selectedId: number | null
  onSelect: (id: number | null) => void
}

/** One header filter: toggle button, clear button and dropdown. */
function FilterMenu({
  icon: Icon,
  placeholder,
  clearTitle,
  prefix = '',
  items,
  selectedId,
  onSelect,
}: FilterMenuProps) {
  const [open, setOpen] = useState(false)
  const activeName = items.find((i) => i.id === selectedId)?.name

  function pick(id: number | null) {
    onSelect(id)
    setOpen(false)
  }

  return (
    <div className="relative flex items-center gap-1.5">
      <button
        className={cx(
          'flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors',
          selectedId !== null
            ? 'bg-accent text-white'
            : 'bg-surface-hover text-text-secondary hover:text-text-primary',
        )}
        onClick={() => setOpen(!open)}
      >
        <Icon size={11} />
        <span>{activeName ? prefix + activeName : placeholder}</span>
      </button>
      {selectedId !== null && (
        <button
          className="text-text-muted hover:text-text-primary cursor-pointer"
          onClick={() => onSelect(null)}
          title={clearTitle}
        >
          <X size={12} />
        </button>
      )}
      {open && (
        <div className="absolute top-full right-0 mt-1 bg-surface border border-border rounded-lg shadow-xl py-1 min-w-[140px] max-h-[200px] overflow-y-auto z-50">
          {items.map((item) => (
            <button
              key={item.id}
              className={cx(
                'w-full text-left px-3 py-1 text-[11px] cursor-pointer transition-colors',
                selectedId === item.id
                  ? 'bg-accent/15 text-accent'
                  : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
              )}
              onClick={() => pick(item.id)}
            >
              {prefix + item.name}
            </button>
          ))}
          <div className="border-t border-border my-0.5" />
          <button
            className="w-full text-left px-3 py-1 text-[11px] text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
            onClick={() => pick(null)}
          >
            Show all
          </button>
        </div>
      )}
    </div>
  )
}

export default function TimelineView() {
  const lastUpdated = useEntriesStore((s) => s.lastUpdated)
  const tags = useTagsStore((s) => s.tags)
  const templates = useTemplatesStore((s) => s.templates)
  const pagination = usePagination(20)
  const [entries, setEntries] = useState<EntryListItem[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [filterTagId, setFilterTagId] = useState<number | null>(null)
  const [filterTemplateId, setFilterTemplateId, filterTemplateIdRef] = useStateRef<number | null>(
    null,
  )
  const [showGoToDate, setShowGoToDate] = useState(false)
  // Lazy media thumbnail cache: entryId → first media URL
  const [thumbnailMap, setThumbnailMap, thumbnailMapRef] = useStateRef<Record<number, string>>({})

  const filteredEntries = useMemo(
    () =>
      filterTagId === null
        ? entries
        : entries.filter((e) => e.tags.some((t) => t.id === filterTagId)),
    [entries, filterTagId],
  )

  // Virtual scrolling
  const scrollEl = useRef<HTMLDivElement>(null)
  // Stable per list: a new function makes the virtualizer re-measure every row.
  const getItemKey = useCallback(
    (index: number) => filteredEntries[index]?.id ?? index,
    [filteredEntries],
  )
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: filteredEntries.length,
    getScrollElement: () => scrollEl.current,
    estimateSize: () => 100,
    overscan: 5,
    // The viewport before the scroll element measures (first paint and the
    // happy-dom test renderer): without it the initial range is empty.
    initialRect: { width: 390, height: 844 },
    // Dynamic row heights: journal bodies vary 1-6 preview lines (and
    // thumbnails arrive async). The measureElement ref tracks each row's
    // real height; the fixed estimate alone made taller rows overlap
    // their neighbours.
    getItemKey,
  })

  /** Fetch one page; resolves its items, or null after a failure (shown). */
  async function fetchPage(params: { offset: number; year?: number; month?: number }) {
    const templateId = filterTemplateIdRef.current
    setLoading(true)
    try {
      const res = await entriesApi.list({
        ...params,
        limit: pagination.limitRef.current,
        ...(templateId != null ? { template_id: templateId } : {}),
      })
      setEntries(res.items)
      pagination.setTotal(res.total)
      setLoadError(null)
      return res.items
    } catch (e: unknown) {
      // An unhandled rejection used to leave the timeline empty with no signal.
      setEntries([])
      pagination.setTotal(0)
      setLoadError(errorMessage(e) || 'Failed to load entries')
      return null
    } finally {
      setLoading(false)
    }
  }

  async function load() {
    const items = await fetchPage({ offset: pagination.offsetRef.current })
    // Row thumbnails: the list names each entry's first image, so no
    // per-row request. A source without the field still resolves it from the
    // entry's media list.
    const found: Record<number, string> = {}
    for (const e of items ?? []) {
      if (e.media_count <= 0 || thumbnailMapRef.current[e.id]) continue
      if (e.thumb_media_id === undefined) void loadThumbnail(e.id)
      else if (e.thumb_media_id !== null) found[e.id] = thumbUrl(e.thumb_media_id)
    }
    setThumbnailMap((prev) => ({ ...prev, ...found }))
  }

  async function loadThumbnail(entryId: number) {
    try {
      const media = await mediaApi.listByEntry(entryId)
      const img = media.find((m) => m.media_type === 'image' || m.media_type.startsWith('image/'))
      if (img) setThumbnailMap((prev) => ({ ...prev, [entryId]: thumbUrl(img.id) }))
    } catch {
      /* ignore */
    }
  }

  useMounted(() => {
    void load()
    void useTagsStore.getState().fetchTree()
    void useTemplatesStore.getState().fetchAll()
  })
  useWatch(lastUpdated, () => void load())

  function openEntry(entry: EntryListItem) {
    // The editor only renders on the Journal view, so jump there to edit.
    const ui = useUiStore.getState()
    void ui.setView('calendar')
    ui.requestEdit(entry.id)
  }

  // Template filter is server-side: re-query and reset to the first page so the
  // list + page count reflect only entries from that template.
  function applyTemplateFilter(id: number | null) {
    setFilterTemplateId(id)
    pagination.setOffset(0)
    void load()
  }

  function onGoToDate(dateStr: string) {
    const [year, month] = dateStr.split('-').map(Number)
    pagination.setOffset(0)
    void fetchPage({ offset: 0, year, month })
  }

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-border flex items-center gap-2">
        <h2 className="text-lg font-semibold text-text-primary">Timeline</h2>
        <button
          className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
          title="Go to date"
          onClick={() => setShowGoToDate(true)}
        >
          <Calendar size={11} /> Go to
        </button>
        {/* Filters */}
        {(tags.length > 0 || templates.length > 0) && (
          <div className="flex items-center gap-1.5 ml-auto">
            {/* Template filter (server-side) */}
            {templates.length > 0 && (
              <FilterMenu
                icon={LayoutTemplate}
                placeholder="Template"
                clearTitle="Clear template filter"
                items={templates}
                selectedId={filterTemplateId}
                onSelect={applyTemplateFilter}
              />
            )}
            {/* Tag filter (client-side, current page) */}
            {tags.length > 0 && (
              <FilterMenu
                icon={Tag}
                placeholder="Filter"
                clearTitle="Clear filter"
                prefix="#"
                items={tags}
                selectedId={filterTagId}
                onSelect={setFilterTagId}
              />
            )}
          </div>
        )}
      </div>

      <div ref={scrollEl} className="flex-1 overflow-y-auto">
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const entry = filteredEntries[virtualRow.index]
            const thumb = thumbnailMap[entry.id]
            return (
              <div
                key={String(virtualRow.key)}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  // No fixed height: the measured height IS the row's height —
                  // a forced estimate clipped/overlapped taller rows.
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className="px-4 py-3 border-b border-border/50 hover:bg-surface-hover cursor-pointer transition-colors"
                onClick={() => openEntry(entry)}
              >
                <div className="flex gap-3">
                  {/* Entry content (left) */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-sm font-bold text-text-primary">
                        {formatDDMMYYYY(entry.entry_date, { weekday: 'short' })}
                      </span>
                    </div>
                    {entry.title && (
                      <p className="text-xs font-medium text-text-primary mb-0.5">{entry.title}</p>
                    )}
                    <p className="text-xs text-text-secondary leading-relaxed whitespace-pre-line">
                      {entry.is_encrypted ? 'Encrypted' : bodyPreview(entry.body_snippet)}
                    </p>
                    {entry.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {entry.tags.map((tag) => (
                          <span
                            key={tag.id}
                            className="text-[10px] px-1.5 py-0.5 rounded-full bg-accent/15 text-accent"
                          >
                            #{tag.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {/* Media thumbnail (right) */}
                  {thumb && (
                    <div className="shrink-0 self-center">
                      <img
                        src={thumb}
                        className="w-14 h-14 rounded object-cover border border-border/50"
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {loadError ? (
          <StateBanner error={`Couldn't load the timeline: ${loadError}`} />
        ) : loading && entries.length === 0 ? (
          <StateBanner loading="Loading…" />
        ) : (
          entries.length === 0 && (
            <div className="p-8 text-center text-text-muted text-sm">No entries yet.</div>
          )
        )}
      </div>

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-between px-4 py-2 border-t border-border">
          <span className="text-xs text-text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex gap-1">
            <button
              disabled={!pagination.hasPrev}
              className="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
              onClick={() => {
                pagination.prevPage()
                void load()
              }}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              disabled={!pagination.hasNext}
              className="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
              onClick={() => {
                pagination.nextPage()
                void load()
              }}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      <GoToDateModal
        modelValue={showGoToDate}
        onUpdateModelValue={setShowGoToDate}
        onSelect={onGoToDate}
      />
    </div>
  )
}
