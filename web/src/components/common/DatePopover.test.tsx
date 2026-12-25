import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { todayIsoKey } from '../../composables/useFormat'
import DatePopover from './DatePopover'

const day = (iso: string) => screen.queryByRole('button', { name: iso })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('DatePopover', () => {
  it('opens on the given month (Monday-first) and reports the picked day', () => {
    const onUpdate = vi.fn()
    const onClose = vi.fn()
    render(
      <DatePopover modelValue="2026-12-16" onUpdateModelValue={onUpdate} onClose={onClose} />,
    )
    // Dec 2026 starts on a Tuesday → one leading blank before the 1st.
    const first = day('2026-12-01')!
    // Grid children: 7 weekday headings, then cells. Tuesday = index 1.
    const grid = first.parentElement!
    const idx = Array.from(grid.children).indexOf(first)
    expect(grid.children[1].textContent).toBe('Tu')
    expect((idx - 7) % 7).toBe(1)
    expect(day('2026-12-16')!.getAttribute('aria-pressed')).toBe('true')
    click('2026-12-03')
    expect(onUpdate).toHaveBeenCalledWith('2026-12-03')
    expect(onClose).toHaveBeenCalled()
  })

  it('navigates months across the year boundary', () => {
    render(<DatePopover modelValue="2026-12-16" />)
    click('Next month')
    expect(day('2027-01-31')).toBeTruthy()
    click('Previous month')
    click('Previous month')
    expect(day('2026-11-30')).toBeTruthy()
  })

  it('follows the selection when the date changes from outside', () => {
    const { rerender } = render(<DatePopover modelValue="2026-12-16" />)
    rerender(<DatePopover modelValue="2025-03-04" />)
    expect(day('2025-03-04')).toBeTruthy()
  })

  it('Today picks today', () => {
    const onUpdate = vi.fn()
    render(<DatePopover modelValue="2020-01-01" onUpdateModelValue={onUpdate} />)
    click('Today')
    expect(onUpdate).toHaveBeenCalledWith(todayIsoKey())
  })
})
