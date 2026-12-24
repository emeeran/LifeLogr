import { errorMessage } from '../utils/errorMessage'
import { useToastStore } from './toast'

/** Set a store's `error` + toast — the one place store failures reach the user. */
export function failStoreError(
  setError: (message: string) => void,
  fallback: string,
  e: unknown,
): void {
  const message = errorMessage(e) || fallback
  setError(message)
  useToastStore.getState().error(`${fallback}: ${message}`)
}
