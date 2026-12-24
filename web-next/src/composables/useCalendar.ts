import { useCallback, useMemo } from 'react'
import { toDateKey } from './useFormat'
import { useStateRef } from './useStateRef'

export interface CalendarDay {
  date: number
  dateStr: string
  isCurrentMonth: boolean
}

const MONTH_NAMES = [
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
const DAY_NAMES = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

/** The 6×7 Monday-first grid around a month (1-based). */
export function buildMonthGrid(year: number, month: number): CalendarDay[] {
  const firstDay = new Date(year, month - 1, 1).getDay() // 0=Sun
  const startWeekday = firstDay === 0 ? 6 : firstDay - 1 // convert to Mo=0
  const daysInMonth = new Date(year, month, 0).getDate()
  const daysInPrevMonth = new Date(year, month - 1, 0).getDate()
  const days: CalendarDay[] = []

  // Previous month's trailing days
  for (let i = startWeekday - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i
    const m = month === 1 ? 12 : month - 1
    const y = month === 1 ? year - 1 : year
    days.push({ date: d, dateStr: toDateKey(y, m, d), isCurrentMonth: false })
  }
  // Current month
  for (let d = 1; d <= daysInMonth; d++) {
    days.push({ date: d, dateStr: toDateKey(year, month, d), isCurrentMonth: true })
  }
  // Next month's leading days
  const remaining = 42 - days.length // 6 rows x 7 cols
  for (let d = 1; d <= remaining; d++) {
    const m = month === 12 ? 1 : month + 1
    const y = month === 12 ? year + 1 : year
    days.push({ date: d, dateStr: toDateKey(y, m, d), isCurrentMonth: false })
  }
  return days
}

export function useCalendar() {
  const [year, setYear, yearRef] = useStateRef(() => new Date().getFullYear())
  const [month, setMonth, monthRef] = useStateRef(() => new Date().getMonth() + 1) // 1-based

  const grid = useMemo(() => buildMonthGrid(year, month), [year, month])

  const prevMonth = useCallback(() => {
    if (monthRef.current === 1) {
      setMonth(12)
      setYear((y) => y - 1)
    } else setMonth((m) => m - 1)
  }, [monthRef, setMonth, setYear])

  const nextMonth = useCallback(() => {
    if (monthRef.current === 12) {
      setMonth(1)
      setYear((y) => y + 1)
    } else setMonth((m) => m + 1)
  }, [monthRef, setMonth, setYear])

  const goToday = useCallback(() => {
    const now = new Date()
    setYear(now.getFullYear())
    setMonth(now.getMonth() + 1)
  }, [setMonth, setYear])

  return {
    year,
    setYear,
    yearRef,
    /** 1-based. */
    month,
    setMonth,
    monthRef,
    grid,
    dayNames: DAY_NAMES,
    monthLabel: `${MONTH_NAMES[month - 1]} ${year}`,
    prevMonth,
    nextMonth,
    goToday,
  }
}
