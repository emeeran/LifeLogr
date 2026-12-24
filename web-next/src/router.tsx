import type { ComponentType } from 'react'
import { createBrowserRouter, Navigate, useLocation, type RouteObject } from 'react-router-dom'
import App from './App'
import { confirm } from './composables/useConfirm'
import { installRouter, viewFromPath, type AppRouter, type ViewType } from './navigation'
import { useUiStore } from './stores/ui'

type ViewModule = { default: ComponentType }

/** One lazy chunk per view. */
const VIEWS: Record<ViewType, () => Promise<ViewModule>> = {
  calendar: () => import('./components/calendar/CalendarGrid'),
  timeline: () => import('./components/timeline/TimelineView'),
  notes: () => import('./components/notes/NotesView'),
  media: () => import('./components/media/MediaTimelineView'),
  trash: () => import('./components/trash/TrashView'),
  settings: () => import('./components/settings/SettingsView'),
}

/** A chunk that fails to load must land on the shell's ErrorBoundary, not on
 *  the router's own full-page error screen. */
async function loadView(load: () => Promise<ViewModule>): Promise<{ Component: ComponentType }> {
  try {
    return { Component: (await load()).default }
  } catch (e) {
    return {
      Component: () => {
        throw e
      },
    }
  }
}

/** `/` and unknown paths land on the Journal; query and hash are kept. */
function ToCalendar() {
  const { search, hash } = useLocation()
  return <Navigate to={{ pathname: '/calendar', search, hash }} replace />
}

export const routes: RouteObject[] = [
  {
    element: <App />,
    children: [
      ...Object.entries(VIEWS).map(([name, load]) => ({
        path: `/${name}`,
        lazy: () => loadView(load),
        // Show the shell at once while the first view's chunk loads.
        HydrateFallback: () => null,
      })),
      { path: '*', element: <ToCalendar /> },
    ],
  },
]

/**
 * Unsaved-edit guard: resolves true when the current page may be left.
 *
 * The editors hold their buffers locally (both autosave only after their
 * debounce fires, and notes autosave can be switched off), and both are
 * unmounted by a route change — so navigating away with unsaved edits used to
 * drop them silently. The editors mirror their dirty state into the ui store
 * (`editorIsDirty` / `notesEditorIsDirty`); this guard is the last line of
 * defence for the route-change path.
 *
 * Deliberately separate from AppShell's save-prompt overlay, which handles
 * entry→entry switches *within* the Journal view and never changes route, so
 * the two can't double-prompt for the same edit.
 */
async function confirmLeave(): Promise<boolean> {
  // Notes autosave: persist the pending window first — only edits that could
  // not be saved (or with autosave off: unsaved ones) warrant the prompt.
  await useUiStore.getState().flushNotesEditor()
  if (!useUiStore.getState().hasDirtyEditor) return true
  // Modal confirm via useConfirm (spec §9 ED9 — no native window.confirm).
  const leave = await confirm({
    title: 'Unsaved changes',
    message:
      'Leave this page and discard your changes? ' +
      'Click "Cancel" to stay and save first.',
    confirmLabel: 'Leave',
  })
  if (!leave) return false
  useUiStore.getState().clearDirtyEditors()
  return true
}

const BLOCKER = 'unsaved-edits'

/** Install the guard and the URL → `ui.activeView` sync on a router. */
export function connectRouter(router: AppRouter): AppRouter {
  // `navigateTo` (and so `ui.setView`) runs the guard before navigating.
  installRouter(router, confirmLeave)

  // Everything else — browser Back/Forward, a plain <Link> — is held by a
  // router blocker while the guard asks.
  const shouldBlock = () => useUiStore.getState().hasDirtyEditor
  router.getBlocker(BLOCKER, shouldBlock)
  let asking = false

  router.subscribe((state) => {
    // Mirror the URL into `ui.activeView` on every confirmed navigation so the
    // flag and the route can't drift. `state.location` only moves once a
    // navigation has completed; a blocked one leaves it alone.
    const view = viewFromPath(state.location.pathname)
    if (view && useUiStore.getState().activeView !== view) {
      useUiStore.setState({ activeView: view })
    }

    const blocker = state.blockers.get(BLOCKER)
    if (blocker?.state !== 'blocked' || asking) return
    asking = true
    void confirmLeave().then((leave) => {
      asking = false
      // Read it again: a newer navigation may have replaced the blocked one.
      const current = router.getBlocker(BLOCKER, shouldBlock)
      if (current.state !== 'blocked') return
      if (leave) current.proceed()
      else current.reset()
    })
  })
  return router
}

export function createAppRouter(): AppRouter {
  const router = connectRouter(createBrowserRouter(routes))
  const view = viewFromPath(router.state.location.pathname) ?? 'calendar'
  useUiStore.setState({ activeView: view })
  return router
}
