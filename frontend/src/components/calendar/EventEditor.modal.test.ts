import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { EventResponse } from '../../types'

/**
 * EventEditor modal semantics + light-mode contrast (T27/T28): the editor is
 * a Teleport overlay, so it must carry the app's own modal bar —
 * role="dialog", aria-modal, the useModalFocus focus trap, Esc-to-close
 * (guarded by the delete confirm) — and its inputs must use theme tokens,
 * not the always-dark sidebar teal that swallowed near-black text.
 */

vi.mock('../../api/events', () => ({
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  getEvent: vi.fn(async () => makeEvent()),
  listEventOccurrences: vi.fn(async () => []),
  listDeletedEvents: vi.fn(async () => []),
  restoreEvent: vi.fn(),
}))

function makeEvent(overrides: Partial<EventResponse> = {}): EventResponse {
  return {
    id: 7,
    uuid: null,
    title: 'Dentist',
    description: null,
    start_at: '2026-11-30T09:00:00',
    end_at: null,
    all_day: false,
    color: null,
    recurrence: null,
    interval: 1,
    weekdays: null,
    until: null,
    notify_at: null,
    notified_at: null,
    is_deleted: false,
    created_at: '2026-11-01T00:00:00',
    updated_at: '2026-11-01T00:00:00',
    ...overrides,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})

async function mountEditor(props: Record<string, unknown> = {}) {
  const { default: EventEditor } = await import('./EventEditor.vue')
  // attachTo: happy-dom's focus() only lands on connected elements — a
  // detached mount leaves document.activeElement on <body>.
  const wrapper = mount(EventEditor, {
    props,
    attachTo: document.body,
    global: {
      plugins: [createPinia()],
      stubs: { Teleport: true, ConfirmDialog: true },
    },
  })
  await flushPromises()
  return wrapper
}

describe('EventEditor modal semantics (T28)', () => {
  it('renders as a dialog with aria-modal and a label', async () => {
    const wrapper = await mountEditor({ date: '2026-11-30' })
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBe('New Event')
    wrapper.unmount()
  })

  it('focuses the title input on open (typing starts there)', async () => {
    const wrapper = await mountEditor({ date: '2026-11-30' })
    const title = wrapper.find('input[placeholder="Event title"]')
    expect(document.activeElement).toBe(title.element)
    wrapper.unmount()
  })

  it('closes on Escape from inside the dialog', async () => {
    const wrapper = await mountEditor({ date: '2026-11-30' })
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('Escape while the delete confirm is open closes only the confirm', async () => {
    const wrapper = await mountEditor({ eventId: 7 })
    // The footer Delete button only renders for an existing event.
    const deleteBtn = wrapper.findAll('button').find((b) => b.text() === 'Delete')
    expect(deleteBtn).toBeDefined()
    await deleteBtn!.trigger('click')
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps Tab focus inside the dialog', async () => {
    const wrapper = await mountEditor({ date: '2026-11-30' })
    const dialog = wrapper.find('[role="dialog"]').element
    await wrapper.find('input[placeholder="Event title"]').trigger('keydown', {
      key: 'Tab',
    })
    expect(dialog.contains(document.activeElement)).toBe(true)
    await wrapper
      .find('input[placeholder="Event title"]')
      .trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })
})

describe('EventEditor input theming (T27)', () => {
  it('uses surface tokens for the title and date/time inputs, not the sidebar teal', async () => {
    const wrapper = await mountEditor({ date: '2026-11-30' })
    for (const input of [
      wrapper.find('input[placeholder="Event title"]'),
      wrapper.find('input[type="date"]'),
      wrapper.find('input[type="time"]'),
      wrapper.find('textarea'),
    ]) {
      expect(input.classes()).toContain('bg-surface')
      expect(input.classes()).not.toContain('bg-sidebar')
      expect(input.classes()).toContain('text-text-primary')
      expect(input.classes()).not.toContain('text-white')
    }
    wrapper.unmount()
  })
})
