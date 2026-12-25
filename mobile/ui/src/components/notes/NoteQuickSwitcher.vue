<script setup lang="ts">
/**
 * NoteQuickSwitcher — Ctrl+P "jump to note" palette for the Notes view.
 * Empty query lists the most recently edited notes; typing ranks title-prefix
 * matches over title-contains over snippet matches. Enter on "Create" makes a
 * new note with that title.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { FileText, Plus, Search } from 'lucide-vue-next'
import { useHotkey } from '../../composables/useHotkey'
import { highlightParts, plainSnippet } from '../../utils/noteMarkdown'
import type { NoteListItem } from '../../types'

const props = defineProps<{
  notes: NoteListItem[]
  folderNames: Map<number, string>
}>()
const emit = defineEmits<{ open: [id: number]; create: [title: string]; close: [] }>()

const query = ref('')
const active = ref(0)
const input = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

useHotkey('escape', () => emit('close'), { scope: 'modal', allowInInput: true })
onMounted(() => input.value?.focus())

type Row = { kind: 'note'; note: NoteListItem } | { kind: 'create'; title: string }

const rows = computed<Row[]>(() => {
  const q = query.value.trim().toLowerCase()
  let picked: NoteListItem[]
  if (!q) {
    picked = [...props.notes]
      .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
      .slice(0, 12)
  } else {
    const scored: { n: NoteListItem; s: number }[] = []
    for (const n of props.notes) {
      const t = (n.title ?? '').toLowerCase()
      const s = t.startsWith(q)
        ? 0
        : t.includes(q)
          ? 1
          : !n.is_encrypted && n.body_snippet.toLowerCase().includes(q)
            ? 2
            : -1
      if (s >= 0) scored.push({ n, s })
    }
    scored.sort(
      (a, b) => a.s - b.s || (b.n.updated_at ?? '').localeCompare(a.n.updated_at ?? ''),
    )
    picked = scored.slice(0, 30).map((x) => x.n)
  }
  const out: Row[] = picked.map((note) => ({ kind: 'note', note }))
  const raw = query.value.trim()
  if (raw && !props.notes.some((n) => (n.title ?? '').trim().toLowerCase() === q)) {
    out.push({ kind: 'create', title: raw })
  }
  return out
})
watch(query, () => (active.value = 0))

function choose(row: Row | undefined) {
  if (!row) return
  if (row.kind === 'note') emit('open', row.note.id)
  else emit('create', row.title)
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const n = rows.value.length
    if (!n) return
    active.value = (active.value + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
    void nextTick(() =>
      listEl.value
        ?.querySelector<HTMLElement>(`[data-row="${active.value}"]`)
        ?.scrollIntoView({ block: 'nearest' }),
    )
  } else if (e.key === 'Enter') {
    e.preventDefault()
    choose(rows.value[active.value])
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[210] flex justify-center bg-black/40 pt-[12vh]" @click.self="emit('close')">
      <div
        class="flex h-fit max-h-[60vh] w-[min(560px,92vw)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
        role="dialog"
        aria-label="Go to note"
      >
        <div class="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search :size="15" class="text-text-muted" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            class="flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
            placeholder="Go to note…"
            aria-label="Go to note"
            role="combobox"
            aria-expanded="true"
            aria-controls="qs-list"
            :aria-activedescendant="rows.length ? `qs-row-${active}` : undefined"
            @keydown="onKeydown"
          />
          <kbd class="rounded border border-border px-1 text-[10px] text-text-muted">Esc</kbd>
        </div>
        <div id="qs-list" ref="listEl" class="custom-scrollbar overflow-y-auto p-1.5" role="listbox">
          <div
            v-if="!query.trim()"
            class="px-2 pb-1 pt-0.5 text-[9px] font-bold uppercase tracking-wider text-text-muted"
          >
            Recent
          </div>
          <button
            v-for="(r, i) in rows"
            :id="`qs-row-${i}`"
            :key="r.kind === 'note' ? r.note.id : 'create'"
            :data-row="i"
            role="option"
            :aria-selected="i === active"
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left"
            :class="i === active ? 'bg-accent/15' : 'hover:bg-surface-hover'"
            @mousemove="active = i"
            @click="choose(r)"
          >
            <template v-if="r.kind === 'note'">
              <FileText :size="13" class="shrink-0 text-text-muted" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[13px] text-text-primary">
                  <template v-for="(p, k) in highlightParts(r.note.title?.trim() || 'Untitled', query)" :key="k">
                    <mark v-if="p.hit" class="rounded-sm bg-accent/30 text-inherit">{{ p.text }}</mark
                    ><template v-else>{{ p.text }}</template>
                  </template>
                </span>
                <span v-if="!r.note.is_encrypted" class="block truncate text-[11px] text-text-muted">
                  {{ plainSnippet(r.note.body_snippet, r.note.title) }}
                </span>
              </span>
              <span v-if="r.note.folder_id != null" class="shrink-0 text-[10px] text-text-muted">
                {{ folderNames.get(r.note.folder_id) }}
              </span>
            </template>
            <template v-else>
              <Plus :size="13" class="shrink-0 text-accent" />
              <span class="truncate text-[13px] text-accent">Create “{{ r.title }}”</span>
            </template>
          </button>
          <p v-if="!rows.length" class="px-2 py-4 text-center text-xs text-text-muted">No notes yet.</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>
