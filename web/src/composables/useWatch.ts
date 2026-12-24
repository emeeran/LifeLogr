import { useEffect, useRef } from 'react'
import { useStableCallback } from './useStableCallback'

/**
 * Vue's `watch(source, cb)`: run `cb(value, previous)` after `value` changed,
 * not on mount unless `immediate`. `cb` always sees the latest closure and may
 * return a cleanup (Vue's `onCleanup`). Compared with `Object.is`; watch
 * several sources by calling it with a joined key or by several calls.
 */
export function useWatch<T>(
  value: T,
  cb: (value: T, previous: T | undefined) => void | (() => void),
  opts: { immediate?: boolean } = {},
): void {
  const run = useStableCallback(cb)
  const previous = useRef<{ value: T } | null>(null)
  const immediate = useRef(opts.immediate ?? false).current
  useEffect(() => {
    const prev = previous.current
    previous.current = { value }
    if (prev === null) {
      if (immediate) return run(value, undefined) ?? undefined
      return
    }
    // StrictMode re-runs effects with an unchanged value.
    if (Object.is(prev.value, value)) return
    return run(value, prev.value) ?? undefined
  }, [value, run, immediate])
}
