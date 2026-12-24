/**
 * SettingGroup — a labelled sub-grouping inside a SettingsSection.
 *
 * Replaces the ad-hoc `border-t border-border pt-2` dividers sprinkled
 * inline to separate conceptual blocks (e.g. Connection / Models /
 * Features in the AI tab). Gives every section a consistent grouping
 * rhythm with an optional uppercase eyebrow label.
 */
import type { ReactNode } from 'react'

export interface SettingGroupProps {
  /** Optional uppercase eyebrow label above the group. */
  label?: string
  children?: ReactNode
}

export default function SettingGroup({ label, children }: SettingGroupProps) {
  return (
    <div className="border-t border-border first:border-t-0 first:pt-0 pt-2 space-y-1.5">
      {label && (
        <p className="text-[10px] text-text-muted uppercase tracking-wide font-medium">{label}</p>
      )}
      {children}
    </div>
  )
}
