/**
 * Tag-filter dropdown dismissal in CalendarGrid (T29).
 *
 * The `v-if="showTagMenu"` panel only stopped click propagation — outside
 * pointerdowns and Escape never closed it. The grid now uses the codebase's
 * popover pattern (NoteColorPicker / FolderMovePicker): document listeners
 * while open, removed on close/unmount.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

vi.mock('../../api/entries', () => ({
  entriesApi: {
    calendarMonth: vi.fn(async () => []),
    list: vi.fn(async () => ({ items: [], total: 0 })),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../../api/tags', () => ({
  tagsApi: {
    list: vi.fn(async () => []),
    tree: vi.fn(async () => [
      { id: 1, name: 'beach', parent_id: null, children: [], entry_count: 2 },
    ]),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../../api/events', () => ({
  createEvent: vi.fn(),
  listEventOccurrences: vi.fn(async () => []),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  restoreEvent: vi.fn(),
  listDeletedEvents: vi.fn(async () => []),
}))

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
  }
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function mountGrid() {
  const { default: CalendarGrid } = await import('./CalendarGrid.vue')
  wrapper = mount(CalendarGrid, {
    global: {
      plugins: [createPinia()],
      stubs: { GoToDateModal: true, Teleport: true },
    },
  })
  await flushPromises()
  return wrapper
}

/** The Tags trigger button — the first button in the tag-filter row. */
function tagButton(w: VueWrapper) {
  return w.findAll('button').find((b) => b.text().includes('Tags'))!
}

async function openMenu(w: VueWrapper) {
  await tagButton(w).trigger('click')
  // The dropdown lists the tag with its # prefix.
  expect(w.text()).toContain('#beach')
}

describe('CalendarGrid tag-filter menu dismissal', () => {
  it('closes the menu on an outside pointerdown', async () => {
    const w = await mountGrid()
    await openMenu(w)

    document.body.dispatchEvent(
      new Event('pointerdown', { bubbles: true, cancelable: true }),
    )
    await nextTick()

    expect(w.text()).not.toContain('#beach')
  })

  it('closes the menu on Escape', async () => {
    const w = await mountGrid()
    await openMenu(w)

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    await nextTick()

    expect(w.text()).not.toContain('#beach')
  })

  it('stays open for pointerdowns inside the menu root', async () => {
    const w = await mountGrid()
    await openMenu(w)

    // A pointerdown on the trigger (inside the menu root) must not close it.
    tagButton(w).element.dispatchEvent(
      new Event('pointerdown', { bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect(w.text()).toContain('#beach')

    // Same for a pointerdown on a row inside the dropdown itself.
    const row = w.findAll('button').find((b) => b.text() === '#beach')
    row!.element.dispatchEvent(
      new Event('pointerdown', { bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect(w.text()).toContain('#beach')
  })

  it('removes the document listeners on unmount', async () => {
    const w = await mountGrid()
    await openMenu(w)
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    w.unmount()

    expect(removeSpy).toHaveBeenCalledWith(
      'pointerdown',
      expect.any(Function),
      true,
    )
    expect(removeSpy).toHaveBeenCalledWith(
      'keydown',
      expect.any(Function),
      true,
    )
  })
})
