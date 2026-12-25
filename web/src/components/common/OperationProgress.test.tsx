import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { JobState } from '../../api/jobs'
import OperationProgress from './OperationProgress'

/**
 * Progress bar for data operations: determinate when the backend reports a
 * total, indeterminate (pulsing) until then, distinct failed/done states.
 */
function makeJob(overrides: Partial<JobState> = {}): JobState {
  return {
    id: 'job-1',
    kind: 'backup',
    status: 'running',
    phase: 'media',
    done: 3,
    total: 10,
    percent: 30,
    detail: null,
    error: null,
    created_at: 0,
    finished_at: null,
    ...overrides,
  }
}

function mount(job: JobState | null, label?: string) {
  render(<OperationProgress job={job} label={label} />)
  const root = screen.queryByTestId('operation-progress')
  return { root, text: root?.textContent ?? '', bar: root?.querySelector<HTMLElement>('.h-full') }
}

describe('OperationProgress', () => {
  it('renders nothing without a job', () => {
    expect(mount(null).root).toBeNull()
  })

  it('shows phase, count, and a determinate bar when total is known', () => {
    const { text, bar } = mount(makeJob({ detail: 'copying' }), 'Backup')
    expect(text).toContain('Backup: Media — copying')
    expect(text).toContain('3 / 10')
    expect(bar?.style.width).toBe('30%')
  })

  it('runs indeterminate (no width, pulsing) when total is unknown', () => {
    const { text, bar } = mount(makeJob({ total: null, percent: null }))
    expect(text).not.toContain('/')
    expect(bar?.style.width).toBe('')
    expect(bar?.className).toContain('animate-pulse')
  })

  it('paints failed red with the error text at full width', () => {
    const { text, bar } = mount(makeJob({ status: 'failed', error: 'disk full' }))
    expect(text).toContain('disk full')
    expect(bar?.className).toContain('bg-danger')
  })

  it('snaps the bar to full accent on done', () => {
    const { text, bar } = mount(makeJob({ status: 'done' }))
    expect(bar?.className).toContain('bg-accent')
    expect(text).not.toContain('/') // count hidden when finished
  })
})
