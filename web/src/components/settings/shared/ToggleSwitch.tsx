import { cx } from '../../../utils/cx'

export interface ToggleSwitchProps {
  modelValue: boolean
  disabled?: boolean
  /** Accessible name — the switch itself renders only a moving knob. */
  label?: string
  onUpdateModelValue?: (value: boolean) => void
}

export default function ToggleSwitch({
  modelValue,
  disabled,
  label,
  onUpdateModelValue,
}: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={modelValue}
      aria-label={label}
      disabled={disabled}
      className={cx(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out disabled:opacity-40 disabled:cursor-not-allowed',
        modelValue ? 'bg-accent' : 'bg-border',
      )}
      onClick={() => onUpdateModelValue?.(!modelValue)}
    >
      <span
        aria-hidden="true"
        className={cx(
          'pointer-events-none absolute top-[2px] left-[2px] inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-in-out',
          modelValue ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  )
}
