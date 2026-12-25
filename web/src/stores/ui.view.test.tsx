/**
 * Route ↔ `ui.activeView` sync (the former desync let "open entry" from
 * Timeline/Media/search render the journal editor over the wrong view, and
 * browser Back/Forward swapped the URL without updating the sidebar), plus the
 * unsaved-edit guard on every way out of a view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryRouter } from 'react-router-dom'
import { currentView, installRouter, VIEW_NAMES, type AppRouter } from '../navigation'
import { connectRouter } from '../router'
import { live, resetStores } from '../test/stores'
import { useUiStore } from './ui'

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }))
vi.mock('../composables/useConfirm', async (original) => ({
  ...(await original<typeof import('../composables/useConfirm')>()),
  confirm,
}))

let router: AppRouter
const ui = live(useUiStore)

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore)
  confirm.mockReset()
  confirm.mockResolvedValue(true)
  // The real guard and sync on a memory router with inert views.
  router = connectRouter(
    createMemoryRouter(
      VIEW_NAMES.map((name) => ({ path: `/${name}`, element: null })),
      { initialEntries: ['/calendar'] },
    ),
  )
})
afterEach(() => {
  router.dispose()
  installRouter(null, async () => true)
})

describe('view ↔ route sync', () => {
  it('setView drives the route (the Timeline/Media/search jump path)', async () => {
    expect(await ui.setView('notes')).toBe(true)
    expect(currentView()).toBe('notes')
    expect(ui.activeView).toBe('notes')
    expect(localStorage.getItem('lifelogr-view')).toBe('notes')
  })

  it('setView is a no-op when already on the view, even with unsaved edits', async () => {
    ui.editorIsDirty = true
    expect(await ui.setView('calendar')).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(ui.activeView).toBe('calendar')
  })

  it('a URL navigation (Back/Forward/deep link) syncs the view flag', async () => {
    await router.navigate('/timeline')
    expect(ui.activeView).toBe('timeline')
    await router.navigate(-1)
    await vi.waitFor(() => expect(ui.activeView).toBe('calendar'))
  })
})

describe('unsaved-edit guard', () => {
  it('cancelling the prompt keeps the view and the edits', async () => {
    ui.editorIsDirty = true
    confirm.mockResolvedValue(false)
    expect(await ui.setView('notes')).toBe(false)
    expect(currentView()).toBe('calendar')
    expect(ui.activeView).toBe('calendar')
    expect(ui.editorIsDirty).toBe(true)
  })

  it('leaving clears the dirty flags and asks once', async () => {
    ui.editorIsDirty = true
    expect(await ui.setView('notes')).toBe(true)
    expect(ui.hasDirtyEditor).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('holds browser Back the same way', async () => {
    await router.navigate('/notes')
    ui.notesEditorIsDirty = true
    confirm.mockResolvedValueOnce(false)
    void router.navigate(-1)
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(currentView()).toBe('notes')

    void router.navigate(-1)
    await vi.waitFor(() => expect(currentView()).toBe('calendar'))
    expect(ui.hasDirtyEditor).toBe(false)
  })

  it('a notes flush that saves everything navigates without asking', async () => {
    await ui.setView('notes')
    ui.notesEditorIsDirty = true
    ui.setNotesEditorFlush(async () => {
      ui.notesEditorIsDirty = false
    })
    expect(await ui.setView('media')).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    ui.setNotesEditorFlush(null)
  })
})
