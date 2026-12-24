import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../../stores/toast'
import { live, resetStores } from '../../test/stores'
import ToasterHost from './ToasterHost'

/**
 * ToasterHost — the single app-wide surface for failures and confirmations
 * (mounted once in App.tsx, fed by the toast store). This pins the
 * store → DOM contract: one node per toast, the right severity styling, a
 * live-region announcement for screen readers, and a working dismiss button.
 */
const toast = live(useToastStore)

beforeEach(() => {
  vi.useFakeTimers()
  resetStores(useToastStore)
})
afterEach(() => {
  vi.useRealTimers()
})

function mountWith(push: () => void) {
  render(<ToasterHost />)
  act(push)
  return Array.from(screen.getByRole('status').children)
}

describe('ToasterHost', () => {
  it('renders nothing but the polite live region when the queue is empty', () => {
    expect(mountWith(() => {})).toHaveLength(0)
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite')
  })

  it('styles each severity distinctly, one node per toast', () => {
    const nodes = mountWith(() => {
      toast.error('bad')
      toast.success('good')
      toast.info('fyi')
    })
    expect(nodes.map((n) => n.textContent)).toEqual(['bad', 'good', 'fyi'])
    expect(nodes[0].className).toContain('bg-red-900/90')
    expect(nodes[1].className).toContain('bg-green-900/90')
    expect(nodes[2].className).toContain('bg-surface')
  })

  it('dismiss button removes only that toast', () => {
    mountWith(() => {
      toast.info('first')
      toast.info('second')
    })
    fireEvent.click(screen.getAllByLabelText('Dismiss notification')[0])
    act(() => vi.advanceTimersByTime(500))
    expect(screen.getByRole('status').textContent).toBe('second')
  })

  it('drops toasts when their store timer expires', () => {
    mountWith(() => void toast.info('fleeting', 1000))
    expect(screen.getByRole('status').textContent).toBe('fleeting')
    act(() => vi.advanceTimersByTime(1500))
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
