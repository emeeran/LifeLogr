/** PromptDialog — a single-field text prompt (rename / new name). The modal
 *  counterpart of ConfirmDialog; never use window.prompt (spec §9 ED9). */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useHotkey } from '../../composables/useHotkey'
import { onSelf } from '../../utils/events'

export interface PromptDialogProps {
  title: string
  initial?: string
  placeholder?: string
  confirmLabel?: string
  /** Receives the trimmed, non-empty value. */
  onConfirm?: (value: string) => void
  onCancel?: () => void
}

export default function PromptDialog({
  title,
  initial = '',
  placeholder = '',
  confirmLabel = 'Save',
  onConfirm,
  onCancel,
}: PromptDialogProps) {
  const [value, setValue] = useState(initial)
  const input = useRef<HTMLInputElement>(null)

  useHotkey('escape', () => onCancel?.(), { scope: 'modal', allowInInput: true })

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  function submit(e: FormEvent) {
    e.preventDefault()
    // React portals bubble through the component tree: a prompt opened from
    // inside a form must not submit that form too.
    e.stopPropagation()
    const v = value.trim()
    if (v) onConfirm?.(v)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[230] flex items-center justify-center bg-black/50 px-4"
      onClick={onSelf(() => onCancel?.())}
    >
      <form
        className="w-full max-w-xs rounded-lg border border-border bg-surface p-4 shadow-xl"
        onSubmit={submit}
      >
        <h3 className="mb-3 text-sm font-semibold text-text-primary">{title}</h3>
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          aria-label={title}
          maxLength={100}
          className="w-full rounded border border-border bg-surface-hover px-2.5 py-2 text-sm text-text-primary outline-none focus:border-accent"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            className="rounded px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
            onClick={() => onCancel?.()}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            disabled={!value.trim()}
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
