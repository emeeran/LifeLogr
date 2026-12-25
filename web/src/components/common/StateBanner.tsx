import type { ReactNode } from 'react'
import { AlertCircle, Loader } from 'lucide-react'

/**
 * StateBanner — the shared presentation-state block (loading / error / empty)
 * for view content areas. Styling follows the app's existing conventions: the
 * `Loader animate-spin` spinner, MediaGrid's error banner (`role="alert"`,
 * text-danger), and the muted centred empties (TimelineView).
 *
 * Exactly one state renders. Precedence: error — a failure must never be
 * masked by loading or empty — then loading, then empty. Each prop carries
 * that state's message; the matching `*Slot` appends richer content (actions,
 * hints) beneath it.
 */
export interface StateBannerProps {
  /** Loading message — spinner + muted text, `role="status"`. */
  loading?: string
  /** Error message — danger-coloured and announced, `role="alert"`. */
  error?: string
  /** Empty-state message — muted, centred. */
  empty?: string
  loadingSlot?: ReactNode
  errorSlot?: ReactNode
  emptySlot?: ReactNode
}

export default function StateBanner({
  loading,
  error,
  empty,
  loadingSlot,
  errorSlot,
  emptySlot,
}: StateBannerProps) {
  if (error) {
    return (
      <div className="py-8 text-center text-sm text-danger" role="alert">
        <AlertCircle size={16} className="mx-auto mb-1.5" />
        <p>{error}</p>
        {errorSlot}
      </div>
    )
  }
  if (loading) {
    return (
      <div
        className="py-8 text-center text-sm text-text-muted"
        role="status"
        aria-live="polite"
      >
        <Loader size={16} className="mx-auto mb-1.5 animate-spin" />
        <p>{loading}</p>
        {loadingSlot}
      </div>
    )
  }
  if (empty) {
    return (
      <div className="py-8 text-center text-sm text-text-muted">
        <p>{empty}</p>
        {emptySlot}
      </div>
    )
  }
  return null
}
