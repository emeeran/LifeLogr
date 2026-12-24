import { useEffect, useState } from 'react'
import { ApiError } from '../api/client'
import { jobsApi, type JobState } from '../api/jobs'
import { errorMessage } from '../utils/errorMessage'

const POLL_MS = 1000
/** Failed polls double their delay up to this cap so a down backend isn't
 *  hammered at 1 Hz for the whole job window. */
const MAX_POLL_MS = 15_000

interface Snapshot {
  job: JobState | null
  error: string | null
}

function createPoller(publish: (s: Snapshot) => void) {
  let state: Snapshot = { job: null, error: null }
  let timer: ReturnType<typeof setTimeout> | null = null
  let currentJobId: string | null = null
  let disposed = false
  /** Delay for the next poll after a failure; doubles per consecutive miss. */
  let failureDelayMs = POLL_MS
  /** `run()` callers waiting for the terminal state. */
  const waiters = new Set<(job: JobState) => void>()

  function update(patch: Partial<Snapshot>) {
    state = { ...state, ...patch }
    publish(state)
    const { job } = state
    if (patch.job && job && job.status !== 'running') {
      for (const resolve of [...waiters]) resolve(job)
      waiters.clear()
    }
  }

  function stop() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    currentJobId = null
    // A fresh watch (or terminal state) starts the cadence over.
    failureDelayMs = POLL_MS
  }

  async function poll(jobId: string) {
    if (disposed || jobId !== currentJobId) return
    try {
      const job = await jobsApi.get(jobId)
      if (jobId !== currentJobId) return // superseded mid-flight
      failureDelayMs = POLL_MS // healthy poll — the cadence resets
      if (job.status === 'running') {
        timer = setTimeout(() => poll(jobId), POLL_MS)
      } else {
        stop()
      }
      update({ job, error: null })
    } catch (e: unknown) {
      if (jobId !== currentJobId) return // superseded mid-flight
      // A 404 is terminal: the job was evicted (jobs expire a few minutes
      // after finishing) or the backend lost its job registry (restart).
      // Retrying forever would spin at 1 Hz on a state that can never
      // succeed and leave run()'s promise hanging.
      if (e instanceof ApiError && e.status === 404) {
        const error = 'Job no longer exists (expired or backend restarted)'
        stop()
        update({
          error,
          job: {
            id: jobId,
            kind: '',
            status: 'failed',
            phase: '',
            done: 0,
            total: null,
            percent: null,
            detail: null,
            error,
            created_at: 0,
            finished_at: Date.now() / 1000,
          },
        })
        return
      }
      // A single failed poll shouldn't kill the watch — the backend may be
      // mid-restart (e.g. right after a restore). Retry with exponential
      // backoff (1s → 15s cap) so a down backend isn't polled at 1 Hz.
      timer = setTimeout(() => poll(jobId), failureDelayMs)
      failureDelayMs = Math.min(failureDelayMs * 2, MAX_POLL_MS)
      update({ error: errorMessage(e) || 'Failed to fetch progress' })
    }
  }

  function watch(jobId: string) {
    stop()
    currentJobId = jobId
    update({ job: null, error: null })
    void poll(jobId)
  }

  /** `watch` + wait for the terminal state; resolves with the final job.
   *  Convenience for async handlers. */
  function run(jobId: string): Promise<JobState | null> {
    return new Promise((resolve) => {
      waiters.add(resolve)
      watch(jobId)
    })
  }

  function mount() {
    disposed = false
    return () => {
      disposed = true
      stop()
    }
  }

  return { watch, run, stop, mount }
}

/**
 * Poll a backend job until it finishes. Exposes the latest `JobState` plus
 * derived flags; `watch(jobId)` starts polling, `stop()` cancels (all three
 * functions are stable). Polling stops automatically on `done`/`failed` (final
 * state stays available) and on unmount.
 */
export function useJobProgress() {
  const [{ job, error }, publish] = useState<Snapshot>({ job: null, error: null })
  const [{ watch, run, stop, mount }] = useState(() => createPoller(publish))
  useEffect(() => mount(), [mount])

  return {
    job,
    running: job?.status === 'running',
    failed: job?.status === 'failed',
    done: job?.status === 'done',
    percent: job?.percent ?? null,
    phase: job?.phase ?? '',
    error,
    watch,
    run,
    stop,
  }
}
