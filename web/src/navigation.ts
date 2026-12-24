/**
 * Navigation from outside React (stores, plain functions). `router.tsx`
 * installs the live router here; nothing below imports a route component, so
 * stores stay importable in unit tests without pulling in the views.
 */
import type { createBrowserRouter } from 'react-router-dom'

export type AppRouter = ReturnType<typeof createBrowserRouter>

/** Every view; the name doubles as its path (`/calendar`). MUST stay in
 *  lockstep with the routes in router.tsx. */
export const VIEW_NAMES = ['calendar', 'timeline', 'notes', 'media', 'trash', 'settings'] as const
export type ViewType = (typeof VIEW_NAMES)[number]

let router: AppRouter | null = null
let guard: () => Promise<boolean> = async () => true

export function installRouter(instance: AppRouter | null, leaveGuard: () => Promise<boolean>): void {
  router = instance
  guard = leaveGuard
}

export function viewFromPath(pathname: string): ViewType | undefined {
  return VIEW_NAMES.find((name) => pathname === `/${name}` || pathname === `/${name}/`)
}

/** The current route's name (`router.currentRoute.value.name`). */
export function currentView(): ViewType | undefined {
  return viewFromPath(router ? router.state.location.pathname : window.location.pathname)
}

/**
 * Navigate to a path (`router.push`). Runs the unsaved-edit guard first and
 * resolves true once the target is showing — including when it already was —
 * or false when the user chose to stay or a newer navigation took over.
 */
export async function navigateTo(to: string): Promise<boolean> {
  if (!router) return true // unit tests without a router
  const { pathname, search, hash } = router.state.location
  // Already there: no guard, no history entry.
  if (`${pathname}${search}${hash}` === to) return true
  if (!(await guard())) return false
  await router.navigate(to)
  return router.state.location.pathname === to.replace(/[?#].*$/, '')
}
