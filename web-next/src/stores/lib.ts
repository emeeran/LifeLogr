/**
 * Two small zustand helpers the ported stores share.
 *
 * - `persistFields`: keep individual state fields in localStorage under their
 *   existing `lifelogr-*` keys (zustand's own `persist` writes one JSON blob,
 *   which would orphan every user's saved settings).
 * - `withDerived`: computed fields (Pinia getters) as plain state, recomputed
 *   inside the same update, so selectors and `getState()` never see them stale.
 */
import type { StateCreator, StoreApi } from 'zustand'
import {
  kindOf,
  readStorage,
  subscribeStorage,
  writeStorage,
  type StorageKind,
} from '../utils/storage'

export interface PersistedField<T> {
  key: string
  default: T
  kind?: StorageKind
}

type PersistMap<S> = { [K in keyof S]?: PersistedField<S[K]> }

/** The fields' current persisted values — spread into the initial state. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each field has its own type
export function readPersisted<P extends Record<string, PersistedField<any>>>(
  map: P,
): { [K in keyof P]: P[K]['default'] } {
  const out: Record<string, unknown> = {}
  for (const [field, f] of Object.entries(map)) {
    out[field] = readStorage(f.key, f.default as unknown, f.kind ?? kindOf(f.default))
  }
  return out as { [K in keyof P]: P[K]['default'] }
}

/** Two-way sync between store fields and their localStorage keys. */
export function persistFields<S extends object>(
  store: Pick<StoreApi<S>, 'getState' | 'setState' | 'subscribe'>,
  map: PersistMap<S>,
): void {
  const fields = Object.entries(map) as [keyof S & string, PersistedField<unknown>][]
  store.subscribe((state, prev) => {
    for (const [field, f] of fields) {
      if (!Object.is(state[field], prev[field])) {
        writeStorage(f.key, state[field] as unknown, f.kind ?? kindOf(f.default))
      }
    }
  })
  for (const [field, f] of fields) {
    subscribeStorage(f.key, () => {
      const value = readStorage(f.key, f.default, f.kind ?? kindOf(f.default))
      if (!Object.is(store.getState()[field], value)) {
        store.setState({ [field]: value } as Partial<S>)
      }
    })
  }
}

/**
 * Middleware: `create<S>()(withDerived((set, get) => …, (state) => ({ … })))`.
 * `compute` runs on every update, including `useXStore.setState(...)`.
 */
export function withDerived<S extends object>(
  creator: StateCreator<S>,
  compute: (state: S) => Partial<S>,
): StateCreator<S> {
  return (set, get, api) => {
    const setDerived = ((partial: S | Partial<S> | ((s: S) => S | Partial<S>), replace?: boolean) => {
      set((state) => {
        const patch = typeof partial === 'function' ? partial(state) : partial
        if (Object.is(patch, state)) return state
        const next = (replace ? { ...patch } : { ...state, ...patch }) as S
        return { ...next, ...compute(next) }
      }, true)
    }) as typeof api.setState
    api.setState = setDerived
    const initial = creator(setDerived, get, api)
    return { ...initial, ...compute(initial) }
  }
}
