import { useState, type MouseEvent } from 'react'
import { Merge, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCalendar } from '../../composables/useCalendar'
import { confirm } from '../../composables/useConfirm'
import { formatDDMMYYYY } from '../../composables/useFormat'
import { useStateRef } from '../../composables/useStateRef'
import { useWatch } from '../../composables/useWatch'
import { useEntriesStore } from '../../stores/entries'
import { useUiStore } from '../../stores/ui'
import type { CalendarEntryResponse } from '../../types'
import { cx } from '../../utils/cx'

export interface EntryPickerProps {
  entries: CalendarEntryResponse[]
  dateStr: string
  onOpenEntry?: (entryId: number) => void
  onNewEntry?: (dateStr: string) => void
  onClose?: () => void
}

export default function EntryPicker({
  entries,
  dateStr,
  onOpenEntry,
  onNewEntry,
  onClose,
}: EntryPickerProps) {
  const cal = useCalendar()
  const [deletingId, setDeletingId, deletingIdRef] = useStateRef<number | null>(null)
  const [merging, setMerging, mergingRef] = useStateRef(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set())

  // Prune selections that no longer exist (e.g. an entry deleted from the
  // picker mid-selection) so the merge button never references stale ids.
  useWatch(entries, (list) => {
    const ids = new Set(list.map((e) => e.id))
    if ([...selectedIds].some((id) => !ids.has(id))) {
      setSelectedIds(new Set([...selectedIds].filter((id) => ids.has(id))))
    }
  })

  // Encrypted entries hold ciphertext server-side, so the backend refuses to
  // merge them — hide the checkbox rather than let the request fail later.
  const mergeableCount = entries.filter((e) => !e.is_encrypted).length
  const canMerge = selectedIds.size >= 2

  function toggleSelect(id: number) {
    const next = new Set(selectedIds)
    if (!next.delete(id)) next.add(id)
    setSelectedIds(next)
  }

  function refreshMonth() {
    return useEntriesStore.getState().fetchCalendarMonth(cal.yearRef.current, cal.monthRef.current)
  }

  async function handleDelete(e: MouseEvent, entry: CalendarEntryResponse) {
    e.stopPropagation()
    if (deletingIdRef.current !== null) return
    if (
      !(await confirm({
        title: 'Delete entry',
        message: `Delete "${entry.title || 'Untitled'}"? It moves to trash and can be restored later.`,
        confirmLabel: 'Delete',
      }))
    )
      return
    setDeletingId(entry.id)
    try {
      await useEntriesStore.getState().deleteEntry(entry.id)
      // If the deleted entry is open in the editor, close it so the editor
      // doesn't keep showing a now-deleted entry. The calendar refresh below
      // already drops it from the grid — this keeps the two in sync.
      const ui = useUiStore.getState()
      if (ui.editingEntryId === entry.id) {
        useUiStore.setState({ editorIsDirty: false })
        ui.startEditing(null)
      }
      await refreshMonth()
      // If no entries left on this date, close the picker
      if (entries.every((en) => en.id === entry.id)) onClose?.()
    } finally {
      setDeletingId(null)
    }
  }

  async function handleMerge(e: MouseEvent) {
    e.stopPropagation()
    if (!canMerge || mergingRef.current) return
    const ids = [...selectedIds]
    if (
      !(await confirm({
        title: 'Merge entries',
        message: `Combine ${ids.length} entries into one? Their texts are joined in order and media stays attached; the originals move to trash.`,
        confirmLabel: 'Merge',
      }))
    )
      return
    setMerging(true)
    try {
      const merged = await useEntriesStore.getState().mergeEntries(ids)
      // If a merged source was open in the editor, show the survivor instead.
      const ui = useUiStore.getState()
      if (ids.includes(ui.editingEntryId ?? -1)) {
        useUiStore.setState({ editorIsDirty: false })
        ui.startEditing(merged.id)
      }
      await refreshMonth()
      setSelectedIds(new Set())
      onClose?.()
    } finally {
      setMerging(false)
    }
  }

  return (
    <div
      className="absolute z-50 bg-surface border border-border rounded-lg shadow-xl p-2 min-w-[200px] max-w-[260px]"
      style={{ top: '100%', right: 0 }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="text-[10px] font-semibold text-text-muted mb-1 px-1">
        {formatDDMMYYYY(dateStr)}
      </div>

      {entries.map((entry) => (
        <div
          key={entry.id}
          className="flex items-start gap-2 w-full text-left px-2 py-1.5 rounded hover:bg-surface-hover cursor-pointer transition-colors group"
          onClick={() => onOpenEntry?.(entry.id)}
        >
          {!entry.is_encrypted && mergeableCount > 1 && (
            <input
              type="checkbox"
              className="mt-0.5 accent-[var(--color-accent)] cursor-pointer shrink-0"
              checked={selectedIds.has(entry.id)}
              title="Select for merge"
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleSelect(entry.id)}
            />
          )}
          <Pencil size={11} className="text-accent mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-text-primary truncate">
              {entry.title || 'Untitled'}
            </div>
            {entry.is_encrypted ? (
              <div className="text-[10px] text-text-muted">Encrypted</div>
            ) : (
              <div className="text-[10px] text-text-secondary truncate">
                {entry.title ? '' : 'Journal entry'}
              </div>
            )}
          </div>
          <button
            className={cx(
              'p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-danger/15 text-text-muted hover:text-danger shrink-0 transition-all cursor-pointer',
              deletingId === entry.id && 'opacity-100',
            )}
            title="Delete entry"
            disabled={deletingId !== null}
            onClick={(e) => void handleDelete(e, entry)}
          >
            <Trash2 size={11} />
          </button>
        </div>
      ))}

      {canMerge && (
        <>
          <div className="border-t border-border my-1" />
          <button
            className="flex items-center gap-2 w-full px-2 py-1.5 rounded hover:bg-accent/10 text-accent cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={merging || deletingId !== null}
            title="Merge selected entries into one"
            onClick={(e) => void handleMerge(e)}
          >
            <Merge size={11} />
            <span className="text-xs">Merge selected ({selectedIds.size})</span>
          </button>
        </>
      )}

      <div className="border-t border-border my-1" />

      <button
        className="flex items-center gap-2 w-full px-2 py-1.5 rounded hover:bg-accent/10 text-accent cursor-pointer transition-colors"
        onClick={() => onNewEntry?.(dateStr)}
      >
        <Plus size={11} />
        <span className="text-xs">New entry</span>
      </button>
    </div>
  )
}
