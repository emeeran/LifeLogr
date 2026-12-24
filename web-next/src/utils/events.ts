import type { SyntheticEvent } from 'react'

/** `@click.self` — run `fn` only when the event hit the element itself. */
export function onSelf<E extends SyntheticEvent>(fn: (e: E) => void) {
  return (e: E) => {
    if (e.target === e.currentTarget) fn(e)
  }
}
