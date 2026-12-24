import { useCallback, useRef, useState, type RefObject } from 'react'

/**
 * `const [body, setBody, bodyRef] = useStateRef('')`
 *
 * React state plus a ref that is updated synchronously by the setter, so
 * `bodyRef.current` reads like Vue's `body.value` inside timers, awaits and
 * event handlers (no stale closures). Render from `body`; read `bodyRef` in
 * callbacks. The setter is stable.
 */
export function useStateRef<T>(
  initial: T | (() => T),
): [T, (next: T | ((prev: T) => T)) => void, RefObject<T>] {
  const [state, setState] = useState(initial)
  const ref = useRef(state)
  const set = useCallback((next: T | ((prev: T) => T)) => {
    ref.current =
      typeof next === 'function' ? (next as (prev: T) => T)(ref.current) : next
    setState(() => ref.current)
  }, [])
  return [state, set, ref]
}
