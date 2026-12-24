import { create } from 'zustand'

export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
}

// Module-level singleton: one pending dialog at a time, settled via the
// ConfirmDialogHost mounted in App.tsx. Lets any component (or plain function /
// router guard) await a modal confirmation without owning ConfirmDialog
// boilerplate — spec §9 ED9 bans native window.confirm.
export const useConfirmStore = create<{ current: ConfirmRequest | null }>()(() => ({
  current: null,
}))
let resolver: ((proceed: boolean) => void) | null = null

/** Ask the user; resolves true on confirm. Callable from anywhere. */
export function confirm(req: ConfirmRequest): Promise<boolean> {
  // Shouldn't happen (requests are awaited before the next one), but a
  // stale unresolved dialog must never wedge the new one.
  resolver?.(false)
  useConfirmStore.setState({ current: req })
  return new Promise((r) => {
    resolver = r
  })
}

export function settle(proceed: boolean): void {
  useConfirmStore.setState({ current: null })
  resolver?.(proceed)
  resolver = null
}

const api = { confirm, settle }

/** `const { confirm } = useConfirm()` — not a real hook: usable in plain
 *  functions as well. Hosts read the request through `useConfirmStore`. */
export function useConfirm() {
  return api
}
