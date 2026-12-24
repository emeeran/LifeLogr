import { useContext, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cx } from '../../../utils/cx'
import { SettingsHighlightContext } from './settingsHighlight'

export interface SettingsSectionProps {
  title: string
  icon?: LucideIcon
  description?: string
  resetLabel?: string
  cardClass?: string
  /** Optional key matched against the settings-search highlight. When it
   *  equals the active highlight, the section card briefly pulses. */
  settingKey?: string
  onReset?: () => void
  actionsSlot?: ReactNode
  children?: ReactNode
}

export default function SettingsSection({
  title,
  icon: Icon,
  description,
  resetLabel,
  cardClass,
  settingKey,
  onReset,
  actionsSlot,
  children,
}: SettingsSectionProps) {
  const highlight = useContext(SettingsHighlightContext)
  const isHighlighted = !!settingKey && highlight === settingKey

  return (
    <section>
      <div className="flex items-start justify-between mb-1.5">
        <div className="flex items-start gap-2">
          {Icon && <Icon size={14} className="text-accent shrink-0 mt-0.5" aria-hidden="true" />}
          <div>
            <h3 className="text-[13px] font-semibold text-text-primary tracking-tight flex items-center gap-1.5">
              {title}
            </h3>
            {description && <p className="text-[11px] text-text-muted mt-0.5">{description}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 pt-0.5">
          {actionsSlot}
          {resetLabel && (
            <button
              onClick={() => onReset?.()}
              className="text-[11px] text-text-muted hover:text-accent cursor-pointer transition-colors"
            >
              {resetLabel}
            </button>
          )}
        </div>
      </div>
      <div
        className={cx(
          'bg-surface rounded-md border border-border transition-shadow',
          cardClass ?? 'p-2.5 space-y-1.5',
          isHighlighted && 'settings-highlight',
        )}
        data-setting-key={settingKey}
      >
        {children}
      </div>
    </section>
  )
}
