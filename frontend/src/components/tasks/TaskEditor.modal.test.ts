import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { TaskResponse } from '../../types'

/**
 * TaskEditor modal semantics (T28) + input theming (T27): the editor used to
 * be a bare Teleport + fixed overlay — no role="dialog", no focus trap, no
 * Esc handler, no initial focus. It now carries the app's own modal bar
 * (useModalFocus, SearchPalette pattern) and theme-token inputs.
 */

vi.mock('../../api/tasks', () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  getTask: vi.fn(),
  listTasks: vi.fn(async () => []),
  restoreTask: vi.fn(),
  reorderTasks: vi.fn(),
}))

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: 5,
    uuid: null,
    parent_id: null,
    title: 'Ship the modal fix',
    notes: null,
    status: 'todo',
    priority: 'normal',
    progress: null,
    start_date: null,
    due_date: null,
    completed_at: null,
    position: 1,
    linked_entity_type: null,
    linked_entity_id: null,
    is_deleted: false,
    deleted_at: null,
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
  const { default: TaskEditor } = await import('./TaskEditor.vue')
  // attachTo: happy-dom's focus() only lands on connected elements — a
  // detached mount leaves document.activeElement on <body>.
  const wrapper = mount(TaskEditor, {
    props,
    attachTo: document.body,
    global: { plugins: [createPinia()], stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

describe('TaskEditor modal semantics (T28)', () => {
  it('renders as a dialog with aria-modal and a label', async () => {
    const wrapper = await mountEditor()
    const dialog = wrapper.find('[role="dialog"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-label')).toBe('New Task')
    wrapper.unmount()
  })

  it('labels an open task as Edit Task', async () => {
    const wrapper = await mountEditor({ task: makeTask() })
    expect(wrapper.find('[role="dialog"]').attributes('aria-label')).toBe('Edit Task')
    wrapper.unmount()
  })

  it('focuses the title input on open (typing starts there)', async () => {
    const wrapper = await mountEditor()
    const title = wrapper.find('input[placeholder="Task title"]')
    expect(document.activeElement).toBe(title.element)
    wrapper.unmount()
  })

  it('closes on Escape from inside the dialog', async () => {
    const wrapper = await mountEditor()
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps Tab focus inside the dialog', async () => {
    const wrapper = await mountEditor()
    const dialog = wrapper.find('[role="dialog"]').element
    const title = wrapper.find('input[placeholder="Task title"]')
    await title.trigger('keydown', { key: 'Tab' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    await title.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })
})

describe('TaskEditor input theming (T27)', () => {
  it('uses surface tokens for every field, not the sidebar teal', async () => {
    const wrapper = await mountEditor()
    const fields = [
      ...wrapper.findAll('input[type="text"], input:not([type])'),
      ...wrapper.findAll('select'),
      ...wrapper.findAll('input[type="date"]'),
      ...wrapper.findAll('textarea'),
    ]
    // Title, status, priority, start, due, notes — six themed fields.
    expect(fields.length).toBeGreaterThanOrEqual(6)
    for (const field of fields) {
      expect(field.classes()).toContain('bg-surface')
      expect(field.classes()).not.toContain('bg-sidebar')
    }
    wrapper.unmount()
  })
})
