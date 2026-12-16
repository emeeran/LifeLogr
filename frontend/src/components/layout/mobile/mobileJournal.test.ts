import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  dayLabel,
  entryHeadline,
  groupByMonth,
  isDateKey,
  relativeDayName,
  swipeDirection,
  weekOf,
  yearsAgo,
} from './mobileJournal'

describe('mobileJournal date helpers', () => {
  it('validates real calendar date keys only', () => {
    expect(isDateKey('2026-12-15')).toBe(true)
    expect(isDateKey('2024-02-29')).toBe(true)
    expect(isDateKey('2026-02-30')).toBe(false)
    expect(isDateKey('2026-12-5')).toBe(false)
    expect(isDateKey(['2026-12-15'])).toBe(false)
    expect(isDateKey(undefined)).toBe(false)
  })

  it('shifts days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30') // EU DST switch
  })

  it('shifts months across year boundaries', () => {
    expect(addMonths(2026, 12, 1)).toEqual({ year: 2027, month: 1 })
    expect(addMonths(2026, 1, -1)).toEqual({ year: 2025, month: 12 })
    expect(addMonths(2026, 6, -18)).toEqual({ year: 2024, month: 12 })
  })

  it('labels a day', () => {
    expect(dayLabel('2026-12-15')).toEqual({
      day: '15',
      weekday: 'Tuesday',
      weekdayShort: 'Tue',
      monthYear: 'December 2026',
    })
  })

  it('names today, yesterday and tomorrow', () => {
    expect(relativeDayName('2026-12-15', '2026-12-15')).toBe('Today')
    expect(relativeDayName('2026-12-14', '2026-12-15')).toBe('Yesterday')
    expect(relativeDayName('2026-12-16', '2026-12-15')).toBe('Tomorrow')
    expect(relativeDayName('2026-12-10', '2026-12-15')).toBeNull()
  })

  it('builds the Monday-first week around a day', () => {
    expect(weekOf('2026-12-15')).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ])
    // A Sunday belongs to the week that started the Monday before.
    expect(weekOf('2026-12-20')[0]).toBe('2026-12-14')
    // Weeks straddle months.
    expect(weekOf('2027-01-01')[0]).toBe('2026-12-28')
  })

  it('counts years for On this day', () => {
    expect(yearsAgo('2023-12-15', '2026-12-15')).toBe(3)
  })
})

describe('groupByMonth', () => {
  it('keeps order and starts a section per month', () => {
    const groups = groupByMonth([
      { id: 1, entry_date: '2026-12-15' },
      { id: 2, entry_date: '2026-12-02' },
      { id: 3, entry_date: '2026-11-30' },
    ])
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['December 2026', [1, 2]],
      ['November 2026', [3]],
    ])
  })

  it('returns no sections for no entries', () => {
    expect(groupByMonth([])).toEqual([])
  })
})

describe('entryHeadline', () => {
  it('prefers the title and normalizes literal \\n', () => {
    expect(entryHeadline('Trip\\nday', 'body')).toBe('Trip day')
  })
  it('falls back to the first non-empty snippet line without heading marks', () => {
    expect(entryHeadline(null, '\n## Morning run\nfelt good')).toBe('Morning run')
  })
  it('has a placeholder for empty entries', () => {
    expect(entryHeadline('  ', '')).toBe('Untitled entry')
  })
})

describe('swipeDirection', () => {
  it('reads a clear horizontal swipe', () => {
    expect(swipeDirection(-120, 10)).toBe(-1)
    expect(swipeDirection(120, -5)).toBe(1)
  })
  it('ignores short or mostly vertical gestures', () => {
    expect(swipeDirection(-30, 0)).toBe(0)
    expect(swipeDirection(-90, 80)).toBe(0)
  })
})
