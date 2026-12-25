import { settle, useConfirmStore } from '../../composables/useConfirm'
import ConfirmDialog from './ConfirmDialog'

export default function ConfirmDialogHost() {
  const current = useConfirmStore((s) => s.current)
  if (!current) return null
  return (
    <ConfirmDialog
      title={current.title}
      message={current.message}
      confirmLabel={current.confirmLabel ?? 'Confirm'}
      cancelLabel={current.cancelLabel ?? 'Cancel'}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  )
}
