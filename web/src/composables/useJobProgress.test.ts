import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useJobProgress } from './useJobProgress'
import { jobsApi, type JobState } from '../api/jobs'

/**
 * Progress polling for data operations. Runs on fake timers: the 1s poll
 * cadence, auto-stop on terminal states, and supersede-mid-flight semantics
 * are all timing-shaped.
 */

vi.mock('../api/jobs', () => ({ jobsApi: { get: vi.fn() } }))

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

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** The hook's latest return value, with acting `watch`/`run`/`stop`. */
function setup() {
  const { result, unmount } = renderHook(() => useJobProgress())
  return {
    result,
    unmount,
    watch: (id: string) => act(() => result.current.watch(id)),
    stop: () => act(() => result.current.stop()),
  }
}

const mockedGet = vi.mocked(jobsApi.get)

beforeEach(() => {
  vi.useFakeTimers()
  mockedGet.mockReset()
})

describe('useJobProgress', () => {
  it('polls every 1s while the job is running', async () => {
    mockedGet.mockResolvedValue(makeJob())
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    expect(mockedGet).toHaveBeenCalledTimes(1)
    expect(result.current.job?.percent).toBe(30)

    await advance(1000)
    expect(mockedGet).toHaveBeenCalledTimes(2)
    await advance(1000)
    expect(mockedGet).toHaveBeenCalledTimes(3)
  })

  it('stops polling on done and keeps the final state', async () => {
    mockedGet.mockResolvedValue(makeJob({ status: 'done', percent: null }))
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    expect(result.current.done).toBe(true)
    expect(result.current.running).toBe(false)

    await advance(5000)
    expect(mockedGet).toHaveBeenCalledTimes(1) // no further polls
  })

  it('stops polling on failed and exposes the error state', async () => {
    mockedGet.mockResolvedValue(
      makeJob({ status: 'failed', error: 'disk full' }),
    )
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    expect(result.current.failed).toBe(true)

    await advance(5000)
    expect(mockedGet).toHaveBeenCalledTimes(1)
  })

  it('survives a transient poll failure and keeps retrying', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('backend restarting'))
      .mockResolvedValue(makeJob({ status: 'done' }))
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    expect(result.current.error).toBe('backend restarting')

    await advance(1000)
    expect(result.current.done).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('backs off exponentially on consecutive failures and resets on success', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('still down'))
      .mockRejectedValueOnce(new Error('still down'))
      .mockResolvedValue(makeJob({ status: 'done', percent: null }))
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    // Failure 1 → retry after 1s (the base cadence).
    await advance(1000)
    expect(mockedGet).toHaveBeenCalledTimes(2)
    expect(result.current.error).toBe('still down')
    // Failure 2 → retry after 2s; a 1s advance must not poll yet.
    await advance(1000)
    expect(mockedGet).toHaveBeenCalledTimes(2)
    await advance(1000)
    expect(mockedGet).toHaveBeenCalledTimes(3)
    // Failure 3 → retry after 4s, then a success resets the cadence.
    await advance(4000)
    expect(mockedGet).toHaveBeenCalledTimes(4)
    expect(result.current.error).toBeNull()
    await advance(10_000)
    expect(mockedGet).toHaveBeenCalledTimes(4) // stopped at the terminal state
  })

  it('caps the failure backoff at 15s', async () => {
    mockedGet.mockRejectedValue(new Error('backend down'))
    const { watch } = setup()
    watch('job-1')
    await advance(0)
    let calls = 1
    let delay = 1000
    // Consecutive failures: 1s, 2s, 4s, 8s, 15s, 15s …
    for (const expected of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
      await advance(expected)
      calls += 1
      expect(mockedGet).toHaveBeenCalledTimes(calls)
      delay = expected
    }
    expect(delay).toBe(15_000)
  })

  it('watch() supersedes a previous job id', async () => {
    // Echo the requested id — the fixture default is job-1, which would
    // mask which poll wrote last.
    mockedGet.mockImplementation(async (id: string) => makeJob({ id }))
    const { result, watch } = setup()
    watch('job-1')
    await advance(0)
    watch('job-2')
    await advance(0)
    await advance(1000)
    // Old polls must not write state meant for job-2.
    expect(result.current.job?.id).toBe('job-2')
  })

  it('stop() halts polling', async () => {
    mockedGet.mockResolvedValue(makeJob())
    const { watch, stop } = setup()
    watch('job-1')
    await advance(0)
    stop()
    await advance(5000)
    expect(mockedGet).toHaveBeenCalledTimes(1)
  })

  it('run() resolves with the final state once the job completes', async () => {
    mockedGet
      .mockResolvedValueOnce(makeJob({ done: 5, total: 10, percent: 50 }))
      .mockResolvedValue(makeJob({ status: 'done', percent: null }))
    const { result } = setup()
    let promise!: ReturnType<typeof result.current.run>
    act(() => {
      promise = result.current.run('job-1')
    })
    await advance(0)
    expect(result.current.job?.percent).toBe(50) // intermediate states still rendered

    await advance(1000) // second poll reports done → resolves
    const final = await promise
    expect(final?.status).toBe('done')
    await advance(5000)
    expect(mockedGet).toHaveBeenCalledTimes(2) // stopped at the terminal state
  })

  it('stops polling when the component unmounts', async () => {
    mockedGet.mockResolvedValue(makeJob())
    const { watch, unmount } = setup()
    watch('job-1')
    await advance(0)
    unmount()
    await advance(5000)
    expect(mockedGet).toHaveBeenCalledTimes(1)
  })
})
