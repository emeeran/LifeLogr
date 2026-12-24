/**
 * ErrorBoundary — keeps a crashing view from taking the whole shell with it.
 *
 * A thrown render error otherwise unmounts the subtree and leaves an empty
 * panel with no message (the "screen goes blank" report). This component owns
 * reporting for anything it catches. Errors in event handlers and promises are
 * NOT caught here — main.tsx toasts and reports those.
 *
 * `silent` is for side panels: the failure is reported and toasted and the
 * panel renders nothing, while the rest of the shell stays usable.
 */
import { Component, useState, type ErrorInfo, type ReactNode } from 'react'
import { Copy, RefreshCw, TriangleAlert } from 'lucide-react'
import { currentView } from '../../navigation'
import { useToastStore } from '../../stores/toast'
import { reportClientError } from '../../utils/clientErrors'
import { errorMessage } from '../../utils/errorMessage'

interface Failure {
  message: string
  stack: string
}

function FailurePanel({ failure }: { failure: Failure }) {
  const [copied, setCopied] = useState(false)

  async function copyDetails() {
    const details = `${failure.message}\n\n${failure.stack}\n\nview: ${currentView() ?? 'unknown'}`
    try {
      await navigator.clipboard.writeText(details)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — the message is on screen anyway */
    }
  }

  return (
    <div className="h-full w-full overflow-auto p-6">
      <div className="mx-auto max-w-xl rounded-lg border border-border bg-surface p-5 shadow-lg">
        <div className="flex items-start gap-3">
          <TriangleAlert size={18} className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-text-primary">
              This view stopped rendering
            </h2>
            <p className="mt-1 text-xs text-text-secondary">
              The rest of the app is still running. Reload to recover — your data has not been
              affected.
            </p>
            <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-hover p-2 text-[11px] text-text-muted">
              {failure.message}
            </pre>
            <div className="mt-3 flex items-center gap-2">
              <button
                className="flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover cursor-pointer"
                onClick={() => window.location.reload()}
              >
                <RefreshCw size={12} /> Reload
              </button>
              <button
                className="flex items-center gap-1.5 rounded border border-border px-3 py-1.5 text-xs text-text-secondary hover:bg-surface-hover cursor-pointer"
                onClick={copyDetails}
              >
                <Copy size={12} /> {copied ? 'Copied' : 'Copy details'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

interface Props {
  children: ReactNode
  silent?: boolean
}

export default class ErrorBoundary extends Component<Props, { failure: Failure | null }> {
  state: { failure: Failure | null } = { failure: null }

  static getDerivedStateFromError(err: unknown) {
    return {
      failure: {
        message: errorMessage(err),
        stack: err instanceof Error ? (err.stack ?? '') : '',
      },
    }
  }

  componentDidCatch(err: unknown, info: ErrorInfo) {
    const message = errorMessage(err)
    if (this.props.silent) useToastStore.getState().error(`Something went wrong: ${message}`)
    reportClientError({
      message,
      stack: err instanceof Error ? (err.stack ?? '') : '',
      component: info.componentStack?.trim().split('\n')[0] || 'view',
      url: window.location.href,
      view: currentView(),
    })
  }

  render() {
    const { failure } = this.state
    if (!failure) return this.props.children
    return this.props.silent ? null : <FailurePanel failure={failure} />
  }
}
