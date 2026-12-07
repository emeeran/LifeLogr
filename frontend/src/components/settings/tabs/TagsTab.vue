<script setup lang="ts">
/**
 * TagsTab: the tag manager. Search, sort, create, rename, merge and delete
 * tags, and sweep away the unused ones.
 *
 * Journal entries hold explicit tags; notes hold `#hashtags` in their text.
 * The backend keeps note bodies in step on rename, merge and delete
 * (`TagService._rewrite_note_hashtags`), so this tab only has to explain the
 * effect in its confirmations.
 */
import { computed, onMounted, ref, nextTick } from 'vue'
import {
  Tags,
  Search,
  Pencil,
  Merge,
  Trash2,
  Plus,
  Check,
  X,
  Eraser,
  BookOpen,
  StickyNote,
} from 'lucide-vue-next'
import type { TagResponse } from '../../../types'
import { useTagsStore } from '../../../stores/tags'
import { useConfirm } from '../../../composables/useConfirm'
import { errorMessage } from '../../../utils/errorMessage'
import SettingsSection from '../shared/SettingsSection.vue'
import SButton from '../shared/SButton.vue'

type ToastType = 'success' | 'error' | 'info'
const emit = defineEmits<{ toast: [type: ToastType, message: string] }>()

const store = useTagsStore()
const { confirm } = useConfirm()

const query = ref('')
const sortBy = ref<'name' | 'usage'>('name')
const newName = ref('')

const editingId = ref<number | null>(null)
const editName = ref('')
const editInput = ref<HTMLInputElement[] | null>(null)

const mergingId = ref<number | null>(null)
const mergeTarget = ref<number | null>(null)
const busy = ref(false)

const usage = (t: TagResponse) => t.entry_count + (t.note_count ?? 0)

const byId = computed(() => new Map(store.tags.map((t) => [t.id, t])))

const rows = computed(() => {
  const q = query.value.trim().toLowerCase().replace(/^#/, '')
  const list = store.tags.filter((t) => !q || t.name.toLowerCase().includes(q))
  return [...list].sort((a, b) =>
    sortBy.value === 'usage'
      ? usage(b) - usage(a) || a.name.localeCompare(b.name)
      : a.name.localeCompare(b.name),
  )
})

const unusedCount = computed(
  () =>
    store.tags.filter(
      (t) => usage(t) === 0 && !store.tags.some((c) => c.parent_id === t.id),
    ).length,
)

function parentName(t: TagResponse): string | null {
  return t.parent_id == null ? null : (byId.value.get(t.parent_id)?.name ?? null)
}

function usageLabel(t: TagResponse): string {
  const parts: string[] = []
  if (t.entry_count) parts.push(`${t.entry_count} ${t.entry_count === 1 ? 'entry' : 'entries'}`)
  if (t.note_count) parts.push(`${t.note_count} ${t.note_count === 1 ? 'note' : 'notes'}`)
  return parts.join(' and ') || 'nothing'
}

async function run(action: () => Promise<void>) {
  busy.value = true
  try {
    await action()
  } catch (e: unknown) {
    emit('toast', 'error', errorMessage(e))
  } finally {
    busy.value = false
  }
}

function create() {
  const name = newName.value.trim().replace(/^#/, '')
  if (!name) return
  void run(async () => {
    const created = await store.createTag({ name })
    if (!created) {
      emit('toast', 'info', `Tag "${name}" already exists`)
      return
    }
    newName.value = ''
    emit('toast', 'success', `Created tag "${name}"`)
  })
}

function startRename(t: TagResponse) {
  mergingId.value = null
  editingId.value = t.id
  editName.value = t.name
  void nextTick(() => editInput.value?.[0]?.select())
}

function cancelRename() {
  editingId.value = null
}

function saveRename(t: TagResponse) {
  const name = editName.value.trim().replace(/^#/, '')
  if (!name || name === t.name) {
    cancelRename()
    return
  }
  const clash = store.tags.find(
    (o) => o.id !== t.id && o.name.toLowerCase() === name.toLowerCase(),
  )
  if (clash) {
    // Renaming onto an existing tag is really a merge: offer it.
    editingId.value = null
    void doMerge(t, clash)
    return
  }
  void run(async () => {
    await store.updateTag(t.id, { name })
    editingId.value = null
    emit('toast', 'success', `Renamed "${t.name}" to "${name}"`)
  })
}

function startMerge(t: TagResponse) {
  editingId.value = null
  mergingId.value = t.id
  mergeTarget.value = null
}

const mergeOptions = computed(() =>
  [...store.tags]
    .filter((t) => t.id !== mergingId.value)
    .sort((a, b) => a.name.localeCompare(b.name)),
)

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
    mergingId.value = null
    emit('toast', 'success', `Merged "${source.name}" into "${target.name}"`)
  })
}

function confirmMerge(t: TagResponse) {
  const target = mergeTarget.value == null ? undefined : byId.value.get(mergeTarget.value)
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
    emit('toast', 'success', `Deleted tag "${t.name}"`)
  })
}

async function removeUnused() {
  const ok = await confirm({
    title: `Delete ${unusedCount.value} unused ${unusedCount.value === 1 ? 'tag' : 'tags'}?`,
    message:
      'Tags with no entries or notes are removed. Tags on items in the trash ' +
      'count as used, so restoring those items stays lossless.',
    confirmLabel: 'Delete unused',
  })
  if (!ok) return
  await run(async () => {
    const n = await store.deleteUnused()
    emit('toast', 'success', `Deleted ${n} unused ${n === 1 ? 'tag' : 'tags'}`)
  })
}

onMounted(() => {
  void store.fetchTree()
})
</script>

<template>
  <div class="space-y-6">
    <SettingsSection
      title="Tags"
      :icon="Tags"
      description="Rename, merge or delete tags across all entries and notes. In notes, tags are #words in the text, and changes here update that text too."
      setting-key="Tags"
    >
      <!-- Toolbar: search, sort, create -->
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <label class="relative flex-1 min-w-[10rem]">
          <Search
            :size="12"
            class="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted"
            aria-hidden="true"
          />
          <input
            v-model="query"
            type="search"
            placeholder="Filter tags"
            aria-label="Filter tags"
            class="w-full bg-surface border border-border rounded pl-6 pr-2 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
          />
        </label>
        <select
          v-model="sortBy"
          aria-label="Sort tags"
          class="bg-surface border border-border rounded px-1.5 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
        >
          <option value="name">A–Z</option>
          <option value="usage">Most used</option>
        </select>
        <form class="flex items-center gap-1" @submit.prevent="create">
          <input
            v-model="newName"
            type="text"
            maxlength="100"
            placeholder="New tag"
            aria-label="New tag name"
            class="w-28 bg-surface border border-border rounded px-2 py-1 text-[12px] text-text-primary outline-none focus:border-accent"
          />
          <SButton type="submit" variant="accent-soft" size="xs" :icon="Plus" :disabled="busy || !newName.trim()">
            Add
          </SButton>
        </form>
      </div>

      <div class="flex items-center justify-between text-[11px] text-text-muted mb-1.5">
        <span data-testid="tag-total">
          {{ store.tags.length }} {{ store.tags.length === 1 ? 'tag' : 'tags' }}
          <template v-if="query">· {{ rows.length }} shown</template>
        </span>
        <SButton
          v-if="unusedCount"
          variant="danger-soft"
          size="xs"
          :icon="Eraser"
          :disabled="busy"
          data-testid="delete-unused"
          @click="removeUnused"
        >
          Delete {{ unusedCount }} unused
        </SButton>
      </div>

      <p v-if="store.loading && !store.tags.length" class="text-[12px] text-text-muted py-4 text-center">
        Loading tags…
      </p>
      <p v-else-if="!store.tags.length" class="text-[12px] text-text-muted py-4 text-center">
        No tags yet. Add one above, in a journal entry's tag row, or by writing #word in a note.
      </p>
      <p v-else-if="!rows.length" class="text-[12px] text-text-muted py-4 text-center">
        No tags match “{{ query }}”.
      </p>

      <ul v-else class="divide-y divide-border border border-border rounded-md" aria-label="Tags">
        <li
          v-for="t in rows"
          :key="t.id"
          class="px-2.5 py-1.5 text-[12px]"
          data-testid="tag-row"
        >
          <!-- Rename mode -->
          <form
            v-if="editingId === t.id"
            class="flex items-center gap-1.5"
            @submit.prevent="saveRename(t)"
          >
            <input
              ref="editInput"
              v-model="editName"
              type="text"
              maxlength="100"
              :aria-label="`New name for ${t.name}`"
              class="flex-1 bg-surface border border-accent rounded px-2 py-0.5 text-[12px] text-text-primary outline-none"
              @keydown.esc.prevent="cancelRename"
            />
            <SButton type="submit" variant="primary" size="xs" :icon="Check" :disabled="busy">Save</SButton>
            <SButton size="xs" :icon="X" title="Cancel" @click="cancelRename" />
          </form>

          <!-- Normal row -->
          <div v-else class="flex items-center gap-2">
            <span class="font-medium text-text-primary truncate">#{{ t.name }}</span>
            <span v-if="parentName(t)" class="text-[10px] text-text-muted truncate">
              in {{ parentName(t) }}
            </span>
            <span class="ml-auto flex items-center gap-2 text-[11px] text-text-muted shrink-0">
              <span class="inline-flex items-center gap-0.5" :title="`${t.entry_count} journal entries`">
                <BookOpen :size="11" aria-hidden="true" />{{ t.entry_count }}
              </span>
              <span
                v-if="t.note_count !== undefined"
                class="inline-flex items-center gap-0.5"
                :title="`${t.note_count} notes`"
              >
                <StickyNote :size="11" aria-hidden="true" />{{ t.note_count }}
              </span>
            </span>
            <span class="flex items-center gap-0.5 shrink-0">
              <SButton size="xs" :icon="Pencil" :title="`Rename ${t.name}`" :disabled="busy" @click="startRename(t)" />
              <SButton
                size="xs"
                :icon="Merge"
                :title="`Merge ${t.name} into another tag`"
                :disabled="busy || store.tags.length < 2"
                @click="startMerge(t)"
              />
              <SButton size="xs" variant="danger-soft" :icon="Trash2" :title="`Delete ${t.name}`" :disabled="busy" @click="remove(t)" />
            </span>
          </div>

          <!-- Merge picker -->
          <div v-if="mergingId === t.id" class="flex items-center gap-1.5 mt-1.5 pl-2">
            <span class="text-[11px] text-text-secondary shrink-0">Merge into</span>
            <select
              v-model="mergeTarget"
              :aria-label="`Merge ${t.name} into`"
              class="flex-1 bg-surface border border-border rounded px-1.5 py-0.5 text-[12px] text-text-primary outline-none focus:border-accent"
            >
              <option :value="null" disabled>Choose a tag…</option>
              <option v-for="o in mergeOptions" :key="o.id" :value="o.id">#{{ o.name }}</option>
            </select>
            <SButton variant="primary" size="xs" :disabled="busy || mergeTarget == null" @click="confirmMerge(t)">
              Merge
            </SButton>
            <SButton size="xs" :icon="X" title="Cancel" @click="mergingId = null" />
          </div>
        </li>
      </ul>
    </SettingsSection>
  </div>
</template>
