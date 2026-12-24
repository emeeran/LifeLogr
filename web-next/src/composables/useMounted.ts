import { useEffect } from 'react'
import { useStableCallback } from './useStableCallback'

/**
 * `onMounted(fn)` / `onUnmounted(cleanup)`. `fn` may return a cleanup (or a
 * promise, which is ignored). In development StrictMode runs it twice with a
 * cleanup in between, so it must be safe to repeat.
 */
export function useMounted(fn: () => unknown): void {
  const run = useStableCallback(fn)
  useEffect(() => {
    const cleanup = run()
    return typeof cleanup === 'function' ? (cleanup as () => void) : undefined
  }, [run])
}

/** `onUnmounted(fn)` with the latest closure. */
export function useUnmounted(fn: () => void): void {
  const run = useStableCallback(fn)
  useEffect(() => () => run(), [run])
}
