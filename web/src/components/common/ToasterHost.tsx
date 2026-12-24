/**
 * ToasterHost — the single place app-wide failures and confirmations reach the
 * user. Mounted once in App.tsx; anything (any store, any component) pushes via
 * the toast store and shows up here. Visuals mirror the SettingsView toast.
 */
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { useToastStore } from '../../stores/toast'
import { cx } from '../../utils/cx'
import { TransitionGroup } from './Transition'
import './ToasterHost.css'

const ICONS = { success: CheckCircle2, error: AlertTriangle, info: Info }

export default function ToasterHost() {
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore((s) => s.dismiss)

  return (
    <div
      className="pointer-events-none fixed bottom-4 left-4 z-[400] flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      <TransitionGroup name="toast">
        {toasts.map((t) => {
          const Icon = ICONS[t.type]
          return (
            <div
              key={t.id}
              className={cx(
                'pointer-events-auto flex items-center gap-2 rounded-md border px-3 py-1.5 text-[12px] shadow-lg',
                {
                  'bg-green-900/90 border-green-700 text-green-100': t.type === 'success',
                  'bg-red-900/90 border-red-700 text-red-100': t.type === 'error',
                  'bg-surface border-border text-text-primary': t.type === 'info',
                },
              )}
            >
              <Icon size={14} className="shrink-0" />
              <span className="min-w-0 flex-1 break-words">{t.message}</span>
              <button
                className="ml-auto shrink-0 cursor-pointer p-0.5 opacity-70 hover:opacity-100"
                aria-label="Dismiss notification"
                onClick={() => dismiss(t.id)}
              >
                <X size={12} />
              </button>
            </div>
          )
        })}
      </TransitionGroup>
    </div>
  )
}
