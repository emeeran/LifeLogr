/**
 * MediaGrid — inline attachment grid shown inside an entry editor.
 *
 *  • Video tiles show a poster thumbnail (VideoThumb) + a play badge.
 *  • Audio tiles get a waveform glyph.
 *  • Hover overlay reveals filename + size + type.
 */
import { lazy, Suspense, useState } from 'react'
import { FileText, Music, Play, Trash2 } from 'lucide-react'
import { mediaApi } from '../../api/media'
import { confirm } from '../../composables/useConfirm'
import { formatFileSize, isImageType } from '../../composables/useFormat'
import { useWatch } from '../../composables/useWatch'
import { useToastStore } from '../../stores/toast'
import type { MediaResponse } from '../../types'
import { errorMessage } from '../../utils/errorMessage'
import { isAudio, isVideo } from './mediaTypes'
import VideoThumb from './VideoThumb'

const MediaViewer = lazy(() => import('./MediaViewer'))

export interface MediaGridProps {
  entryId: number
  mediaCount: number
  onDeleted?: () => void
}

export default function MediaGrid({ entryId, mediaCount, onDeleted }: MediaGridProps) {
  const [items, setItems] = useState<MediaResponse[]>([])
  const [loading, setLoading] = useState(entryId > 0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerIndex, setViewerIndex] = useState(0)

  // Docs render as small icon chips (filename on hover); audio/video keep the
  // thumbnail grid. Both feed the same viewer over `items`.
  const mediaItems = items.filter((m) => isVideo(m.media_type) || isAudio(m.media_type))
  const docItems = items.filter((m) => !mediaItems.includes(m))

  async function load() {
    if (!entryId || entryId < 0) return
    setLoading(true)
    try {
      // Images are embedded inline in the entry body; the grid shows only
      // non-image attachments (audio/video/docs).
      const all = await mediaApi.listByEntry(entryId)
      setItems(all.filter((m) => !isImageType(m.media_type)))
      setLoadError(null)
    } catch (e: unknown) {
      // An empty grid would be indistinguishable from "no attachments".
      console.warn('[MediaGrid] failed to load attachments:', e)
      setItems([])
      setLoadError(errorMessage(e) || 'Failed to load attachments')
    } finally {
      setLoading(false)
    }
  }

  useWatch(`${entryId}:${mediaCount}`, () => void load(), { immediate: true })

  async function remove(id: number) {
    if (
      !(await confirm({
        title: 'Remove attachment',
        message: 'Remove this attachment? Its file is deleted.',
        confirmLabel: 'Remove',
      }))
    )
      return
    try {
      await mediaApi.delete(id)
      setItems((list) => list.filter((m) => m.id !== id))
      onDeleted?.()
    } catch (e: unknown) {
      useToastStore
        .getState()
        .error(`Failed to delete media: ${errorMessage(e)}. It may have already been removed.`)
    }
  }

  function openViewer(item: MediaResponse) {
    setViewerIndex(items.indexOf(item))
    setViewerOpen(true)
  }

  return (
    <div>
      {loadError ? (
        <div className="py-2 text-center text-[11px] text-danger" role="alert">
          Couldn't load attachments: {loadError}
        </div>
      ) : loading ? (
        <div className="py-2 text-center text-[11px] text-text-muted">Loading attachments…</div>
      ) : items.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {/* Documents: small icon chips, filename revealed on hover */}
          {docItems.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {docItems.map((m) => (
                <button
                  key={m.id}
                  className="w-9 h-9 flex items-center justify-center rounded-lg border border-border/60 bg-surface-hover text-accent/70 hover:text-accent hover:border-accent/40 transition-colors cursor-pointer"
                  title={`${m.filename} · ${formatFileSize(m.file_size)}`}
                  aria-label={m.filename}
                  onClick={() => openViewer(m)}
                >
                  <FileText size={18} />
                </button>
              ))}
            </div>
          )}

          {/* Audio/video: thumbnail grid */}
          {mediaItems.length > 0 && (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
              {mediaItems.map((m) => (
                <div
                  key={m.id}
                  className="group relative rounded-lg border border-border/60 overflow-hidden cursor-pointer bg-surface-hover aspect-square"
                  onClick={() => openViewer(m)}
                >
                  {isVideo(m.media_type) ? (
                    <>
                      {/* Poster thumbnail; a <video> only when there is no poster */}
                      <VideoThumb
                        src={mediaApi.fileUrl(m.id)}
                        posterSrc={mediaApi.thumbUrl(m.id, 320)}
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                        <div className="w-8 h-8 rounded-full bg-black/60 flex items-center justify-center group-hover:bg-accent transition-colors">
                          <Play size={13} className="text-white fill-white ml-0.5" />
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 p-2">
                      <div className="w-9 h-9 rounded-full bg-accent/15 flex items-center justify-center">
                        <Music size={15} className="text-accent" />
                      </div>
                      <div className="flex items-end gap-0.5 h-3">
                        {[5, 9, 6, 11, 7].map((h) => (
                          <span
                            key={h}
                            className="w-0.5 bg-accent/50 rounded-full"
                            style={{ height: h }}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Hover overlay: name + size */}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pt-3 pb-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <p className="text-white text-[9px] truncate">{m.filename}</p>
                    <p className="text-white/70 text-[8.5px]">{formatFileSize(m.file_size)}</p>
                  </div>

                  {/* Delete (visible on hover, larger hit area) */}
                  <button
                    className="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 hover:bg-danger transition-all cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation()
                      void remove(m.id)
                    }}
                    title="Remove attachment"
                    aria-label="Remove attachment"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {viewerOpen && (
        <Suspense fallback={null}>
          <MediaViewer
            items={items}
            index={viewerIndex}
            onUpdateIndex={setViewerIndex}
            onClose={() => setViewerOpen(false)}
          />
        </Suspense>
      )}
    </div>
  )
}
