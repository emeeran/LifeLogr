import { useCallback, useLayoutEffect, useState } from 'react'

interface Job {
  fn: () => void
  done: boolean
}

/**
 * Vue's `nextTick(fn)` for event handlers and timers: runs `fn` right after
 * the state set in the same tick is in the DOM, before the browser paints.
 *
 *   setBody(next)
 *   nextTick(() => el.setSelectionRange(start, end))
 *
 * React moves the caret of a controlled <textarea> to the end when its value
 * changes programmatically, so caret work must come after the commit. Calls
 * run in order; each belongs to the commit of the updates it was queued with.
 * The returned function is stable. Never call it during render.
 */
export function useNextTick(): (fn: () => void) => void {
  const [jobs, setJobs] = useState<Job[]>([])
  useLayoutEffect(() => {
    for (const job of jobs) {
      if (job.done) continue
      job.done = true
      job.fn()
    }
  }, [jobs])
  return useCallback((fn: () => void) => {
    const job: Job = { fn, done: false }
    setJobs((queue) => [...queue.filter((j) => !j.done), job])
  }, [])
}
