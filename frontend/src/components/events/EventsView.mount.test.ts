import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

/**
 * Mount smoke test for the Event Scheduling module — events are fully split
 * from the Journal calendar, so the schedule grid is the surface that renders
 * event occurrences.
 */

vi.mock('../../api/events', () => ({
  createEvent: vi.fn(),
  listEventOccurrences: vi.fn(async () => []),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  restoreEvent: vi.fn(),
  listDeletedEvents: vi.fn(async () => []),
}))

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.setItem('lifelogr-events-mode', 'grid')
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

describe('EventsView month grid', () => {
  it('renders event occurrences in their day cells', async () => {
    const { listEventOccurrences } = await import('../../api/events')
    const now = new Date()
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-10`
    vi.mocked(listEventOccurrences).mockResolvedValue([
      {
        event_id: 1,
        title: 'Quarterly Review',
        color: '#22c55e',
        all_day: false,
        occurrence_start: `${day}T10:00:00`,
        occurrence_end: `${day}T11:00:00`,
      },
    ])

    const { default: EventsView } = await import('./EventsView.vue')
    const wrapper = mount(EventsView, {
      global: {
        plugins: [createPinia()],
        stubs: { GoToDateModal: true, Teleport: true },
      },
    })
    await flushPromises()

    expect(wrapper.vm).toBeTruthy()
    expect(wrapper.text()).toContain('Quarterly Review')
    wrapper.unmount()
  })
})
