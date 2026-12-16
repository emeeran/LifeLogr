<script setup lang="ts">
// The phone's month calendar: days with entries are filled (with the day's
// first photo when it has one), today is ringed, and the picked day's
// entries list below the grid. Swipe the grid sideways to change month.
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight, ChevronRight as Open, PenLine } from 'lucide-vue-next'
import { useUiStore } from '../../../stores/ui'
import { useCalendar } from '../../../composables/useCalendar'
import { todayIsoKey } from '../../../composables/useFormat'
import StateBanner from '../../common/StateBanner.vue'
import MobileEntryCard from './MobileEntryCard.vue'
import { useJournalData } from './useJournalData'
import { addMonths, dayLabel, swipeDirection } from './mobileJournal'

const router = useRouter()
const ui = useUiStore()
const cal = useCalendar()
const journal = useJournalData()

const today = todayIsoKey()
const selected = ref(today)

watch(
  () => [cal.year.value, cal.month.value] as const,
  ([y, m]) => void journal.ensureMonth(y, m),
  { immediate: true },
)

const slot = computed(() => journal.monthSlot(cal.year.value, cal.month.value))
const monthItems = computed(() => slot.value?.items ?? [])
watch(monthItems, (list) => journal.loadThumbs(list), { immediate: true })

const countByDay = computed(() => {
  const map = new Map<string, number>()
  for (const e of monthItems.value) map.set(e.entry_date, (map.get(e.entry_date) ?? 0) + 1)
  return map
})

/** First photo thumbnail per day, for the cell background. */
const photoByDay = computed(() => {
  const map = new Map<string, string>()
  for (const e of monthItems.value) {
    if (map.has(e.entry_date)) continue
    const t = journal.thumbOf(e.id)
    if (t) map.set(e.entry_date, t)
  }
  return map
})

const selectedEntries = computed(() => journal.entriesOn(selected.value))
const selectedLabel = computed(() => dayLabel(selected.value))

function shiftMonth(delta: number) {
  const next = addMonths(cal.year.value, cal.month.value, delta)
  cal.year.value = next.year
  cal.month.value = next.month
}

function goToday() {
  cal.goToday()
  selected.value = today
}

function pick(key: string, inMonth: boolean) {
  if (!inMonth) {
    const [y, m] = key.split('-').map(Number)
    cal.year.value = y
    cal.month.value = m
  }
  selected.value = key
}

function openDay() {
  void router.push({ name: 'today', query: selected.value === today ? {} : { date: selected.value } })
}

let startX = 0
let startY = 0
function onTouchStart(e: TouchEvent) {
  startX = e.touches[0].clientX
  startY = e.touches[0].clientY
}
function onTouchEnd(e: TouchEvent) {
  const t = e.changedTouches[0]
  const dir = swipeDirection(t.clientX - startX, t.clientY - startY)
  if (dir !== 0) shiftMonth(-dir)
}
</script>

<template>
  <div class="calendar-view">
    <header class="page-header">
      <button class="icon-btn" aria-label="Previous month" @click="shiftMonth(-1)">
        <ChevronLeft :size="22" />
      </button>
      <div class="month-title">
        <h1>{{ cal.monthLabel.value }}</h1>
        <p class="month-count">
          {{ monthItems.length }} {{ monthItems.length === 1 ? 'entry' : 'entries' }}
        </p>
      </div>
      <button class="icon-btn" aria-label="Next month" @click="shiftMonth(1)">
        <ChevronRight :size="22" />
      </button>
    </header>
    <div class="toolbar">
      <button class="today-chip" @click="goToday">Today</button>
    </div>

    <StateBanner v-if="slot?.error" :error="`Couldn't load this month: ${slot.error}`" />

    <div class="grid-card" @touchstart.passive="onTouchStart" @touchend="onTouchEnd">
      <div class="weekdays">
        <span v-for="d in cal.dayNames" :key="d">{{ d.charAt(0) }}</span>
      </div>
      <div class="days">
        <button
          v-for="day in cal.grid.value"
          :key="day.dateStr"
          class="day"
          :class="{
            outside: !day.isCurrentMonth,
            has: day.isCurrentMonth && countByDay.has(day.dateStr),
            photo: day.isCurrentMonth && photoByDay.has(day.dateStr),
            today: day.dateStr === today,
            selected: day.dateStr === selected,
          }"
          :style="day.isCurrentMonth && photoByDay.has(day.dateStr) ? { backgroundImage: `url(${photoByDay.get(day.dateStr)})` } : undefined"
          :aria-label="`${dayLabel(day.dateStr).weekday} ${day.date}${countByDay.get(day.dateStr) ? `, ${countByDay.get(day.dateStr)} entries` : ''}`"
          :aria-pressed="day.dateStr === selected"
          @click="pick(day.dateStr, day.isCurrentMonth)"
        >
          <span class="num">{{ day.date }}</span>
        </button>
      </div>
    </div>

    <section class="day-section">
      <div class="day-section-header">
        <h2>{{ selectedLabel.weekday }}, {{ selectedLabel.day }} {{ selectedLabel.monthYear }}</h2>
        <button class="open-day" @click="openDay">Open day <Open :size="15" /></button>
      </div>
      <MobileEntryCard
        v-for="e in selectedEntries"
        :key="e.id"
        :entry="e"
        :thumb="journal.thumbOf(e.id)"
        @open="journal.openEntry"
      />
      <button v-if="!selectedEntries.length && !slot?.loading" class="write-row" @click="ui.requestNewEntry(selected)">
        <PenLine :size="18" /> Write about this day
      </button>
    </section>
  </div>
</template>

<style scoped>
.calendar-view {
  min-height: 100%;
  padding-bottom: 96px;
  background: var(--color-surface);
  color: var(--color-text-primary);
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 8px 0;
}
.month-title {
  text-align: center;
}
.month-title h1 {
  font-size: 22px;
  font-weight: 750;
}
.month-count {
  font-size: 12px;
  color: var(--color-text-muted);
}
.icon-btn {
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
}
.toolbar {
  display: flex;
  justify-content: center;
  padding: 4px 0 10px;
}
.today-chip {
  padding: 4px 14px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  color: var(--color-sidebar);
  background: color-mix(in srgb, var(--color-sidebar) 14%, transparent);
}
.dark .today-chip {
  color: var(--color-sidebar-text-secondary);
  background: color-mix(in srgb, var(--color-sidebar) 40%, transparent);
}
.grid-card {
  margin: 0 12px;
  padding: 10px 8px 12px;
  border-radius: 20px;
  background: var(--color-editor);
  border: 1px solid var(--color-border);
}
.weekdays,
.days {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
}
.weekdays span {
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  color: var(--color-text-muted);
  padding-bottom: 6px;
}
.days {
  row-gap: 6px;
}
.day {
  justify-self: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 600;
  background-size: cover;
  background-position: center;
  position: relative;
}
.day.outside {
  color: var(--color-text-muted);
  opacity: 0.4;
}
.day.has {
  background-color: var(--color-sidebar);
  color: #fff;
}
.day.photo .num {
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
  color: #fff;
}
.day.today {
  box-shadow: inset 0 0 0 2px var(--color-sidebar);
}
.dark .day.today {
  box-shadow: inset 0 0 0 2px var(--color-sidebar-text-muted);
}
.day.selected {
  outline: 2px solid var(--color-text-primary);
  outline-offset: 2px;
}
.day-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 14px 0;
}
.day-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.day-section-header h2 {
  font-size: 15px;
  font-weight: 700;
}
.open-day {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-sidebar);
  min-height: 44px;
}
.dark .open-day {
  color: var(--color-sidebar-text-secondary);
}
.write-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  border: 2px dashed var(--color-border);
  border-radius: 16px;
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-muted);
}
</style>
