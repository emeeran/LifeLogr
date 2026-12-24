import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import './styles/main.css'
import { currentView } from './navigation'
import { createAppRouter } from './router'
import { useToastStore } from './stores/toast'
import { reportClientError } from './utils/clientErrors'
import { errorMessage } from './utils/errorMessage'

// ── Renderer error reporting ────────────────────────────────────────────────
// Without this, a component crash or an unhandled rejection leaves no trace
// anywhere. Views are additionally wrapped in ErrorBoundary; this is the last
// line (and the only one that sees event-handler and promise errors).

function describe(err: unknown): string {
  try {
    return errorMessage(err) || 'Unknown error'
  } catch {
    return 'Unknown error'
  }
}

function report(err: unknown, message: string, component: string) {
  // A cancelled or timed-out request nobody awaited is not a crash.
  const name = err instanceof Error || err instanceof DOMException ? err.name : ''
  if (err instanceof Error && name !== 'AbortError' && name !== 'TimeoutError') {
    useToastStore.getState().error(`Something went wrong: ${message}`)
  }
  reportClientError({
    message,
    stack: err instanceof Error ? err.stack : undefined,
    component,
    url: window.location.href,
    view: currentView(),
  })
}

window.addEventListener('error', (event) => {
  report(event.error, event.message || 'Unknown error', 'window')
})
window.addEventListener('unhandledrejection', (event) => {
  report(event.reason, describe(event.reason), 'promise')
})

createRoot(document.getElementById('app')!, {
  onUncaughtError: (err, info) => {
    console.error('[react]', err, info.componentStack)
    report(err, describe(err), info.componentStack?.trim().split('\n')[0] ?? 'root')
  },
}).render(
  <StrictMode>
    <RouterProvider router={createAppRouter()} />
  </StrictMode>,
)
