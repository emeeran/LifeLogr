import { useHotkey } from '../../composables/useHotkey'
import { cx } from '../../utils/cx'
import { onSelf } from '../../utils/events'

export interface ConfirmDialogProps {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  /** 'danger' (default: delete/discard) or 'primary' (a constructive action). */
  tone?: 'danger' | 'primary'
  onConfirm?: () => void
  onCancel?: () => void
}

export default function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // `modal` scope outranks the editors/global, and Esc must work while the focus
  // sits in the dialog's own text fields — hence allowInInput.
  useHotkey('escape', () => onCancel?.(), { scope: 'modal', allowInInput: true })

  return (
    <div
      className="fixed inset-0 z-[350] flex items-center justify-center bg-black/50"
      onClick={onSelf(() => onCancel?.())}
    >
      <div className="bg-surface rounded-lg shadow-xl w-80 border border-border p-4">
        <h3 className="text-sm font-semibold text-text-primary mb-2">{title}</h3>
        <p className="text-xs text-text-secondary mb-4">{message}</p>
        <div className="flex justify-end gap-2">
          <button
            className="px-3 py-1.5 rounded text-xs text-text-secondary hover:text-text-primary cursor-pointer"
            onClick={() => onCancel?.()}
          >
            {cancelLabel}
          </button>
          <button
            className={cx(
              'px-3 py-1.5 rounded text-white text-xs cursor-pointer transition-colors',
              tone === 'primary' ? 'bg-accent hover:bg-accent/90' : 'bg-danger hover:bg-red-600',
            )}
            onClick={() => onConfirm?.()}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
