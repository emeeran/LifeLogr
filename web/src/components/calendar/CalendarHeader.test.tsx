import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import CalendarHeader from './CalendarHeader'

describe('CalendarHeader write button', () => {
  it('reads "Write today" with no entry yet and emits write', () => {
    const onWrite = vi.fn()
    render(<CalendarHeader label="December 2026" onWrite={onWrite} />)
    fireEvent.click(screen.getByRole('button', { name: 'Write today' }))
    expect(onWrite).toHaveBeenCalledTimes(1)
  })
  it('reads "Continue today" when today already has an entry', () => {
    const { container } = render(<CalendarHeader label="December 2026" todayHasEntry />)
    expect(container.textContent).toContain('Continue today')
  })
})
