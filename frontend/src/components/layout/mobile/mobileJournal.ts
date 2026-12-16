// Pure date + grouping helpers for the phone's journal surfaces (Today,
// Timeline, Calendar). Everything works on `YYYY-MM-DD` keys in LOCAL time —
// `toISOString()` is UTC and would show yesterday after midnight east of UTC.
import { toDateKey } from '../../../composables/useFormat'
import type { EntryListItem } from '../../../types'

/** What an entry card needs. List items carry everything; lighter
 *  projections (on-this-day, calendar) omit the snippet and media counts. */
export type CardEntry = Pick<EntryListItem, 'id' | 'entry_date' | 'title' | 'tags' | 'is_encrypted'> &
  Partial<Pick<EntryListItem, 'body_snippet' | 'media_count' | 'has_recording'>>

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a well-formed, real calendar date key (`2026-02-30` is not). */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = ISO_RE.exec(value)
  if (!m) return false
  const d = parseDateKey(value)
  return d.getMonth() + 1 === Number(m[2]) && d.getDate() === Number(m[3])
}

/** Local-midnight Date for a `YYYY-MM-DD` key. */
export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function dateToKey(date: Date): string {
  return toDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

/** Shift a date key by whole days (DST-safe: calendar math, not ms math). */
export function addDays(key: string, days: number): string {
  const d = parseDateKey(key)
  d.setDate(d.getDate() + days)
  return dateToKey(d)
}

/** Shift a {year, month} pair (1-based month) by whole months. */
export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 }
}

export interface DayLabel {
  /** Day of month, e.g. "15". */
  day: string
  /** Full weekday, e.g. "Tuesday". */
  weekday: string
  /** Short weekday, e.g. "Tue". */
  weekdayShort: string
  /** "December 2026". */
  monthYear: string
}

export function dayLabel(key: string): DayLabel {
  const d = parseDateKey(key)
  const weekday = WEEKDAYS[d.getDay()]
  return {
    day: String(d.getDate()),
    weekday,
    weekdayShort: weekday.slice(0, 3),
    monthYear: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`,
  }
}

export function monthLabel(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`
}

/** "Today" / "Yesterday" / "Tomorrow", else null. */
export function relativeDayName(key: string, today: string): string | null {
  if (key === today) return 'Today'
  if (key === addDays(today, -1)) return 'Yesterday'
  if (key === addDays(today, 1)) return 'Tomorrow'
  return null
}

/** The Monday-first week (7 keys) that contains `key`. */
export function weekOf(key: string): string[] {
  const d = parseDateKey(key)
  const offset = (d.getDay() + 6) % 7 // Mon=0 … Sun=6
  const monday = addDays(key, -offset)
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i))
}

/** Whole years between an earlier entry date and the day it is recalled on. */
export function yearsAgo(entryDate: string, onDay: string): number {
  return Number(onDay.slice(0, 4)) - Number(entryDate.slice(0, 4))
}

export interface MonthGroup<T> {
  key: string // "2026-12"
  label: string // "December 2026"
  items: T[]
}

/** Group date-sorted items into consecutive month sections, keeping order. */
export function groupByMonth<T extends { entry_date: string }>(items: readonly T[]): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = []
  for (const item of items) {
    const key = item.entry_date.slice(0, 7)
    let group = groups[groups.length - 1]
    if (!group || group.key !== key) {
      const [y, m] = key.split('-').map(Number)
      group = { key, label: monthLabel(y, m), items: [] }
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

/** Display title for an entry row: explicit title, else the snippet's first line. */
export function entryHeadline(title: string | null, snippet = ''): string {
  const t = title?.replace(/\\n/g, ' ').trim()
  if (t) return t
  const first = snippet.split('\n').find((line) => line.trim())
  return first ? first.replace(/^#+\s*/, '').trim() : 'Untitled entry'
}

/** Horizontal swipe intent from a touch delta: -1 (next), 1 (previous), 0. */
export function swipeDirection(dx: number, dy: number, threshold = 60): -1 | 0 | 1 {
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.5) return 0
  return dx < 0 ? -1 : 1
}
