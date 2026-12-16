<script setup lang="ts">
// The phone's home: one day at a time. A branded date header with a week
// strip, the day's entries as cards, a "write about your day" prompt when the
// day is empty, and "On this day" memories from earlier years. Swipe the
// page sideways to move a day; swipe the week strip to move a week.
// The viewed day lives in the URL (`/today?date=YYYY-MM-DD`) so the Calendar
// can deep-link here and Back returns to the same day.
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight, PenLine, Search, History } from 'lucide-vue-next'
import { useUiStore } from '../../../stores/ui'
import { entriesApi } from '../../../api/entries'
import { todayIsoKey } from '../../../composables/useFormat'
import type { CalendarEntryResponse } from '../../../types'
import StateBanner from '../../common/StateBanner.vue'
import MobileEntryCard from './MobileEntryCard.vue'
import { useJournalData } from './useJournalData'
import {
  addDays,
  dayLabel,
  isDateKey,
  relativeDayName,
  swipeDirection,
  weekOf,
  yearsAgo,
} from './mobileJournal'

const route = useRoute()
const router = useRouter()
const ui = useUiStore()
const journal = useJournalData()

const today = ref(todayIsoKey())
const date = computed(() => (isDateKey(route.query.date) ? route.query.date : today.value))
const label = computed(() => dayLabel(date.value))
const relative = computed(() => relativeDayName(date.value, today.value))
const week = computed(() => weekOf(date.value))

function goTo(key: string) {
  today.value = todayIsoKey() // the app may have stayed open past midnight
  void router.replace({ name: 'today', query: key === today.value ? {} : { date: key } })
}

// Load every month the visible week touches (a week can straddle two).
const months = computed(() => [...new Set(week.value.map((d) => d.slice(0, 7)))])
watch(
  months,
  (keys) => {
    for (const k of keys) {
      const [y, m] = k.split('-').map(Number)
      void journal.ensureMonth(y, m)
    }
  },
  { immediate: true },
)

const slot = computed(() => {
  const [y, m] = date.value.split('-').map(Number)
  return journal.monthSlot(y, m)
})
const dayEntries = computed(() => journal.entriesOn(date.value))
watch(dayEntries, (list) => journal.loadThumbs(list), { immediate: true })

function hasEntries(key: string): boolean {
  return journal.entriesOn(key).length > 0
}

// ── On this day (only meaningful for the real today) ──
const memories = ref<CalendarEntryResponse[]>([])
watch(
  () => date.value === today.value,
  async (isToday) => {
    if (!isToday) return
    try {
      const all = await entriesApi.onThisDay()
      memories.value = all
        .filter((e) => e.entry_date < today.value)
        .sort((a, b) => b.entry_date.localeCompare(a.entry_date))
    } catch (e: unknown) {
      console.warn('[today] on-this-day lookup failed:', e)
      memories.value = []
    }
  },
  { immediate: true },
)
const showMemories = computed(() => date.value === today.value && memories.value.length > 0)

function memoryCaption(entryDate: string): string {
  const n = yearsAgo(entryDate, today.value)
  return n === 1 ? '1 year ago' : `${n} years ago`
}

function write() {
  ui.requestNewEntry(date.value)
}

// ── Swipe navigation ──
let startX = 0
let startY = 0
function onTouchStart(e: TouchEvent) {
  startX = e.touches[0].clientX
  startY = e.touches[0].clientY
}
function onTouchEnd(e: TouchEvent, stepDays: number) {
  const t = e.changedTouches[0]
  const dir = swipeDirection(t.clientX - startX, t.clientY - startY)
  if (dir !== 0) goTo(addDays(date.value, -dir * stepDays))
}
</script>

<template>
  <div class="today-view" @touchstart.passive="onTouchStart" @touchend="onTouchEnd($event, 1)">
    <header class="day-header">
      <div class="header-row">
        <span class="brand"><img src="/logo.png" alt="" class="brand-mark" />LifeLogr</span>
        <div class="header-actions">
          <button v-if="date !== today" class="today-chip" @click="goTo(today)">Today</button>
          <button class="icon-btn" aria-label="Search" @click="ui.openSearchPalette()">
            <Search :size="20" />
          </button>
        </div>
      </div>

      <div class="date-row">
        <button class="icon-btn" aria-label="Previous day" @click="goTo(addDays(date, -1))">
          <ChevronLeft :size="22" />
        </button>
        <div class="big-date">
          <span class="big-day">{{ label.day }}</span>
          <span class="date-text">
            <span class="weekday">{{ relative ?? label.weekday }}</span>
            <span class="month-year">{{ relative ? `${label.weekday}, ` : '' }}{{ label.monthYear }}</span>
          </span>
        </div>
        <button class="icon-btn" aria-label="Next day" @click="goTo(addDays(date, 1))">
          <ChevronRight :size="22" />
        </button>
      </div>

      <div
        class="week-strip"
        role="tablist"
        aria-label="Week"
        @touchstart.passive.stop="onTouchStart"
        @touchend.stop="onTouchEnd($event, 7)"
      >
        <button
          v-for="d in week"
          :key="d"
          role="tab"
          class="week-day"
          :class="{ selected: d === date, today: d === today }"
          :aria-selected="d === date"
          :aria-label="`${dayLabel(d).weekday} ${dayLabel(d).day}`"
          @click="goTo(d)"
        >
          <span class="wd">{{ dayLabel(d).weekdayShort.charAt(0) }}</span>
          <span class="dn">{{ dayLabel(d).day }}</span>
          <span class="dot" :class="{ on: hasEntries(d) }" />
        </button>
      </div>
    </header>

    <section class="day-body">
      <StateBanner v-if="slot?.error" :error="`Couldn't load this day: ${slot.error}`" />

      <template v-if="dayEntries.length">
        <MobileEntryCard
          v-for="e in dayEntries"
          :key="e.id"
          :entry="e"
          :thumb="journal.thumbOf(e.id)"
          @open="journal.openEntry"
        />
      </template>
      <button v-else-if="!slot?.loading" class="write-prompt" @click="write">
        <PenLine :size="26" />
        <span class="prompt-title">{{ date === today ? 'How was your day?' : 'Nothing written on this day' }}</span>
        <span class="prompt-sub">Tap to start writing</span>
      </button>

      <template v-if="showMemories">
        <h2 class="section-title"><History :size="15" /> On this day</h2>
        <MobileEntryCard
          v-for="m in memories"
          :key="m.id"
          :entry="m"
          :caption="memoryCaption(m.entry_date)"
          @open="journal.openEntry"
        />
      </template>
    </section>
  </div>
</template>

<style scoped>
.today-view {
  min-height: 100%;
  background: var(--color-surface);
}
.day-header {
  background: var(--color-sidebar);
  color: var(--color-sidebar-text);
  padding: 8px 12px 14px;
  border-radius: 0 0 24px 24px;
}
.header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.02em;
  opacity: 0.9;
}
.brand-mark {
  width: 20px;
  height: 20px;
  filter: brightness(0) invert(1);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.today-chip {
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  background: rgba(255, 255, 255, 0.18);
  color: inherit;
}
.icon-btn {
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: inherit;
  border-radius: 999px;
}
.icon-btn:active {
  background: var(--color-sidebar-hover);
}
.date-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 2px;
}
.big-date {
  display: flex;
  align-items: center;
  gap: 12px;
}
.big-day {
  font-size: 56px;
  font-weight: 750;
  line-height: 1;
  letter-spacing: -0.02em;
}
.date-text {
  display: flex;
  flex-direction: column;
}
.weekday {
  font-size: 20px;
  font-weight: 700;
}
.month-year {
  font-size: 13px;
  color: var(--color-sidebar-text-secondary);
}
.week-strip {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
  margin-top: 12px;
}
.week-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 6px 0 5px;
  border-radius: 14px;
  color: var(--color-sidebar-text-secondary);
}
.week-day .wd {
  font-size: 11px;
  font-weight: 600;
}
.week-day .dn {
  font-size: 16px;
  font-weight: 700;
  color: var(--color-sidebar-text);
}
.week-day.today .dn {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.week-day.selected {
  background: var(--color-sidebar-text);
  color: var(--color-sidebar);
}
.week-day.selected .dn {
  color: var(--color-sidebar);
}
.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: transparent;
}
.dot.on {
  background: currentColor;
}
.day-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 14px 96px; /* clear the compose FAB */
}
.write-prompt {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 36px 16px;
  border: 2px dashed var(--color-border);
  border-radius: 20px;
  color: var(--color-text-muted);
}
.write-prompt:active {
  background: var(--color-surface-hover);
}
.prompt-title {
  font-size: 17px;
  font-weight: 700;
  color: var(--color-text-primary);
}
.prompt-sub {
  font-size: 13px;
}
.section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  font-size: 13px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-text-muted);
}
</style>
