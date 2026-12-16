import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import './styles/main.css'
import { migrateLegacyKeys } from './utils/settings'
import { useUiStore, type ViewType } from './stores/ui'
import { useToastStore } from './stores/toast'
import { errorMessage } from './utils/errorMessage'
import { reportClientError } from './utils/clientErrors'
import { isTauri, setBackendPort } from './api/client'
import { isMobile } from './utils/runtime'

// Rename legacy `diarium-*` localStorage keys to `lifelogr-*` before any
// store/useLocalStorage binds to them. Idempotent.
migrateLegacyKeys()

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
app.use(router)

// Mirror the URL into `ui.activeView` on every confirmed navigation so the
// flag and the route can't drift: browser Back/Forward, direct URL loads and
// the `/` redirect all land on the right sidebar highlight. (The forward
// direction — sidebar clicks and programmatic jumps — pushes the route from
// `ui.setView`.) Every ViewType has a route of the same name; anything else
// (e.g. a transient unnamed route) is ignored. This list MUST stay in lockstep
// with `ViewType` — omitting a name leaves that view's highlight (and the
// journal-panel visibility that keys off activeView) stale on deep links.
const VIEW_NAMES: readonly ViewType[] = [
  'today',
  'calendar',
  'timeline',
  'notes',
  'media',
  'trash',
  'settings',
  'more',
]
router.afterEach((to, _from, failure) => {
  // afterEach also runs for aborted navigations (the unsaved-edit guard):
  // the user stayed put, so the flag must too.
  if (failure) return
  const name = to.name
  if (typeof name !== 'string' || !VIEW_NAMES.includes(name as ViewType)) return
  const ui = useUiStore(pinia)
  if (ui.activeView !== (name as ViewType)) ui.activeView = name as ViewType
})

// ── Renderer error reporting ────────────────────────────────────────────────
// Without this, a component crash or an unhandled rejection in the desktop
// webview leaves an empty panel and no trace anywhere. Views are additionally
// wrapped in ErrorBoundary; this is the last line (and the only one that sees
// non-component errors).
const toast = useToastStore(pinia)

function currentView(): string | undefined {
  const name = router.currentRoute.value.name
  return typeof name === 'string' ? name : undefined
}

function describe(err: unknown): string {
  try {
    return errorMessage(err)
  } catch {
    return 'Unknown error'
  }
}

app.config.errorHandler = (err, instance, info) => {
  const message = describe(err)
  console.error('[vue]', err, info)
  try {
    toast.error(`Something went wrong: ${message}`)
  } catch {
    /* the toaster itself failed — reporting below still runs */
  }
  const component =
    (instance?.$options as { name?: string } | undefined)?.name ?? info
  reportClientError({
    message,
    stack: err instanceof Error ? err.stack : undefined,
    component,
    url: window.location.href,
    view: currentView(),
  })
}

window.addEventListener('error', (event) => {
  reportClientError({
    message: event.message || 'Unknown error',
    stack: event.error instanceof Error ? event.error.stack : undefined,
    component: 'window',
    url: window.location.href,
    view: currentView(),
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  reportClientError({
    message: describe(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
    component: 'promise',
    url: window.location.href,
    view: currentView(),
  })
})

// Desktop: if a foreign program squatted the default backend port, the shell
// relaunched the sidecar on a free one. Ask it for the real port BEFORE the
// first request can fire (mount triggers store fetches) — anything answered
// by a squatter at the default port must never see journal traffic.
// Mobile has no sidecar: its requests never touch HTTP, so skip the handshake.
async function mount() {
  if (isTauri && !isMobile) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      setBackendPort(await invoke<number>('get_backend_port'))
    } catch (e) {
      console.warn('[boot] could not read backend port from shell', e)
    }
  }
  app.mount('#app')
  // Boot-diagnostic trace (index.html badge, Android only).
  window.dispatchEvent(new CustomEvent('lifelogr-boot', { detail: 'mounted' }))
}
void mount()
