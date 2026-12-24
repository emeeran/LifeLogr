/** The shell end to end in happy-dom: routes, shortcuts, save prompt, drawer. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRouter, type AppRouter } from '../../navigation'
import { connectRouter, routes } from '../../router'
import { useEntriesStore } from '../../stores/entries'
import { useToastStore } from '../../stores/toast'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import type { EntryEditorProps } from '../entry/entryEditorHandle'

vi.mock('../../api/system', () => ({ getIntegrity: vi.fn(async () => null) }))

// Inert views and panels: this suite is about the shell, whatever state their
// ports are in.
const view = vi.hoisted(() => (name: string) => ({
  default: () => <div data-testid="view">{name}</div>,
}))
vi.mock('../calendar/CalendarGrid', () => view('calendar'))
vi.mock('../timeline/TimelineView', () => view('timeline'))
vi.mock('../notes/NotesView', () => view('notes'))
vi.mock('../media/MediaTimelineView', () => view('media'))
vi.mock('../trash/TrashView', () => view('trash'))
vi.mock('../settings/SettingsView', () => view('settings'))
vi.mock('../entry/EntryDetail', () => view('detail'))
vi.mock('../search/SearchPalette', () => ({ default: () => <div data-testid="palette" /> }))
vi.mock('../scribble/ScribblePad', () => ({ default: () => <div data-testid="scribble" /> }))
vi.mock('../entry/ContextDrawerPanel', () => ({
  default: ({ entryDate }: { entryDate: string }) => <div data-testid="context">{entryDate}</div>,
}))

const { save } = vi.hoisted(() => ({ save: vi.fn(async () => true) }))
vi.mock('../entry/EntryEditor', async () => {
  const { useEffect, useImperativeHandle } = await import('react')
  return {
    default: function EntryEditor({ ref, onLiveChange }: EntryEditorProps) {
      useImperativeHandle(ref, () => ({ save }) as never)
      useEffect(
        () => onLiveChange?.({ attachments: [], entryDate: '2026-12-24', entryId: 1 }),
        [onLiveChange],
      )
      return <div data-testid="editor" />
    },
  }
})

let router: AppRouter

async function mountAt(path: string) {
  router = connectRouter(createMemoryRouter(routes, { initialEntries: [path] }))
  render(<RouterProvider router={router} />)
  await screen.findByTestId('view')
}
const press = (key: string) =>
  act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true })))

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('lifelogr-memorial-title', 'false')
  resetStores(useUiStore, useToastStore, useEntriesStore)
  save.mockReset()
  save.mockResolvedValue(true)
})
afterEach(() => {
  router.dispose()
  installRouter(null, async () => true)
})

describe('AppShell', () => {
  it('redirects unknown paths to the Journal and shows the editor there only', async () => {
    await mountAt('/nope')
    expect(screen.getByTestId('view').textContent).toBe('calendar')
    expect(screen.getByTestId('editor')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Notes' }))
    await waitFor(() => expect(screen.getByTestId('view').textContent).toBe('notes'))
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(screen.getByRole('link', { name: 'Notes' }).getAttribute('aria-current')).toBe('page')
  })

  it('opens the palette with Ctrl+K and toggles zen mode with Ctrl+.', async () => {
    await mountAt('/calendar')
    press('k')
    expect(screen.getByTestId('palette')).toBeTruthy()
    press('.')
    expect(document.querySelector('main')!.style.display).toBe('none')
    expect(document.querySelector('nav')!.style.display).toBe('none')
    fireEvent.click(screen.getByText('Exit Zen'))
    expect(document.querySelector('main')!.style.display).toBe('')
  })

  it('save prompt: Save switches, a failed save stays', async () => {
    await mountAt('/calendar')
    act(() => {
      useUiStore.setState({ editorIsDirty: true })
      useUiStore.getState().requestEdit(7)
    })
    save.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(screen.queryByText('Save')).toBeNull())
    expect(useUiStore.getState().editingEntryId).toBe(-1)
    expect(useToastStore.getState().toasts[0].message).toContain('Save failed')

    act(() => void useUiStore.getState().requestEdit(7))
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(useUiStore.getState().editingEntryId).toBe(7))
  })

  it('the tool drawer replaces the main panel and gets the live editor state', async () => {
    await mountAt('/calendar')
    act(() => useUiStore.getState().toggleDrawer('context'))
    expect((await screen.findByTestId('context')).textContent).toBe('2026-12-24')
    expect(document.querySelector('main')!.style.display).toBe('none')
    act(() => useUiStore.getState().closeDrawer())
    expect(screen.queryByTestId('context')).toBeNull()
  })

  it('?crash=1 lands on the ErrorBoundary with the shell alive', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    router = connectRouter(createMemoryRouter(routes, { initialEntries: ['/?crash=1'] }))
    render(<RouterProvider router={router} />)
    expect(await screen.findByText('This view stopped rendering')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
})
