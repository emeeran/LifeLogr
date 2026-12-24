/**
 * SButton — single source of truth for buttons across the settings surface.
 *
 * Replaces the ~4 ad-hoc inline button class strings (primary / ghost /
 * accent-soft / danger-soft / outline) that were duplicated in every tab.
 * Use `variant` + `size`; children are the label.
 */
import type { MouseEvent, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from '../../../utils/cx'

export interface SButtonProps {
  variant?: 'primary' | 'ghost' | 'outline' | 'accent-soft' | 'danger-soft' | 'danger'
  size?: 'sm' | 'xs'
  icon?: LucideIcon
  disabled?: boolean
  title?: string
  type?: 'button' | 'submit'
  /** Extra classes for the button element. */
  className?: string
  'data-testid'?: string
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  children?: ReactNode
}

export default function SButton({
  variant = 'ghost',
  size = 'sm',
  icon: Icon,
  disabled = false,
  title,
  type = 'button',
  className,
  'data-testid': testId,
  onClick,
  children,
}: SButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cx('sbtn', `sbtn-${variant}`, size === 'xs' ? 'sbtn-xs' : 'sbtn-sm', className)}
      data-testid={testId}
      onClick={onClick}
    >
      {Icon && <Icon size={size === 'xs' ? 11 : 12} aria-hidden="true" />}
      {children}
    </button>
  )
}
