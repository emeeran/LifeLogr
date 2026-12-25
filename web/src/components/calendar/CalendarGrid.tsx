import { useEffect, useMemo, useRef, useState } from 'react'
import { Tag, X } from 'lucide-react'
import { entriesApi } from '../../api/entries'
import { useCalendar } from '../../composables/useCalendar'
import { todayIsoKey } from '../../composables/useFormat'
import { useMounted } from '../../composables/useMounted'
import { useWatch } from '../../composables/useWatch'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import type { CalendarEntryResponse } from '../../types'
import { cx } from '../../utils/cx'
import GoToDateModal from '../common/GoToDateModal'
import StateBanner from '../common/StateBanner'
import CalendarCell from './CalendarCell'
import CalendarHeader from './CalendarHeader'

const NO_ENTRIES: CalendarEntryResponse[] = []

/** Day-cell titles come from the body's first line and can carry the literal
 *  two-character `\n` sequence (AI output, pasted JSON, imports). CalendarCell
 *  renders `title` verbatim, so normalize here, at the grid's view model. */
function plainTitle(title: string | null): string | null {
  return title === null ? null : title.replace(/\\n/g, ' ')
}

export default function CalendarGrid() {
  const cal = useCalendar()
  const { year, month } = cal
  const calendarEntries = useEntriesStore((s) => s.calendarEntries)
  const error = useEntriesStore((s) => s.error)
  const lastUpdated = useEntriesStore((s) => s.lastUpdated)
  const tags = useTagsStore((s) => s.tags)
  const [filterTagId, setFilterTagId] = useState<number | null>(null)
  const [showTagMenu, setShowTagMenu] = useState(false)
  const tagMenuRoot = useRef<HTMLDivElement>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [showGoToDate, setShowGoToDate] = useState(false)

  const activeTagName = tags.find((t) => t.id === filterTagId)?.name ?? null
  const todayStr = todayIsoKey()

  // Tag-filter dropdown dismissal — the usual popover pattern: outside clicks
  // and Escape close it. The panel's own stopPropagation only stops bubbling.
  useEffect(() => {
    if (!showTagMenu) return
    const onPointer = (e: Event) => {
      if (e.target instanceof Node && tagMenuRoot.current?.contains(e.target)) return
      setShowTagMenu(false)
    }
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setShowTagMenu(false)
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKeydown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKeydown, true)
    }
  }, [showTagMenu])

  const entryMap = useMemo(() => {
    const map: Record<string, CalendarEntryResponse[]> = {}
    for (const e of calendarEntries) {
      if (filterTagId !== null && !e.tags.some((t) => t.id === filterTagId)) continue
      ;(map[e.entry_date] ??= []).push({ ...e, title: plainTitle(e.title) })
    }
    return map
  }, [calendarEntries, filterTagId])

  // "Write today" / "Continue today". Today's entry is looked up on its own
  // (not from the shared month list, which belongs to whatever month the grid
  // shows and can be stale or superseded mid-request), so the label is right on
  // any month and the button never starts a duplicate of an existing entry.
  const [todayEntryId, setTodayEntryId] = useState<number | null>(null)
  /** Latest entry id for today, null if none, undefined if the lookup failed. */
  async function lookupToday(): Promise<number | null | undefined> {
    const today = todayIsoKey()
    const [y, m] = today.split('-').map(Number)
    try {
      const ids = (await entriesApi.calendarMonth(y, m))
        .filter((e) => e.entry_date === today)
        .map((e) => e.id)
      const latest = ids.length ? Math.max(...ids) : null
      setTodayEntryId(latest)
      return latest
    } catch (e: unknown) {
      console.warn('[CalendarGrid] today lookup failed:', e)
      return undefined
    }
  }
  async function writeToday() {
    const today = todayIsoKey()
    cal.goToday()
    const id = await lookupToday()
    if (id === undefined) {
      // Unknown is not "none": starting a draft could duplicate today's entry.
      useToastStore.getState().error("Couldn't check today's entries — try again.")
      return
    }
    setSelectedDate(today)
    const { requestEdit, requestNewEntry } = useUiStore.getState()
    if (id !== null) requestEdit(id)
    else requestNewEntry(today)
  }

  function loadMonth() {
    void useEntriesStore
      .getState()
      .fetchCalendarMonth(cal.yearRef.current, cal.monthRef.current)
    // Same cadence (mount, month change, debounced after saves) keeps the
    // Write/Continue today label current.
    void lookupToday()
  }

  useMounted(() => {
    void useTagsStore.getState().fetchTree()
    loadMonth()
  })
  useWatch(`${year}-${month}`, loadMonth)
  // `lastUpdated` bumps on EVERY save / upload / editor close — refetching the
  // month on each one is a needless round-trip storm. Debounce it.
  useWatch(lastUpdated, () => {
    const timer = setTimeout(loadMonth, 800)
    return () => clearTimeout(timer)
  })

  function openEntry(entryId: number) {
    setSelectedDate(null) // entry selected, not date
    useUiStore.getState().requestEdit(entryId)
  }

  function openNewEntry(dateStr: string) {
    setSelectedDate(dateStr)
    useUiStore.getState().requestNewEntry(dateStr)
  }

  // Go-to-Date both navigates the grid AND opens the picked date — same
  // resolution as clicking a cell: its entry, the picker if several, or a
  // new-entry editor if none.
  async function onGoToDate(dateStr: string) {
    const [y, m] = dateStr.split('-').map(Number)
    cal.setYear(y)
    cal.setMonth(m)
    // Asked for directly, not read from the shared month list: moving the grid
    // starts its own fetch of that list, and whichever request loses the race
    // leaves it stale, which would look like "no entry on that day".
    let dayEntries: CalendarEntryResponse[]
    try {
      dayEntries = (await entriesApi.calendarMonth(y, m)).filter((e) => e.entry_date === dateStr)
    } catch (e: unknown) {
      console.warn('[CalendarGrid] go-to-date lookup failed:', e)
      // Unknown is not "none": starting a draft could duplicate that day's entry.
      useToastStore.getState().error("Couldn't check that day's entries — try again.")
      return
    }
    if (dayEntries.length === 1) {
      useUiStore.getState().requestEdit(dayEntries[0].id)
    } else if (dayEntries.length > 1) {
      // Multi-entry date: highlight it and let the user click once to get the
      // picker (the cell knows the entries for that date).
      setSelectedDate(dateStr)
    } else {
      useUiStore.getState().requestNewEntry(dateStr)
    }
  }

  function pickFilter(id: number | null) {
    setFilterTagId(id)
    setShowTagMenu(false)
  }

  return (
    <div className="flex flex-col h-full">
      <CalendarHeader
        label={cal.monthLabel}
        todayHasEntry={todayEntryId !== null}
        onPrev={cal.prevMonth}
        onNext={cal.nextMonth}
        onToday={cal.goToday}
        onGoto={() => setShowGoToDate(true)}
        onWrite={() => void writeToday()}
      />

      {/* Tag filter */}
      {tags.length > 0 && (
        <div
          ref={tagMenuRoot}
          className="px-3 py-1 flex items-center gap-1.5 border-b border-border/50 relative"
        >
          <button
            className={cx(
              'flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors',
              filterTagId !== null
                ? 'bg-accent text-white'
                : 'bg-surface-hover text-text-secondary hover:text-text-primary',
            )}
            onClick={() => setShowTagMenu((open) => !open)}
          >
            <Tag size={11} />
            {activeTagName ? <span>#{activeTagName}</span> : <span>Tags</span>}
          </button>
          {filterTagId !== null && (
            <button
              className="text-text-muted hover:text-text-primary cursor-pointer"
              title="Clear filter"
              onClick={() => setFilterTagId(null)}
            >
              <X size={12} />
            </button>
          )}

          {/* Tag dropdown list */}
          {showTagMenu && (
            <div
              className="absolute top-full left-3 mt-1 bg-surface border border-border rounded-lg shadow-xl py-1 min-w-[140px] max-h-[200px] overflow-y-auto z-50"
              onClick={(e) => e.stopPropagation()}
            >
              {tags.map((tag) => (
                <button
                  key={tag.id}
                  className={cx(
                    'w-full text-left px-3 py-1 text-[11px] cursor-pointer transition-colors',
                    filterTagId === tag.id
                      ? 'bg-accent/15 text-accent'
                      : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
                  )}
                  onClick={() => pickFilter(tag.id)}
                >
                  #{tag.name}
                </button>
              ))}
              <div className="border-t border-border my-0.5" />
              <button
                className="w-full text-left px-3 py-1 text-[11px] text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                onClick={() => pickFilter(null)}
              >
                Show all
              </button>
            </div>
          )}
        </div>
      )}

      <div className="flex-1 p-3 overflow-auto">
        {/* A failed month fetch must never read as "no entries this month". */}
        {error && <StateBanner error={`Couldn't load this month: ${error}`} />}
        {/* Day name headers */}
        <div className="grid grid-cols-7 mb-0.5">
          {cal.dayNames.map((d) => (
            <div key={d} className="text-center text-[11px] font-semibold text-text-muted py-1">
              {d}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-px">
          {cal.grid.map((day) => (
            <CalendarCell
              key={day.dateStr}
              date={day.date}
              dateStr={day.dateStr}
              isCurrentMonth={day.isCurrentMonth}
              entries={entryMap[day.dateStr] ?? NO_ENTRIES}
              isToday={day.dateStr === todayStr}
              isSelected={day.dateStr === selectedDate}
              onSelectDate={setSelectedDate}
              onOpenEntry={openEntry}
              onOpenNewEntry={openNewEntry}
            />
          ))}
        </div>
      </div>

      <GoToDateModal
        modelValue={showGoToDate}
        onUpdateModelValue={setShowGoToDate}
        onSelect={(iso) => void onGoToDate(iso)}
      />
    </div>
  )
}
