import { useState } from 'react'
import { FileText, ImageIcon, Lock, Mic, RotateCcw, Trash, Trash2 } from 'lucide-react'
import { entriesApi } from '../../api/entries'
import { useMounted } from '../../composables/useMounted'
import { useStateRef } from '../../composables/useStateRef'
import { useToastStore } from '../../stores/toast'
import type { TrashItem } from '../../types'
import { errorMessage } from '../../utils/errorMessage'
import ConfirmDialog from '../common/ConfirmDialog'

const PAGE_SIZE = 50

const ROW_BUTTON =
  'inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-border text-text-secondary transition-colors cursor-pointer'

function relDeleted(iso: string): string {
  const days = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000))
  if (days < 1) return 'today'
  if (days === 1) return 'yesterday'
  return `${days} days ago`
}

function titleFor(item: TrashItem): string {
  if (item.title) return item.title
  if (item.is_encrypted) return 'Encrypted entry'
  return item.body_snippet.split('\n')[0].slice(0, 80) || 'Untitled entry'
}

/**
 * TrashView — soft-deleted entries awaiting the retention sweep.
 *
 * Delete is restorable: entries here keep their media until the backend's
 * daily purge (TRASH_RETENTION_DAYS, default 30). Restore puts an entry back
 * losslessly; "Delete forever" purges it immediately (confirmed — there is no
 * undo for that one).
 */
export default function TrashView() {
  const toast = useToastStore.getState()

  const [items, setItems, itemsRef] = useStateRef<TrashItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)

  const canLoadMore = items.length < total

  async function load() {
    setLoading(true)
    try {
      const res = await entriesApi.trash(0, PAGE_SIZE)
      setItems(res.items)
      setTotal(res.total)
    } catch (e) {
      toast.error('Could not load trash: ' + errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function loadMore() {
    try {
      const res = await entriesApi.trash(itemsRef.current.length, PAGE_SIZE)
      setItems((prev) => [...prev, ...res.items])
      setTotal(res.total)
    } catch (e) {
      toast.error('Could not load more: ' + errorMessage(e))
    }
  }

  function removeLocal(id: number) {
    setItems((prev) => prev.filter((i) => i.id !== id))
    setTotal((prev) => Math.max(0, prev - 1))
  }

  async function restore(item: TrashItem) {
    try {
      await entriesApi.restore(item.id)
      removeLocal(item.id)
      toast.success('Entry restored')
    } catch (e) {
      toast.error('Could not restore entry: ' + errorMessage(e))
    }
  }

  // "Delete forever" is irreversible — confirm before purging.
  const [purgeItem, setPurgeItem] = useState<TrashItem | null>(null)
  async function purge(item: TrashItem) {
    setPurgeItem(null)
    try {
      await entriesApi.purge(item.id)
      removeLocal(item.id)
      toast.success('Entry permanently deleted')
    } catch (e) {
      toast.error('Could not delete entry: ' + errorMessage(e))
    }
  }

  // "Empty trash" destroys everything here at once — confirm, obviously.
  const [emptyConfirm, setEmptyConfirm] = useState(false)
  async function emptyTrash() {
    setEmptyConfirm(false)
    try {
      const { purged } = await entriesApi.emptyTrash()
      setItems([])
      setTotal(0)
      toast.success(
        `Trash emptied — ${purged} ${purged === 1 ? 'entry' : 'entries'} permanently deleted`,
      )
    } catch (e) {
      toast.error('Could not empty trash: ' + errorMessage(e))
    }
  }

  useMounted(load)

  return (
    <div className="relative h-full overflow-y-auto px-6 py-5 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-accent/10 flex items-center justify-center">
            <Trash2 size={20} className="text-accent" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-text-primary leading-tight">Trash</h1>
            <p className="text-[11px] text-text-muted mt-0.5">
              <span className="font-medium text-accent">{total}</span>
              <span className="text-text-secondary">
                {' deleted · restorable until the daily sweep purges them'}
              </span>
            </p>
          </div>
          {total > 0 && (
            <button
              className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-border text-text-secondary hover:text-danger hover:border-danger/50 transition-colors cursor-pointer shrink-0"
              onClick={() => setEmptyConfirm(true)}
            >
              <Trash size={12} /> Empty trash
            </button>
          )}
        </div>
      </div>

      {!loading && items.length === 0 ? (
        /* Empty state */
        <div className="text-center py-16 space-y-3">
          <Trash2 size={40} className="mx-auto text-text-muted opacity-40" />
          <p className="text-text-secondary text-sm">Trash is empty</p>
          <p className="text-text-muted text-xs">
            Deleted entries rest here with their attachments until the daily sweep removes them.
          </p>
        </div>
      ) : (
        /* List */
        <div className="space-y-2">
          {items.map((item) => (
            <div
              key={item.id}
              className="rounded-lg border border-border bg-surface px-4 py-3 flex items-start gap-3"
            >
              <FileText size={16} className="mt-0.5 text-text-muted shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13px] font-medium text-text-primary truncate">
                    {titleFor(item)}
                  </span>
                  {item.is_encrypted && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-text-muted">
                      <Lock size={10} /> Encrypted
                    </span>
                  )}
                </div>
                {!item.is_encrypted && item.body_snippet && (
                  <p className="text-[11px] text-text-secondary line-clamp-2 mt-0.5">
                    {item.body_snippet}
                  </p>
                )}
                <div className="flex items-center gap-3 mt-1 text-[10px] text-text-muted flex-wrap">
                  <span>{item.entry_date}</span>
                  <span>{`deleted ${relDeleted(item.deleted_at)}`}</span>
                  {item.media_count > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <ImageIcon size={10} /> {item.media_count}
                    </span>
                  )}
                  {item.has_recording && (
                    <span className="inline-flex items-center gap-1">
                      <Mic size={10} /> recording
                    </span>
                  )}
                  {item.tags.map((tag) => (
                    <span key={tag.id} className="text-accent">
                      #{tag.name}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  title="Restore entry"
                  className={`${ROW_BUTTON} hover:text-accent hover:border-accent/50`}
                  onClick={() => void restore(item)}
                >
                  <RotateCcw size={12} /> Restore
                </button>
                <button
                  title="Delete forever"
                  className={`${ROW_BUTTON} hover:text-danger hover:border-danger/50`}
                  onClick={() => setPurgeItem(item)}
                >
                  <Trash size={12} /> Delete forever
                </button>
              </div>
            </div>
          ))}

          {canLoadMore && (
            <button
              className="w-full py-2 text-[12px] text-text-secondary hover:text-accent transition-colors cursor-pointer"
              onClick={() => void loadMore()}
            >
              Load more ({total - items.length} remaining)
            </button>
          )}
        </div>
      )}

      {emptyConfirm && (
        <ConfirmDialog
          title="Empty trash?"
          message={`This permanently destroys all ${total} deleted entries and their attachments. There is no undo.`}
          onConfirm={() => void emptyTrash()}
          onCancel={() => setEmptyConfirm(false)}
        />
      )}

      {purgeItem && (
        <ConfirmDialog
          title="Delete forever?"
          message={`This permanently destroys “${titleFor(purgeItem)}” and its attachments. There is no undo.`}
          onConfirm={() => void purge(purgeItem)}
          onCancel={() => setPurgeItem(null)}
        />
      )}
    </div>
  )
}
