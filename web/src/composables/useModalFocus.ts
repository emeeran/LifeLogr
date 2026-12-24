import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useStableCallback } from './useStableCallback'

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * useModalFocus — the a11y boilerplate every app modal needs: `role="dialog"`,
 * `aria-modal`, a Tab focus trap, Esc-to-close and focus restoration.
 *
 * Bind the returned `container` ref to the dialog PANEL (not the backdrop) and
 * wire `onKeydown` on it, then add the `role`/`aria-modal` attributes in the
 * markup:
 *
 *   <div ref={modal.container} role="dialog" aria-modal="true"
 *        aria-label="…" tabIndex={-1} onKeyDown={modal.onKeydown}>
 *
 * `active` is the open flag, `onClose` runs on Esc. Focus is captured on open
 * and restored on close or unmount.
 */
export function useModalFocus<T extends HTMLElement = HTMLDivElement>(
  active: boolean,
  onClose?: () => void,
) {
  const container = useRef<T>(null)
  const close = useStableCallback(() => onClose?.())

  // Layout effect: capture before the passive effect below moves the focus.
  useLayoutEffect(() => {
    if (!active) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true })
      }
    }
  }, [active])

  useEffect(() => {
    const root = container.current
    if (!active || !root) return
    const target = root.querySelector<HTMLElement>(FOCUSABLE) ?? root
    target.focus({ preventScroll: true })
    root.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const onKeydown = useCallback(
    (e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>) => {
      if (e.key === 'Escape') {
        close()
        return
      }
      if (e.key !== 'Tab') return
      const root = container.current
      if (!root) return
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      )
      if (!items.length) {
        e.preventDefault()
        root.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const current = document.activeElement as HTMLElement | null
      if (e.shiftKey) {
        if (current === first || !root.contains(current)) {
          e.preventDefault()
          last.focus()
        }
      } else if (current === last || !root.contains(current)) {
        e.preventDefault()
        first.focus()
      }
    },
    [close],
  )

  return { container, onKeydown }
}
