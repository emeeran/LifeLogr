import { createRouter, createWebHistory } from 'vue-router'
import { useUiStore } from './stores/ui'
import { useConfirm } from './composables/useConfirm'
import { isMobile } from './utils/runtime'

// Each lazy view gets its own loader function. Don't inline
// `isMobile ? import(a) : import(b)` in a route: Vite's build merges the two
// imports into one preload with a single dependency list, and the phone
// view's scoped CSS chunk is left out, so it renders unstyled (0.26.x Calendar).
const MobileCalendarView = () => import('./components/layout/mobile/MobileCalendarView.vue')
const CalendarGrid = () => import('./components/calendar/CalendarGrid.vue')
const MobileTimelineView = () => import('./components/layout/mobile/MobileTimelineView.vue')
const TimelineView = () => import('./components/timeline/TimelineView.vue')
const MobileNotesView = () => import('./components/notes/MobileNotesView.vue')
const NotesView = () => import('./components/notes/NotesView.vue')

const router = createRouter({
  history: createWebHistory(),
  routes: [
    // Desktop lands on the Journal month grid; the phone lands on its
    // day page (capture-first: today's entries + the compose FAB).
    { path: '/', redirect: isMobile ? '/today' : '/calendar' },
    {
      path: '/calendar',
      name: 'calendar',
      component: isMobile ? MobileCalendarView : CalendarGrid,
    },
    {
      path: '/timeline',
      name: 'timeline',
      component: isMobile ? MobileTimelineView : TimelineView,
    },
    // Phone-only surfaces: the day page (`?date=YYYY-MM-DD`) and the More
    // hub (search, media, trash, settings). Desktop has no route for them.
    ...(isMobile
      ? [
          {
            path: '/today',
            name: 'today',
            component: () => import('./components/layout/mobile/MobileTodayView.vue'),
          },
          {
            path: '/more',
            name: 'more',
            component: () => import('./components/layout/mobile/MobileMoreView.vue'),
          },
        ]
      : []),
    {
      path: '/notes',
      name: 'notes',
      // The mobile layout profile: single-column list + editor sheet (the
      // desktop two-pane tree rail squeezes into broken columns at 390px).
      component: isMobile ? MobileNotesView : NotesView,
    },
    {
      path: '/media',
      name: 'media',
      component: () => import('./components/media/MediaTimelineView.vue'),
    },
    {
      path: '/trash',
      name: 'trash',
      component: () => import('./components/trash/TrashView.vue'),
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./components/settings/SettingsView.vue'),
    },
    { path: '/:pathMatch(.*)*', redirect: isMobile ? '/today' : '/calendar' },
  ],
})

/**
 * Unsaved-edit guard.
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
router.beforeEach(async () => {
  const ui = useUiStore()
  // Notes autosave: persist the pending window first — only edits that could
  // not be saved (or with autosave off: unsaved ones) warrant the prompt.
  await ui.flushNotesEditor()
  if (!ui.hasDirtyEditor) return true
  // Modal confirm via useConfirm (spec §9 ED9 — no native window.confirm);
  // the guard awaits the hosted ConfirmDialogHost in App.vue.
  const { confirm } = useConfirm()
  const leave = await confirm({
    title: 'Unsaved changes',
    message:
      'Leave this page and discard your changes? ' +
      'Click "Cancel" to stay and save first.',
    confirmLabel: 'Leave',
  })
  if (!leave) return false
  ui.clearDirtyEditors()
  return true
})

export default router
