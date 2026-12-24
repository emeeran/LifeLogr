import { useCallback, useInsertionEffect, useRef } from 'react'

/**
 * A callback with a stable identity that always runs the latest closure — a
 * plain function in Vue's `<script setup>`. Use it for handlers passed to
 * timers, subscriptions, `useImperativeHandle` or effects. Never call it
 * during render.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn)
  useInsertionEffect(() => {
    latest.current = fn
  })
  return useCallback((...args: A) => latest.current(...args), [])
}
