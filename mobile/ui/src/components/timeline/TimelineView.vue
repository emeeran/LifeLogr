<script setup lang="ts">
import { ref, onMounted, watch, reactive, computed, type ComponentPublicInstance } from 'vue'
import { entriesApi } from '../../api/entries'
import { mediaApi } from '../../api/media'
import { useUiStore } from '../../stores/ui'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useTemplatesStore } from '../../stores/templates'
import { usePagination } from '../../composables/usePagination'
import { formatDDMMYYYY } from '../../composables/useFormat'
import {
  ChevronLeft,
  ChevronRight,
  Tag,
  X,
  Calendar,
  LayoutTemplate,
} from 'lucide-vue-next'
import GoToDateModal from '../common/GoToDateModal.vue'
import StateBanner from '../common/StateBanner.vue'
import { errorMessage } from '../../utils/errorMessage'
import { useVirtualizer } from '@tanstack/vue-virtual'
import type { EntryListItem } from '../../types'

const ui = useUiStore()
const store = useEntriesStore()
const tagsStore = useTagsStore()
const templatesStore = useTemplatesStore()
const pagination = usePagination(20)
const entries = ref<EntryListItem[]>([])
const loadError = ref<string | null>(null)
const loading = ref(false)
const filterTagId = ref<number | null>(null)
const showTagMenu = ref(false)
const filterTemplateId = ref<number | null>(null)
const showTemplateMenu = ref(false)
const showGoToDate = ref(false)

const filteredEntries = computed(() =>
  entries.value.filter(
    (e) =>
      filterTagId.value === null ||
      e.tags.some((t) => t.id === filterTagId.value),
  ),
)

// Virtual scrolling
const scrollEl = ref<HTMLElement | null>(null)
const virtualizer = useVirtualizer(
  computed(() => ({
    count: filteredEntries.value.length,
    getScrollElement: () => scrollEl.value,
    estimateSize: () => 100,
    overscan: 5,
    // The viewport before the scroll element measures (first paint and the
    // happy-dom test renderer): without it the initial range is empty.
    initialRect: { width: 390, height: 844 },
    // Dynamic row heights: journal bodies vary 1-6 preview lines (and
    // thumbnails arrive async). The measureElement ref tracks each row's
    // real height; the fixed estimate alone made taller rows overlap
    // their neighbours.
    getItemKey: (index: number) => filteredEntries.value[index]?.id ?? index,
  })),
)

/// Row ref adapter: Vue's VNodeRef passes Element | ComponentPublicInstance
/// | null; the virtualizer's measureElement takes Element | null. null is
/// FORWARDED — virtual-core uses it to sweep disconnected rows out of the
/// elements cache (unmount cleanup), so guarding it away would leak the
/// cache. (virtualizer is a Ref in the Vue binding.)
const measureRow = (el: Element | ComponentPublicInstance | null) => {
  virtualizer.value.measureElement(el instanceof Element ? el : null)
}

// Lazy media thumbnail cache: entryId → first media URL
const thumbnailMap = reactive<Record<number, string>>({})

async function load() {
  loading.value = true
  try {
    const res = await entriesApi.list({
      offset: pagination.offset.value,
      limit: pagination.limit.value,
      ...(filterTemplateId.value != null
        ? { template_id: filterTemplateId.value }
        : {}),
    })
    entries.value = res.items
    pagination.total.value = res.total
    loadError.value = null
    // Row thumbnails: the list names each entry's first image, so no
    // per-row request. A source without the field (the phone's local store)
    // still resolves it from the entry's media list.
    for (const e of res.items) {
      if (e.media_count <= 0 || thumbnailMap[e.id]) continue
      if (e.thumb_media_id === undefined) loadThumbnail(e.id)
      else if (e.thumb_media_id !== null) {
        thumbnailMap[e.id] = thumbUrl(e.thumb_media_id)
      }
    }
  } catch (e: unknown) {
    // An unhandled rejection used to leave the timeline empty with no signal.
    entries.value = []
    pagination.total.value = 0
    loadError.value = errorMessage(e) || 'Failed to load entries'
  } finally {
    loading.value = false
  }
}

async function loadThumbnail(entryId: number) {
  try {
    const media = await mediaApi.listByEntry(entryId)
    const img = media.find(
      (m) => m.media_type === 'image' || m.media_type.startsWith('image/'),
    )
    if (img) thumbnailMap[entryId] = thumbUrl(img.id)
  } catch {
    /* ignore */
  }
}

// ≤320px cached thumbnail — not the original (full files here decoded
// gigabytes in WebKit and OOM-killed the machine, 2026-10-27) and not the
// 640px variant (a 56px row image has no use for a 640px bitmap).
const thumbUrl = (mediaId: number) => mediaApi.thumbUrl(mediaId, 320)

onMounted(() => {
  load()
  tagsStore.fetchTree()
  templatesStore.fetchAll()
})
watch(() => store.lastUpdated, load)

function openEntry(entry: EntryListItem) {
  // The editor only renders on the Journal view, so jump there to edit.
  ui.setView('calendar')
  ui.requestEdit(entry.id)
}

const activeTagName = () => {
  if (filterTagId.value === null) return null
  return tagsStore.tags.find((t) => t.id === filterTagId.value)?.name ?? null
}

const activeTemplateName = () => {
  if (filterTemplateId.value === null) return null
  return (
    templatesStore.templates.find((t) => t.id === filterTemplateId.value)
      ?.name ?? null
  )
}

// Template filter is server-side: re-query and reset to the first page so the
// list + page count reflect only entries from that template.
function applyTemplateFilter(id: number | null) {
  filterTemplateId.value = id
  pagination.offset.value = 0
  load()
}

function bodyPreview(body: string): string {
  const lines = body.split('\n').filter((l) => l.trim())
  const first2 = lines.slice(0, 2).join(' / ')
  return first2.length > 140 ? first2.slice(0, 140) + '...' : first2
}

async function onGoToDate(dateStr: string) {
  const [y, m] = dateStr.split('-').map(Number)
  pagination.offset.value = 0
  loading.value = true
  try {
    const res = await entriesApi.list({
      offset: 0,
      limit: pagination.limit.value,
      year: y,
      month: m,
      ...(filterTemplateId.value != null
        ? { template_id: filterTemplateId.value }
        : {}),
    })
    entries.value = res.items
    pagination.total.value = res.total
    loadError.value = null
  } catch (e: unknown) {
    entries.value = []
    pagination.total.value = 0
    loadError.value = errorMessage(e) || 'Failed to load entries'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="flex flex-col h-full">
    <div class="px-4 py-3 border-b border-border flex items-center gap-2">
      <h2 class="text-lg font-semibold text-text-primary">Timeline</h2>
      <button
        class="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer transition-colors"
        title="Go to date"
        @click="showGoToDate = true"
      >
        <Calendar :size="11" /> Go to
      </button>
      <!-- Filters -->
      <div
        v-if="tagsStore.tags.length || templatesStore.templates.length"
        class="flex items-center gap-1.5 ml-auto"
      >
        <!-- Template filter (server-side) -->
        <div
          v-if="templatesStore.templates.length"
          class="relative flex items-center gap-1.5"
        >
          <button
            class="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors"
            :class="
              filterTemplateId !== null
                ? 'bg-accent text-white'
                : 'bg-surface-hover text-text-secondary hover:text-text-primary'
            "
            @click="showTemplateMenu = !showTemplateMenu"
          >
            <LayoutTemplate :size="11" />
            <span v-if="activeTemplateName()">{{ activeTemplateName() }}</span>
            <span v-else>Template</span>
          </button>
          <button
            v-if="filterTemplateId !== null"
            class="text-text-muted hover:text-text-primary cursor-pointer"
            @click="applyTemplateFilter(null)"
            title="Clear template filter"
          >
            <X :size="12" />
          </button>
          <div
            v-if="showTemplateMenu"
            class="absolute top-full right-0 mt-1 bg-surface border border-border rounded-lg shadow-xl py-1 min-w-[140px] max-h-[200px] overflow-y-auto z-50"
          >
            <button
              v-for="t in templatesStore.templates"
              :key="t.id"
              class="w-full text-left px-3 py-1 text-[11px] cursor-pointer transition-colors"
              :class="
                filterTemplateId === t.id
                  ? 'bg-accent/15 text-accent'
                  : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
              "
              @click="applyTemplateFilter(t.id); showTemplateMenu = false"
            >
              {{ t.name }}
            </button>
            <div class="border-t border-border my-0.5" />
            <button
              class="w-full text-left px-3 py-1 text-[11px] text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
              @click="applyTemplateFilter(null); showTemplateMenu = false"
            >
              Show all
            </button>
          </div>
        </div>

        <!-- Tag filter (client-side, current page) -->
        <div
          v-if="tagsStore.tags.length"
          class="relative flex items-center gap-1.5"
        >
          <button
            class="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors"
            :class="
              filterTagId !== null
                ? 'bg-accent text-white'
                : 'bg-surface-hover text-text-secondary hover:text-text-primary'
            "
            @click="showTagMenu = !showTagMenu"
          >
            <Tag :size="11" />
            <span v-if="activeTagName()">#{{ activeTagName() }}</span>
            <span v-else>Filter</span>
          </button>
          <button
            v-if="filterTagId !== null"
            class="text-text-muted hover:text-text-primary cursor-pointer"
            @click="filterTagId = null"
            title="Clear filter"
          >
            <X :size="12" />
          </button>
          <!-- Tag dropdown -->
          <div
            v-if="showTagMenu"
            class="absolute top-full right-0 mt-1 bg-surface border border-border rounded-lg shadow-xl py-1 min-w-[140px] max-h-[200px] overflow-y-auto z-50"
          >
            <button
              v-for="tag in tagsStore.tags"
              :key="tag.id"
              class="w-full text-left px-3 py-1 text-[11px] cursor-pointer transition-colors"
              :class="
                filterTagId === tag.id
                  ? 'bg-accent/15 text-accent'
                  : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
              "
              @click="filterTagId = tag.id; showTagMenu = false"
            >
              #{{ tag.name }}
            </button>
            <div class="border-t border-border my-0.5" />
            <button
              class="w-full text-left px-3 py-1 text-[11px] text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
              @click="filterTagId = null; showTagMenu = false"
            >
              Show all
            </button>
          </div>
        </div>
      </div>
    </div>

    <div ref="scrollEl" class="flex-1 overflow-y-auto">
      <div
        :style="{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }"
      >
        <div
          v-for="virtualRow in virtualizer.getVirtualItems()"
          :key="String(virtualRow.key)"
          :data-index="virtualRow.index"
          :ref="measureRow"
          :style="{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            // No fixed height: the measured height IS the row's height —
            // a forced estimate clipped/overlapped taller rows.
            transform: `translateY(${virtualRow.start}px)`,
          }"
          class="px-4 py-3 border-b border-border/50 hover:bg-surface-hover cursor-pointer transition-colors"
          @click="openEntry(filteredEntries[virtualRow.index])"
        >
          <div class="flex gap-3">
            <!-- Entry content (left) -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2 mb-1">
                <span class="text-sm font-bold text-text-primary">{{
                  formatDDMMYYYY(filteredEntries[virtualRow.index].entry_date, {
                    weekday: 'short',
                  })
                }}</span>
              </div>
              <p
                v-if="filteredEntries[virtualRow.index].title"
                class="text-xs font-medium text-text-primary mb-0.5"
              >
                {{ filteredEntries[virtualRow.index].title }}
              </p>
              <p
                class="text-xs text-text-secondary leading-relaxed whitespace-pre-line"
              >
                {{
                  filteredEntries[virtualRow.index].is_encrypted
                    ? 'Encrypted'
                    : bodyPreview(
                        filteredEntries[virtualRow.index].body_snippet,
                      )
                }}
              </p>
              <div
                v-if="filteredEntries[virtualRow.index].tags.length"
                class="flex flex-wrap gap-1 mt-1"
              >
                <span
                  v-for="tag in filteredEntries[virtualRow.index].tags"
                  :key="tag.id"
                  class="text-[10px] px-1.5 py-0.5 rounded-full bg-accent/15 text-accent"
                  >#{{ tag.name }}</span
                >
              </div>
            </div>
            <!-- Media thumbnail (right) -->
            <div
              v-if="thumbnailMap[filteredEntries[virtualRow.index].id]"
              class="shrink-0 self-center"
            >
              <img
                :src="thumbnailMap[filteredEntries[virtualRow.index].id]"
                class="w-14 h-14 rounded object-cover border border-border/50"
                loading="lazy"
                decoding="async"
              />
            </div>
          </div>
        </div>
      </div>

      <StateBanner
        v-if="loadError"
        :error="`Couldn't load the timeline: ${loadError}`"
      />
      <StateBanner
        v-else-if="loading && entries.length === 0"
        loading="Loading…"
      />
      <div
        v-else-if="entries.length === 0"
        class="p-8 text-center text-text-muted text-sm"
      >
        No entries yet.
      </div>
    </div>

    <!-- Pagination -->
    <div
      v-if="pagination.totalPages.value > 1"
      class="flex items-center justify-between px-4 py-2 border-t border-border"
    >
      <span class="text-xs text-text-muted"
        >Page {{ pagination.page.value }} of
        {{ pagination.totalPages.value }}</span
      >
      <div class="flex gap-1">
        <button
          :disabled="!pagination.hasPrev.value"
          class="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
          @click="pagination.prevPage(); load()"
        >
          <ChevronLeft :size="16" />
        </button>
        <button
          :disabled="!pagination.hasNext.value"
          class="p-1 rounded hover:bg-surface-hover text-text-secondary disabled:opacity-30 cursor-pointer transition-colors"
          @click="pagination.nextPage(); load()"
        >
          <ChevronRight :size="16" />
        </button>
      </div>
    </div>

    <GoToDateModal v-model="showGoToDate" @select="onGoToDate" />
  </div>
</template>
