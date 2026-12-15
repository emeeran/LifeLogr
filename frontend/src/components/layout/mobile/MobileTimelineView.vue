<script setup lang="ts">
// The phone's timeline: every entry, newest first, in month sections with
// sticky headers. Rows carry a day badge, headline, snippet and a cover
// thumbnail; pages load as the end of the list scrolls into view.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Search } from 'lucide-vue-next'
import { entriesApi } from '../../../api/entries'
import { useEntriesStore } from '../../../stores/entries'
import { useUiStore } from '../../../stores/ui'
import { errorMessage } from '../../../utils/errorMessage'
import type { EntryListItem } from '../../../types'
import StateBanner from '../../common/StateBanner.vue'
import MobileEntryCard from './MobileEntryCard.vue'
import { useJournalData } from './useJournalData'
import { groupByMonth } from './mobileJournal'

const PAGE = 30

const store = useEntriesStore()
const ui = useUiStore()
const journal = useJournalData()

const items = ref<EntryListItem[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref<string | null>(null)
const sentinel = ref<HTMLElement | null>(null)
let seq = 0

const groups = computed(() => groupByMonth(items.value))
const done = computed(() => items.value.length >= total.value)

async function load(reset: boolean) {
  if (loading.value && !reset) return
  const mySeq = ++seq
  loading.value = true
  try {
    const offset = reset ? 0 : items.value.length
    const res = await entriesApi.list({ offset, limit: PAGE })
    if (mySeq !== seq) return
    items.value = reset ? res.items : [...items.value, ...res.items]
    total.value = res.total
    error.value = null
    journal.loadThumbs(res.items)
  } catch (e: unknown) {
    if (mySeq !== seq) return
    error.value = errorMessage(e) || 'Failed to load entries'
  } finally {
    if (mySeq === seq) loading.value = false
  }
}

let observer: IntersectionObserver | null = null
onMounted(() => {
  void load(true)
  observer = new IntersectionObserver(
    (records) => {
      if (records.some((r) => r.isIntersecting) && !done.value && !error.value) void load(false)
    },
    { rootMargin: '400px' },
  )
  if (sentinel.value) observer.observe(sentinel.value)
})
onUnmounted(() => observer?.disconnect())
watch(() => store.lastUpdated, () => load(true))
</script>

<template>
  <div class="timeline-view">
    <header class="page-header">
      <h1>Timeline</h1>
      <button class="icon-btn" aria-label="Search" @click="ui.openSearchPalette()">
        <Search :size="20" />
      </button>
    </header>

    <div class="timeline-body">
      <StateBanner v-if="error" :error="`Couldn't load entries: ${error}`" />

      <section v-for="g in groups" :key="g.key" class="month-section">
        <h2 class="month-header">{{ g.label }}</h2>
        <div class="month-list">
          <MobileEntryCard
            v-for="e in g.items"
            :key="e.id"
            :entry="e"
            :thumb="journal.thumbOf(e.id)"
            show-date
            @open="journal.openEntry"
          />
        </div>
      </section>

      <div v-if="!loading && !error && items.length === 0" class="empty">
        <p class="empty-title">Your timeline is empty</p>
        <p class="empty-sub">Tap + to write your first entry.</p>
      </div>
      <p v-if="loading" class="loading">Loading…</p>
      <div ref="sentinel" class="sentinel" aria-hidden="true" />
    </div>
  </div>
</template>

<style scoped>
.timeline-view {
  min-height: 100%;
  background: var(--color-surface);
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 8px 6px 18px;
}
.page-header h1 {
  font-size: 26px;
  font-weight: 750;
  color: var(--color-text-primary);
}
.icon-btn {
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-primary);
  border-radius: 999px;
}
.timeline-body {
  padding: 0 14px 96px;
}
.month-header {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 10px 4px 8px;
  font-size: 13px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-sidebar);
  background: var(--color-surface);
}
.dark .month-header {
  color: var(--color-sidebar-text-secondary);
}
.month-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 8px;
}
.empty {
  text-align: center;
  padding: 64px 16px;
}
.empty-title {
  font-size: 17px;
  font-weight: 700;
  color: var(--color-text-primary);
}
.empty-sub {
  margin-top: 4px;
  font-size: 13px;
  color: var(--color-text-muted);
}
.loading {
  text-align: center;
  padding: 16px;
  font-size: 13px;
  color: var(--color-text-muted);
}
.sentinel {
  height: 1px;
}
</style>
