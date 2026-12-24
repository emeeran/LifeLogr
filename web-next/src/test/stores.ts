import { act } from '@testing-library/react'
import type { StoreApi } from 'zustand'

/** Reset singleton stores between tests — the `setActivePinia(createPinia())`
 *  of the Vue suite. Persisted fields go back to their initial value too. */
export function resetStores(...stores: Pick<StoreApi<object>, 'getInitialState' | 'setState'>[]) {
  act(() => {
    for (const store of stores) store.setState(store.getInitialState(), true)
  })
}

/**
 * A live view of a store for tests: `store.field` reads the current state,
 * `store.field = x` sets it, actions are called as usual. Lets Pinia store
 * tests port with `const store = live(useXStore)` and no other change.
 * Tests only — app code uses selectors and `getState()`.
 */
export function live<S extends object>(store: Pick<StoreApi<S>, 'getState' | 'setState'>): S {
  return new Proxy({} as S, {
    get: (_target, key) => store.getState()[key as keyof S],
    set: (_target, key, value) => {
      act(() => store.setState({ [key]: value } as Partial<S>))
      return true
    },
  })
}
