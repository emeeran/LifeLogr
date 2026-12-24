import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '../../stores/toast'
import { resetStores } from '../../test/stores'
import ErrorBoundary from './ErrorBoundary'

/**
 * A crashing view must show a recoverable panel, not an empty main area — the
 * "screen goes blank" report. This also pins that the failure is reported to
 * the backend once, with no entry text.
 */
function Boom({ message }: { message: string }): never {
  throw new Error(message)
}

const fetchMock = vi.fn()

beforeEach(() => {
  resetStores(useToastStore)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.history.replaceState(null, '', '/calendar')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('renders the children when nothing throws', () => {
    const { container } = render(<ErrorBoundary>healthy</ErrorBoundary>)
    expect(container.textContent).toBe('healthy')
  })

  it('replaces a crashing view with a recoverable panel', () => {
    const { container } = render(
      <ErrorBoundary>
        <Boom message="render exploded" />
      </ErrorBoundary>,
    )
    expect(container.textContent).toContain('This view stopped rendering')
    expect(container.textContent).toContain('render exploded')
    expect(container.textContent).toContain('Reload')
  })

  it('reports the failure to the backend without entry text', () => {
    // Unique message: clientErrors dedupes identical reports for 5 s.
    render(
      <ErrorBoundary>
        <Boom message="report this one" />
      </ErrorBoundary>,
    )
    const calls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/api/v1/system/client-errors'),
    )
    expect(calls).toHaveLength(1)
    const body = JSON.parse(String((calls[0][1] as RequestInit).body))
    expect(body.message).toBe('report this one')
    expect(body.view).toBe('calendar')
    expect(Object.keys(body).sort()).toEqual([
      'app_version',
      'component',
      'message',
      'stack',
      'url',
      'view',
    ])
  })

  it('silent: toasts and renders nothing', () => {
    const { container } = render(
      <ErrorBoundary silent>
        <Boom message="panel exploded" />
      </ErrorBoundary>,
    )
    expect(container.textContent).toBe('')
    expect(useToastStore.getState().toasts[0].message).toContain('panel exploded')
  })
})
