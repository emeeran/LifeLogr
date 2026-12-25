/**
 * TagsTab: the tag manager. Search, sort, create, rename, merge and delete
 * tags, and sweep away the unused ones.
 *
 * Journal entries hold explicit tags; notes hold `#hashtags` in their text.
 * The backend keeps note bodies in step on rename, merge and delete
 * (`TagService._rewrite_note_hashtags`), so this tab only has to explain the
 * effect in its confirmations.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  BookOpen,
  Check,
  Eraser,
  Merge,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Tags,
  Trash2,
  X,
} from 'lucide-react'
import { useConfirm } from '../../../composables/useConfirm'
import { useMounted } from '../../../composables/useMounted'
import { useTagsStore } from '../../../stores/tags'
import type { TagResponse } from '../../../types'
import { errorMessage } from '../../../utils/errorMessage'
import SButton from '../shared/SButton'
import SettingsSection from '../shared/SettingsSection'
import type { ToastHandler } from '../shared/toast'

const usage = (t: TagResponse) => t.entry_count + (t.note_count ?? 0)

function usageLabel(t: TagResponse): string {
  const parts: string[] = []
  if (t.entry_count) parts.push(`${t.entry_count} ${t.entry_count === 1 ? 'entry' : 'entries'}`)
  if (t.note_count) parts.push(`${t.note_count} ${t.note_count === 1 ? 'note' : 'notes'}`)
  return parts.join(' and ') || 'nothing'
}

export interface TagsTabProps {
  onToast?: ToastHandler
}

export default function TagsTab({ onToast }: TagsTabProps) {
  const tags = useTagsStore((s) => s.tags)
  const loading = useTagsStore((s) => s.loading)
  const store = useTagsStore.getState() // actions only
  const { confirm } = useConfirm()

  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState('name')
  const [newName, setNewName] = useState('')

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const editInput = useRef<HTMLInputElement>(null)

  const [mergingId, setMergingId] = useState<number | null>(null)
  const [mergeTarget, setMergeTarget] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  const byId = new Map(tags.map((t) => [t.id, t]))

  const q = query.trim().toLowerCase().replace(/^#/, '')
  const rows = tags
    .filter((t) => !q || t.name.toLowerCase().includes(q))
    .sort((a, b) =>
      sortBy === 'usage'
        ? usage(b) - usage(a) || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name),
    )

  const parentIds = new Set(tags.map((t) => t.parent_id))
  const unusedCount = tags.filter((t) => usage(t) === 0 && !parentIds.has(t.id)).length

  function parentName(t: TagResponse): string | null {
    return t.parent_id == null ? null : (byId.get(t.parent_id)?.name ?? null)
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (e: unknown) {
      onToast?.('error', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  function create(e: FormEvent) {
    e.preventDefault()
    const name = newName.trim().replace(/^#/, '')
    if (!name) return
    void run(async () => {
      const created = await store.createTag({ name })
      if (!created) {
        onToast?.('info', `Tag "${name}" already exists`)
        return
      }
      setNewName('')
      onToast?.('success', `Created tag "${name}"`)
    })
  }

  function startRename(t: TagResponse) {
    setMergingId(null)
    setEditingId(t.id)
    setEditName(t.name)
  }
  useEffect(() => {
    if (editingId !== null) editInput.current?.select()
  }, [editingId])

  function cancelRename() {
    setEditingId(null)
  }

  function saveRename(t: TagResponse) {
    const name = editName.trim().replace(/^#/, '')
    if (!name || name === t.name) {
      cancelRename()
      return
    }
    const clash = tags.find((o) => o.id !== t.id && o.name.toLowerCase() === name.toLowerCase())
    if (clash) {
      // Renaming onto an existing tag is really a merge: offer it.
      setEditingId(null)
      void doMerge(t, clash)
      return
    }
    void run(async () => {
      await store.updateTag(t.id, { name })
      setEditingId(null)
      onToast?.('success', `Renamed "${t.name}" to "${name}"`)
    })
  }

  function startMerge(t: TagResponse) {
    setEditingId(null)
    setMergingId(t.id)
    setMergeTarget(null)
  }

  const mergeOptions = tags
    .filter((t) => t.id !== mergingId)
    .sort((a, b) => a.name.localeCompare(b.name))

  async function doMerge(source: TagResponse, target: TagResponse) {
    const notesLine = source.note_count
      ? ` "#${source.name}" becomes "#${target.name}" in note text.`
      : ''
    const ok = await confirm({
      title: `Merge "${source.name}" into "${target.name}"?`,
      message:
        `Everything tagged "${source.name}" (${usageLabel(source)}) is moved to ` +
        `"${target.name}", and "${source.name}" is deleted.${notesLine}`,
      confirmLabel: 'Merge',
    })
    if (!ok) return
    await run(async () => {
      await store.mergeTag(source.id, target.id)
      setMergingId(null)
      onToast?.('success', `Merged "${source.name}" into "${target.name}"`)
    })
  }

  function confirmMerge(t: TagResponse) {
    const target = mergeTarget == null ? undefined : byId.get(mergeTarget)
    if (target) void doMerge(t, target)
  }

  async function remove(t: TagResponse) {
    const notesLine = t.note_count
      ? ` In the ${t.note_count === 1 ? 'note' : 'notes'} that use it, "#${t.name}" becomes the plain word "${t.name}".`
      : ''
    const ok = await confirm({
      title: `Delete tag "${t.name}"?`,
      message: `It is removed from ${usageLabel(t)}. Entries and notes themselves are kept.${notesLine}`,
      confirmLabel: 'Delete tag',
    })
    if (!ok) return
    await run(async () => {
      await store.deleteTag(t.id)
      onToast?.('success', `Deleted tag "${t.name}"`)
    })
  }

  async function removeUnused() {
    const ok = await confirm({
      title: `Delete ${unusedCount} unused ${unusedCount === 1 ? 'tag' : 'tags'}?`,
      message:
        'Tags with no entries or notes are removed. Tags on items in the trash ' +
        'count as used, so restoring those items stays lossless.',
      confirmLabel: 'Delete unused',
    })
    if (!ok) return
    await run(async () => {
      const n = await store.deleteUnused()
      onToast?.('success', `Deleted ${n} unused ${n === 1 ? 'tag' : 'tags'}`)
    })
  }

  useMounted(() => {
    void store.fetchTree()
  })

  return (
    <div className="space-y-6">
      <SettingsSection
        title="Tags"
        icon={Tags}
        description="Rename, merge or delete tags across all entries and notes. In notes, tags are #words in the text, and changes here update that text too."
        settingKey="Tags"
      >
        {/* Toolbar: search, sort, create */}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <label className="relative flex-1 min-w-[10rem]">
            <Search
              size={12}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
              aria-hidden="true"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              type="search"
              placeholder="Filter tags"
              aria-label="Filter tags"
              className="w-full bg-surface border border-border rounded pl-6 pr-2 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
            />
          </label>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            aria-label="Sort tags"
            className="bg-surface border border-border rounded px-1.5 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
          >
            <option value="name">A–Z</option>
            <option value="usage">Most used</option>
          </select>
          <form className="flex items-center gap-1" onSubmit={create}>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              type="text"
              maxLength={100}
              placeholder="New tag"
              aria-label="New tag name"
              className="w-28 bg-surface border border-border rounded px-2 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
            />
            <SButton
              type="submit"
              variant="accent-soft"
              size="xs"
              icon={Plus}
              disabled={busy || !newName.trim()}
            >
              Add
            </SButton>
          </form>
        </div>

        <div className="flex items-center justify-between text-[11px] text-text-muted mb-1.5">
          <span data-testid="tag-total">
            {tags.length} {tags.length === 1 ? 'tag' : 'tags'}
            {query && <> · {rows.length} shown</>}
          </span>
          {unusedCount > 0 && (
            <SButton
              variant="danger-soft"
              size="xs"
              icon={Eraser}
              disabled={busy}
              data-testid="delete-unused"
              onClick={removeUnused}
            >
              Delete {unusedCount} unused
            </SButton>
          )}
        </div>

        {!tags.length ? (
          <p className="text-[12px] text-text-muted py-4 text-center">
            {loading
              ? 'Loading tags…'
              : "No tags yet. Add one above, in a journal entry's tag row, or by writing #word in a note."}
          </p>
        ) : !rows.length ? (
          <p className="text-[12px] text-text-muted py-4 text-center">No tags match “{query}”.</p>
        ) : (
          <ul
            className="divide-y divide-border border border-border rounded-md"
            aria-label="Tags"
          >
            {rows.map((t) => (
              <li key={t.id} className="px-2.5 py-1.5 text-[12px]" data-testid="tag-row">
                {editingId === t.id ? (
                  // Rename mode
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      saveRename(t)
                    }}
                  >
                    <input
                      ref={editInput}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      type="text"
                      maxLength={100}
                      aria-label={`New name for ${t.name}`}
                      className="flex-1 bg-surface border border-accent rounded px-2 py-0.5 text-[12px] text-text-primary outline-none"
                      onKeyDown={(e) => {
                        if (e.key !== 'Escape') return
                        e.preventDefault()
                        cancelRename()
                      }}
                    />
                    <SButton type="submit" variant="primary" size="xs" icon={Check} disabled={busy}>
                      Save
                    </SButton>
                    <SButton size="xs" icon={X} title="Cancel" onClick={cancelRename} />
                  </form>
                ) : (
                  // Normal row
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-text-primary truncate">#{t.name}</span>
                    {parentName(t) && (
                      <span className="text-[10px] text-text-muted truncate">
                        in {parentName(t)}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-2 text-[11px] text-text-muted shrink-0">
                      <span
                        className="inline-flex items-center gap-0.5"
                        title={`${t.entry_count} journal entries`}
                      >
                        <BookOpen size={11} aria-hidden="true" />
                        {t.entry_count}
                      </span>
                      {t.note_count !== undefined && (
                        <span
                          className="inline-flex items-center gap-0.5"
                          title={`${t.note_count} notes`}
                        >
                          <StickyNote size={11} aria-hidden="true" />
                          {t.note_count}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-0.5 shrink-0">
                      <SButton
                        size="xs"
                        icon={Pencil}
                        title={`Rename ${t.name}`}
                        disabled={busy}
                        onClick={() => startRename(t)}
                      />
                      <SButton
                        size="xs"
                        icon={Merge}
                        title={`Merge ${t.name} into another tag`}
                        disabled={busy || tags.length < 2}
                        onClick={() => startMerge(t)}
                      />
                      <SButton
                        size="xs"
                        variant="danger-soft"
                        icon={Trash2}
                        title={`Delete ${t.name}`}
                        disabled={busy}
                        onClick={() => void remove(t)}
                      />
                    </span>
                  </div>
                )}

                {/* Merge picker */}
                {mergingId === t.id && (
                  <div className="flex items-center gap-1.5 mt-1.5 pl-2">
                    <span className="text-[11px] text-text-secondary shrink-0">Merge into</span>
                    <select
                      value={mergeTarget ?? ''}
                      onChange={(e) => setMergeTarget(Number(e.target.value))}
                      aria-label={`Merge ${t.name} into`}
                      className="flex-1 bg-surface border border-border rounded px-1.5 py-0.5 text-[12px] text-text-primary outline-none focus:border-accent"
                    >
                      <option value="" disabled>
                        Choose a tag…
                      </option>
                      {mergeOptions.map((o) => (
                        <option key={o.id} value={o.id}>
                          #{o.name}
                        </option>
                      ))}
                    </select>
                    <SButton
                      variant="primary"
                      size="xs"
                      disabled={busy || mergeTarget == null}
                      onClick={() => confirmMerge(t)}
                    >
                      Merge
                    </SButton>
                    <SButton
                      size="xs"
                      icon={X}
                      title="Cancel"
                      onClick={() => setMergingId(null)}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </div>
  )
}
