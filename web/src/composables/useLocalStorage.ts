import { useCallback, useRef, useSyncExternalStore } from 'react'
import {
  kindOf,
  readStorage,
  subscribeStorage,
  writeStorage,
  type StorageKind,
} from '../utils/storage'

/**
 * `const [value, setValue] = useLocalStorage('lifelogr-…', default)` — same
 * on-disk format as the Vue app, live across components and tabs. The setter
 * is stable, writes synchronously, and accepts a value or an updater.
 *
 * The format follows the default's type. A `null` default means JSON; pass
 * `kind` when the key was stored differently (e.g. a bare string).
 */
export function useLocalStorage<T>(
  key: string,
  defaultValue: T,
  kind: StorageKind = kindOf(defaultValue),
): [T, (next: T | ((prev: T) => T)) => void] {
  // Pin the default: an inline `[]` or `{}` would be a new snapshot per render.
  const fallback = useRef(defaultValue).current
  const subscribe = useCallback((fn: () => void) => subscribeStorage(key, fn), [key])
  const value = useSyncExternalStore(subscribe, () => readStorage(key, fallback, kind))
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved =
        typeof next === 'function'
          ? (next as (prev: T) => T)(readStorage(key, fallback, kind))
          : next
      writeStorage(key, resolved, kind)
    },
    [key, fallback, kind],
  )
  return [value, set]
}
