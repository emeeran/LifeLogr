import { create } from 'zustand'

export type ToastType = 'success' | 'error' | 'info'

export interface ToastItem {
  id: number
  type: ToastType
  message: string
}

const DEFAULT_MS = 4000
/** Errors stay up longer — they usually need reading (and often acting on). */
const ERROR_MS = 7000

interface ToastState {
  toasts: ToastItem[]
  dismiss: (id: number) => void
  /** Push a toast and return its id. `timeoutMs: 0` keeps it until dismissed. */
  push: (type: ToastType, message: string, timeoutMs?: number) => number
  success: (message: string, timeoutMs?: number) => number
  error: (message: string, timeoutMs?: number) => number
  info: (message: string, timeoutMs?: number) => number
}

/**
 * App-wide toast queue. One store + one <ToasterHost /> mounted in App.tsx is
 * the single place failures reach the user, so stores can surface API errors
 * without each component owning its own toast state.
 *
 * Usage: `useToastStore.getState().error('Save failed: ' + errorMessage(e))`
 */
export const useToastStore = create<ToastState>()((set, get) => {
  let seq = 0
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  return {
    toasts: [],
    dismiss(id) {
      const timer = timers.get(id)
      if (timer) {
        clearTimeout(timer)
        timers.delete(id)
      }
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    },
    push(type, message, timeoutMs) {
      const id = ++seq
      const ttl = timeoutMs ?? (type === 'error' ? ERROR_MS : DEFAULT_MS)
      set((s) => ({ toasts: [...s.toasts, { id, type, message }] }))
      if (ttl > 0) timers.set(id, setTimeout(() => get().dismiss(id), ttl))
      return id
    },
    success: (message, timeoutMs) => get().push('success', message, timeoutMs),
    error: (message, timeoutMs) => get().push('error', message, timeoutMs),
    info: (message, timeoutMs) => get().push('info', message, timeoutMs),
  }
})
