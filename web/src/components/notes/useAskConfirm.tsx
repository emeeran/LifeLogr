import { useRef, useState, type ReactNode } from 'react'
import { useStableCallback } from '../../composables/useStableCallback'
import ConfirmDialog, { type ConfirmDialogProps } from '../common/ConfirmDialog'

type ConfirmRequest = Pick<ConfirmDialogProps, 'title' | 'message' | 'confirmLabel' | 'tone'>

/** Modal confirm gate (spec §9 ED9 — no native window.confirm): await
 *  `askConfirm(…)` and render `confirmDialog` inside the calling view. */
export function useAskConfirm(): {
  askConfirm: (req: ConfirmRequest) => Promise<boolean>
  confirmDialog: ReactNode
} {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  const resolver = useRef<((proceed: boolean) => void) | null>(null)

  const askConfirm = useStableCallback((req: ConfirmRequest) => {
    setRequest(req)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
    })
  })
  function settle(proceed: boolean) {
    setRequest(null)
    resolver.current?.(proceed)
    resolver.current = null
  }

  return {
    askConfirm,
    confirmDialog: request && (
      <ConfirmDialog
        {...request}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
      />
    ),
  }
}
