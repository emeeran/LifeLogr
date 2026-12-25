import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import StateBanner from './StateBanner'

/**
 * StateBanner — exactly one of loading / error / empty renders (error wins),
 * each with the right aria semantics: failures are announced (role="alert"),
 * loading is polite (role="status" + aria-live), empties are plain text.
 */
describe('StateBanner states', () => {
  it('renders nothing when no state is given', () => {
    expect(render(<StateBanner />).container.innerHTML).toBe('')
  })

  it('renders the loading state with a spinner and polite aria', () => {
    const { container } = render(<StateBanner loading="Loading…" />)
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Loading…')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.className).toContain('text-text-muted')
    expect(container.querySelector('svg.animate-spin')).toBeTruthy()
  })

  it('renders the error state as an alert in danger colour', () => {
    render(<StateBanner error="Failed to load" />)
    expect(screen.getByRole('alert').textContent).toBe('Failed to load')
    expect(screen.getByRole('alert').className).toContain('text-danger')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders the empty state as plain muted text', () => {
    const { container } = render(<StateBanner empty="No entries yet." />)
    expect(container.textContent).toBe('No entries yet.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(container.querySelector('div.text-center')?.className).toContain('text-text-muted')
  })

  it('gives precedence to error, then loading, then empty', () => {
    const { container, rerender } = render(
      <StateBanner error="boom" loading="Loading…" empty="empty" />,
    )
    expect(container.textContent).toBe('boom')
    rerender(<StateBanner loading="Loading…" empty="empty" />)
    expect(container.textContent).toBe('Loading…')
  })

  it('appends per-state slot content beneath the message', () => {
    render(<StateBanner empty="Nothing here" emptySlot={<button>Retry</button>} />)
    expect(screen.getByRole('button').textContent).toBe('Retry')
  })
})
