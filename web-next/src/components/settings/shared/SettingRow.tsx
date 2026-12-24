import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from '../../../utils/cx'

/**
 * SettingRow — a label (with optional description + icon) on the left, and a
 * control (children) on the right. The control area is flex-1 and right-aligned
 * so that:
 *   - fixed controls (toggles, w-44 selects) sit at the row's right edge, and
 *   - growing controls (`flex-1` inputs in forms) fill the remaining space.
 */
export interface SettingRowProps {
  icon?: LucideIcon
  label: string
  description?: string
  indent?: boolean
  children?: ReactNode
}

export default function SettingRow({
  icon: Icon,
  label,
  description,
  indent,
  children,
}: SettingRowProps) {
  return (
    <div className="flex items-center gap-2">
      {Icon && (
        <Icon size={13} className="text-text-muted shrink-0 mt-0.5" aria-hidden="true" />
      )}
      <div className={cx('w-32 shrink-0 min-w-0', { 'pl-[31px]': indent })}>
        <div className="text-[13px] text-text-secondary leading-tight">{label}</div>
        {description && (
          <p className="text-[10.5px] text-text-muted mt-0.5 leading-snug">{description}</p>
        )}
      </div>
      <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5">{children}</div>
    </div>
  )
}
