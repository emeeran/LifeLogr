/**
 * MediaTimelineView — browse all media grouped by entry/date.
 *
 *  • Video tiles show a poster thumbnail (VideoThumb); only a tile with no
 *    poster falls back to a muted <video> frame decode, and only while the
 *    tile is near the viewport.
 *  • Audio tiles get a waveform glyph and a play affordance.
 *  • Filter chips show live counts.
 *  • Rich empty state; lazy-loaded images; hover overlay with size + type.
 *  • Click opens the MediaViewer lightbox.
 */
import { useMemo, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  FileText,
  Film,
  FolderOpen,
  ImageIcon,
  Music,
  Play,
  Trash2,
} from 'lucide-react'
import { mediaApi } from '../../api/media'
import { confirm } from '../../composables/useConfirm'
import { formatDDMMYYYY, formatFileSize, isImageType } from '../../composables/useFormat'
import { useMounted } from '../../composables/useMounted'
import { usePagination } from '../../composables/usePagination'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type { MediaResponse, MediaTimelineItem } from '../../types'
import { cx } from '../../utils/cx'
import { errorMessage } from '../../utils/errorMessage'
import StateBanner from '../common/StateBanner'
import MediaViewer from './MediaViewer'
import { isAudio, isVideo } from './mediaTypes'
import VideoThumb from './VideoThumb'

interface DateGroup {
  key: string
  entryId: number
  date: string
  title: string | null
  items: MediaTimelineItem[]
}

function groupByEntry(items: MediaTimelineItem[]): DateGroup[] {
  const groups = new Map<string, DateGroup>()
  for (const item of items) {
    const key = `${item.entry_date}-${item.entry_id}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        entryId: item.entry_id,
        date: item.entry_date,
        title: item.entry_title,
        items: [],
      }
      groups.set(key, group)
    }
    group.items.push(item)
  }
  return [...groups.values()]
}

const TYPE_BADGE =
  'absolute top-1 left-1 px-1 py-0.5 rounded bg-black/60 text-white text-[8px] font-medium'
const WAVEFORM = [6, 12, 8, 14, 10, 7, 12, 9]

function TileContent({ item }: { item: MediaTimelineItem }) {
  if (isImageType(item.media_type)) {
    // ≤320px variant (a tile is ≤ ~130px square).
    return (
      <img
        src={mediaApi.thumbUrl(item.id, 320)}
        alt={item.filename}
        className="w-full h-full object-cover"
        loading="lazy"
        decoding="async"
      />
    )
  }
  if (isVideo(item.media_type)) {
    return (
      <>
        <VideoThumb src={mediaApi.fileUrl(item.id)} posterSrc={mediaApi.thumbUrl(item.id, 320)} />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25">
          <div className="w-9 h-9 rounded-full bg-black/60 backdrop-blur-sm flex items-center justify-center group-hover:scale-110 group-hover:bg-accent transition-all">
            <Play size={15} className="text-white fill-white ml-0.5" />
          </div>
        </div>
        <span className={cx(TYPE_BADGE, 'flex items-center gap-0.5')}>
          <Film size={8} /> VIDEO
        </span>
      </>
    )
  }
  if (isAudio(item.media_type)) {
    return (
      <>
        <div className="flex flex-col items-center justify-center gap-1.5 w-full h-full p-1">
          <div className="w-10 h-10 rounded-full bg-accent/15 flex items-center justify-center group-hover:bg-accent/25 transition-colors">
            <Music size={16} className="text-accent" />
          </div>
          {/* faux waveform */}
          <div className="flex items-end gap-0.5 h-4">
            {WAVEFORM.map((h, i) => (
              <span key={i} className="w-0.5 bg-accent/50 rounded-full" style={{ height: h }} />
            ))}
          </div>
        </div>
        <span className={cx(TYPE_BADGE, 'flex items-center gap-0.5')}>
          <Music size={8} /> AUDIO
        </span>
      </>
    )
  }
  return (
    <>
      <div className="flex flex-col items-center justify-center gap-1 w-full h-full p-2 text-text-secondary">
        <FileText size={22} className="text-accent/70" />
        <span className="text-[9px] text-center truncate w-full">{item.filename}</span>
      </div>
      <span className={TYPE_BADGE}>DOC</span>
    </>
  )
}

export default function MediaTimelineView() {
  const pagination = usePagination(40)
  const [items, setItems] = useState<MediaTimelineItem[]>([])
  const [filter, setFilter] = useState('all')
  // The first load starts on mount; do not flash the empty state before it.
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerItems, setViewerItems] = useState<MediaResponse[]>([])
  const [viewerIndex, setViewerIndex] = useState(0)

  const filters = [
    { key: 'all', label: 'All', count: pagination.total },
    {
      key: 'image',
      label: 'Images',
      count: items.filter((i) => isImageType(i.media_type)).length,
    },
    { key: 'video', label: 'Videos', count: items.filter((i) => isVideo(i.media_type)).length },
    { key: 'audio', label: 'Audio', count: items.filter((i) => isAudio(i.media_type)).length },
  ]
  const dateGroups = useMemo(() => groupByEntry(items), [items])

  async function load(type: string) {
    setLoading(true)
    try {
      const res = await mediaApi.listAll({
        offset: pagination.offsetRef.current,
        limit: pagination.limitRef.current,
        media_type: type === 'all' ? undefined : type,
      })
      setItems(res.items)
      pagination.setTotal(res.total)
      setLoadError(null)
    } catch (e: unknown) {
      // Say so: an empty grid looks identical to "no media yet".
      setItems([])
      pagination.setTotal(0)
      setLoadError(errorMessage(e) || 'Failed to load media')
    } finally {
      setLoading(false)
    }
  }

  function openViewer(groupItems: MediaTimelineItem[], index: number) {
    setViewerItems(groupItems)
    setViewerIndex(index)
    setViewerOpen(true)
  }

  function pickFilter(key: string) {
    setFilter(key)
    pagination.setOffset(0)
    void load(key)
  }

  async function remove(item: MediaTimelineItem) {
    if (
      !(await confirm({
        title: 'Delete media',
        message: `Delete "${item.filename}"? This cannot be undone.`,
        confirmLabel: 'Delete',
      }))
    )
      return
    try {
      await mediaApi.delete(item.id)
      setItems((list) => list.filter((i) => i.id !== item.id))
      pagination.setTotal((n) => Math.max(0, n - 1))
    } catch (e: unknown) {
      useToastStore
        .getState()
        .error(`Failed to delete media: ${errorMessage(e)}. It may have already been removed.`)
    }
  }

  /** Open the journal entry this media belongs to in the editor. */
  function openEntry(entryId: number, date: string) {
    // The editor only renders on the Journal view, so jump there to edit.
    const ui = useUiStore.getState()
    void ui.setView('calendar')
    ui.requestEdit(entryId, date)
  }

  useMounted(() => {
    void load('all')
  })

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border flex items-center gap-2 flex-wrap">
        <h2 className="text-base font-semibold text-text-primary mr-2 flex items-center gap-1.5">
          <ImageIcon size={15} className="text-accent" /> Media
        </h2>
        <div className="flex gap-1 flex-wrap">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              className={cx(
                'px-2.5 py-1 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 border',
                filter === f.key
                  ? 'bg-accent text-white border-accent'
                  : 'bg-surface-hover text-text-secondary hover:text-text-primary border-border',
              )}
              onClick={() => pickFilter(f.key)}
            >
              {f.label}{' '}
              <span
                className={cx(
                  'px-1 rounded-full text-[9px]',
                  filter === f.key ? 'bg-white/25' : 'bg-border/60',
                )}
              >
                {f.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {loadError ? (
          <StateBanner error={`Couldn't load media: ${loadError}`} />
        ) : loading ? (
          <StateBanner loading="Loading media…" />
        ) : items.length > 0 ? (
          dateGroups.map((group) => (
            <div key={group.key} className="mb-7">
              {/* Date header */}
              <div className="mb-2.5 flex items-baseline gap-2">
                <h3 className="text-[13px] font-semibold text-text-primary">
                  {formatDDMMYYYY(group.date, { weekday: 'long' })}
                </h3>
                <span className="text-[10px] text-text-muted">
                  {group.items.length} item{group.items.length === 1 ? '' : 's'}
                </span>
              </div>
              {group.title && (
                <p className="text-[11px] text-text-secondary -mt-2 mb-2.5 italic">
                  {group.title}
                </p>
              )}

              {/* Thumbnail grid */}
              <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2">
                {group.items.map((item, idx) => (
                  <div
                    key={item.id}
                    className="media-tile group relative rounded-lg overflow-hidden border border-border/60 bg-surface-hover cursor-pointer aspect-square flex items-center justify-center transition-all hover:border-accent/50 hover:shadow-md"
                    onClick={() => openViewer(group.items, idx)}
                  >
                    {/* Quick actions: View + Delete */}
                    <div className="absolute top-1 right-1 z-10 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        title="View"
                        aria-label="View media"
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-black/60 text-white hover:bg-accent transition-colors cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          openViewer(group.items, idx)
                        }}
                      >
                        <Eye size={12} />
                      </button>
                      <button
                        type="button"
                        title="Delete"
                        aria-label="Delete media"
                        className="flex items-center justify-center w-6 h-6 rounded-full bg-black/60 text-white hover:bg-danger transition-colors cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation()
                          void remove(item)
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    <TileContent item={item} />

                    {/* Hover overlay */}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pt-3 pb-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <p className="text-white text-[9px] truncate">{item.filename}</p>
                      <p className="text-white/70 text-[8.5px]">
                        {formatFileSize(item.file_size)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Jump to the journal entry this group belongs to */}
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] text-text-secondary hover:text-accent hover:bg-accent/10 border border-border/60 transition-colors cursor-pointer"
                  onClick={() => openEntry(group.entryId, group.date)}
                >
                  <ExternalLink size={11} /> Open in editor
                </button>
              </div>
            </div>
          ))
        ) : (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-14 h-14 rounded-2xl bg-accent/10 flex items-center justify-center mb-3">
              <FolderOpen size={24} className="text-accent/70" />
            </div>
            <h3 className="text-[14px] font-medium text-text-primary">No media yet</h3>
            <p className="text-[12px] text-text-secondary mt-1 max-w-xs leading-relaxed">
              Attach photos, recordings, or documents to your journal entries and they'll appear
              here in a browsable timeline.
            </p>
          </div>
        )}
      </div>

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-between px-4 py-2 border-t border-border">
          <span className="text-[11px] text-text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex gap-1">
            <button
              disabled={!pagination.hasPrev}
              className="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
              onClick={() => {
                pagination.prevPage()
                void load(filter)
              }}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              disabled={!pagination.hasNext}
              className="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
              onClick={() => {
                pagination.nextPage()
                void load(filter)
              }}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {viewerOpen && (
        <MediaViewer
          items={viewerItems}
          index={viewerIndex}
          onUpdateIndex={setViewerIndex}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </div>
  )
}
