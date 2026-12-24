/** The Vue-idiom hooks and the shared keyboard hooks. */
import { StrictMode, useState } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useCalendar } from './useCalendar'
import { useHotkey } from './useHotkey'
import { useModalFocus } from './useModalFocus'
import { usePagination } from './usePagination'
import { useStateRef } from './useStateRef'
import { useWatch } from './useWatch'

describe('useStateRef', () => {
  it('updates the ref synchronously', () => {
    const { result } = renderHook(() => useStateRef(1))
    act(() => {
      result.current[1]((n) => n + 1)
      expect(result.current[2].current).toBe(2)
    })
    expect(result.current[0]).toBe(2)
  })
})

describe('useWatch', () => {
  it('skips the first value, then passes new and old, even in StrictMode', () => {
    const cb = vi.fn()
    const { rerender } = renderHook(({ v }) => useWatch(v, (a, b) => void cb(a, b)), {
      initialProps: { v: 1 },
      wrapper: StrictMode,
    })
    expect(cb).not.toHaveBeenCalled()
    rerender({ v: 2 })
    expect(cb.mock.calls).toEqual([[2, 1]])
  })
})

describe('useHotkey', () => {
  const press = (init: KeyboardEventInit) =>
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })))

  it('runs the latest closure, honours enabled, and unregisters', () => {
    const seen = vi.fn()
    const { rerender, unmount } = renderHook(
      ({ n, enabled }) => useHotkey('mod+k', () => seen(n), { enabled }),
      { initialProps: { n: 1, enabled: true }, wrapper: StrictMode },
    )
    press({ key: 'k', ctrlKey: true })
    rerender({ n: 2, enabled: true })
    press({ key: 'k', ctrlKey: true })
    expect(seen.mock.calls).toEqual([[1], [2]])
    rerender({ n: 3, enabled: false })
    press({ key: 'k', ctrlKey: true })
    unmount()
    press({ key: 'k', ctrlKey: true })
    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('modal scope wins over global', () => {
    const global = vi.fn()
    const modal = vi.fn()
    renderHook(() => {
      useHotkey('escape', global)
      useHotkey('escape', modal, { scope: 'modal' })
    })
    press({ key: 'Escape' })
    expect(modal).toHaveBeenCalledTimes(1)
    expect(global).not.toHaveBeenCalled()
  })
})

describe('useModalFocus', () => {
  function Host() {
    const [open, setOpen] = useState(false)
    const modal = useModalFocus(open, () => setOpen(false))
    return (
      <>
        <button onClick={() => setOpen(true)}>open</button>
        {open && (
          <div ref={modal.container} role="dialog" tabIndex={-1} onKeyDown={modal.onKeydown}>
            <input aria-label="first" />
          </div>
        )}
      </>
    )
  }

  it('focuses the first field, closes on Esc and restores focus', () => {
    render(<Host />, { wrapper: StrictMode })
    const opener = screen.getByText('open')
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(screen.getByLabelText('first'))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})

describe('useCalendar / usePagination', () => {
  it('pages months across the year boundary on a 6×7 Monday-first grid', () => {
    const { result } = renderHook(() => useCalendar())
    act(() => {
      result.current.setYear(2026)
      result.current.setMonth(12)
    })
    expect(result.current.monthLabel).toBe('December 2026')
    expect(result.current.grid).toHaveLength(42)
    // 1 Dec 2026 is a Tuesday.
    expect(result.current.grid[1]).toEqual({
      date: 1,
      dateStr: '2026-12-01',
      isCurrentMonth: true,
    })
    act(() => result.current.nextMonth())
    expect([result.current.year, result.current.month]).toEqual([2027, 1])
    act(() => result.current.prevMonth())
    expect([result.current.year, result.current.month]).toEqual([2026, 12])
  })

  it('pages within the total', () => {
    const { result } = renderHook(() => usePagination(20))
    act(() => result.current.setTotal(45))
    act(() => {
      result.current.nextPage()
      expect(result.current.offsetRef.current).toBe(20)
    })
    expect(result.current).toMatchObject({ page: 2, totalPages: 3, hasNext: true, hasPrev: true })
    act(() => result.current.nextPage())
    act(() => result.current.nextPage())
    expect(result.current.offset).toBe(40)
  })
})
