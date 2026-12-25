/**
 * Tag-filter dropdown dismissal in CalendarGrid (T29): document listeners
 * while the menu is open, removed on close/unmount.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useEntriesStore } from '../../stores/entries'
import { useTagsStore } from '../../stores/tags'
import { useUiStore } from '../../stores/ui'
import { resetStores } from '../../test/stores'
import CalendarGrid from './CalendarGrid'

vi.mock('../../api/entries', async () => {
  const { makeEntriesApiMock } = await import('../../test/apiMocks')
  return { entriesApi: makeEntriesApiMock() }
})
vi.mock('../../api/tags', async () => {
  const { makeTagsApiMock } = await import('../../test/apiMocks')
  return {
    tagsApi: makeTagsApiMock({
      listAll: vi.fn(async () => [
        { id: 1, name: 'beach', parent_id: null, children: [], entry_count: 2 },
      ]),
    }),
  }
})

beforeEach(() => {
  localStorage.clear()
  resetStores(useUiStore, useEntriesStore, useTagsStore)
})

const tagButton = () => screen.getByRole('button', { name: 'Tags' })

async function mountWithOpenMenu() {
  const view = render(<CalendarGrid />)
  await act(async () => {})
  fireEvent.click(tagButton())
  // The dropdown lists the tag with its # prefix.
  expect(view.container.textContent).toContain('#beach')
  return view
}

describe('CalendarGrid tag-filter menu dismissal', () => {
  it('closes the menu on an outside pointerdown', async () => {
    const { container } = await mountWithOpenMenu()
    fireEvent.pointerDown(document.body)
    expect(container.textContent).not.toContain('#beach')
  })

  it('closes the menu on Escape', async () => {
    const { container } = await mountWithOpenMenu()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(container.textContent).not.toContain('#beach')
  })

  it('stays open for pointerdowns inside the menu root', async () => {
    const { container } = await mountWithOpenMenu()

    // A pointerdown on the trigger (inside the menu root) must not close it.
    fireEvent.pointerDown(tagButton())
    expect(container.textContent).toContain('#beach')

    // Same for a pointerdown on a row inside the dropdown itself.
    fireEvent.pointerDown(screen.getByRole('button', { name: '#beach' }))
    expect(container.textContent).toContain('#beach')
  })

  it('removes the document listeners on unmount', async () => {
    const { unmount } = await mountWithOpenMenu()
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    unmount()

    expect(removeSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true)
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function), true)
    removeSpy.mockRestore()
  })
})
