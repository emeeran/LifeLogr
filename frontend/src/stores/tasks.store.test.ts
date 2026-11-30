/**
 * Tasks store — flat list load/failure paths, optimistic-free update flow
 * (the server response replaces the local row), subtree-pruning remove,
 * reorder's persist-then-reload, smart-list counts, and error surfacing
 * (error ref + toast via failStoreError). e2e covers the happy CRUD flow;
 * these isolate the state transitions and failure no-op guarantees.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { TaskResponse } from '../types'

const { listTasks, createTask, updateTask, deleteTask, restoreTask, reorderTasks } =
  vi.hoisted(() => ({
    listTasks: vi.fn(),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    restoreTask: vi.fn(),
    reorderTasks: vi.fn(),
  }))
vi.mock('../api/tasks', () => ({
  listTasks,
  createTask,
  updateTask,
  deleteTask,
  restoreTask,
  reorderTasks,
}))

import { useTasksStore } from './tasks'
import { useToastStore } from './toast'

function task(id: number, overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id,
    uuid: null,
    title: `task ${id}`,
    notes: null,
    status: 'todo',
    priority: 'normal',
    start_date: null,
    due_date: null,
    completed_at: null,
    progress: null,
    parent_id: null,
    position: id,
    linked_entity_type: null,
    linked_entity_id: null,
    is_deleted: false,
    deleted_at: null,
    created_at: '2026-11-01T09:00:00',
    updated_at: '2026-11-01T09:00:00',
    ...overrides,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  listTasks.mockReset()
  createTask.mockReset()
  updateTask.mockReset()
  deleteTask.mockReset()
  restoreTask.mockReset()
  reorderTasks.mockReset()
})

describe('tasks store fetchAll', () => {
  it('loads the list with done tasks included by default', async () => {
    listTasks.mockResolvedValue([task(1), task(2, { status: 'done' })])

    const store = useTasksStore()
    await store.fetchAll()

    expect(listTasks).toHaveBeenCalledWith({ include_done: true, include_deleted: undefined })
    expect(store.tasks.map((t) => t.id)).toEqual([1, 2])
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('requests deleted tasks too when asked', async () => {
    listTasks.mockResolvedValue([task(1, { is_deleted: true, deleted_at: '2026-11-28T00:00:00' })])

    const store = useTasksStore()
    await store.fetchAll({ include_deleted: true })

    expect(listTasks).toHaveBeenCalledWith({ include_done: true, include_deleted: true })
    expect(store.tasks).toHaveLength(1)
  })

  it('toggles loading while the fetch is in flight', async () => {
    let release!: (v: TaskResponse[]) => void
    const pending = new Promise<TaskResponse[]>((res) => (release = res))
    listTasks.mockImplementationOnce(() => pending)

    const store = useTasksStore()
    const p = store.fetchAll()
    expect(store.loading).toBe(true)

    release([task(1)])
    await p
    expect(store.loading).toBe(false)
  })

  it('keeps the previous list and surfaces the error when the API fails', async () => {
    listTasks
      .mockResolvedValueOnce([task(1), task(2)])
      .mockRejectedValueOnce(new Error('network down'))

    const store = useTasksStore()
    await store.fetchAll()
    await store.fetchAll()

    expect(store.error).toBe('network down')
    // A failed reload must not half-write — the old rows survive.
    expect(store.tasks.map((t) => t.id)).toEqual([1, 2])
    expect(store.loading).toBe(false)
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Failed to load tasks: network down')
  })

  it('clears the error once a later fetch succeeds', async () => {
    listTasks
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([task(1)])

    const store = useTasksStore()
    await store.fetchAll()
    expect(store.error).toBe('network down')

    await store.fetchAll()
    expect(store.error).toBeNull()
    expect(store.tasks).toHaveLength(1)
  })
})

describe('tasks store create', () => {
  it('appends the server response to the list', async () => {
    listTasks.mockResolvedValue([task(1)])
    createTask.mockResolvedValue(task(2, { title: 'Write tests' }))

    const store = useTasksStore()
    await store.fetchAll()
    const created = await store.create({ title: 'Write tests' })

    expect(createTask).toHaveBeenCalledWith({ title: 'Write tests' })
    expect(created.id).toBe(2)
    expect(store.tasks.map((t) => t.title)).toEqual(['task 1', 'Write tests'])
    expect(store.error).toBeNull()
  })

  it('does not touch the list and rethrows when the create fails', async () => {
    listTasks.mockResolvedValue([task(1)])
    createTask.mockRejectedValue(new Error('validation failed'))

    const store = useTasksStore()
    await store.fetchAll()
    await expect(store.create({ title: '' })).rejects.toThrow('validation failed')

    expect(store.error).toBe('validation failed')
    expect(store.tasks.map((t) => t.id)).toEqual([1])
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Failed to create task: validation failed')
  })
})

describe('tasks store update', () => {
  it('replaces the matching row with the server response', async () => {
    listTasks.mockResolvedValue([task(1), task(2)])
    updateTask.mockResolvedValue(
      task(2, { status: 'done', completed_at: '2026-11-30T09:00:00' }),
    )

    const store = useTasksStore()
    await store.fetchAll()
    const updated = await store.update(2, { status: 'done' })

    expect(updateTask).toHaveBeenCalledWith(2, { status: 'done' })
    expect(updated.status).toBe('done')
    expect(store.tasks[1].status).toBe('done')
    expect(store.tasks[1].completed_at).toBe('2026-11-30T09:00:00')
    expect(store.error).toBeNull()
  })

  it('returns the response without appending when the id is not in the list', async () => {
    listTasks.mockResolvedValue([task(1)])
    updateTask.mockResolvedValue(task(9))

    const store = useTasksStore()
    await store.fetchAll()
    const updated = await store.update(9, { title: 'Orphan' })

    expect(updated.id).toBe(9)
    expect(store.tasks.map((t) => t.id)).toEqual([1])
  })

  it('rethrows and leaves the list untouched when the update fails', async () => {
    listTasks.mockResolvedValue([task(1), task(2)])
    updateTask.mockRejectedValue(new Error('conflict'))

    const store = useTasksStore()
    await store.fetchAll()
    await expect(store.update(2, { status: 'done' })).rejects.toThrow('conflict')

    expect(store.error).toBe('conflict')
    expect(store.tasks[1].status).toBe('todo')
  })
})

describe('tasks store toggleDone', () => {
  it('flips todo → done and lands the server-managed completed_at', async () => {
    listTasks.mockResolvedValue([task(1)])
    updateTask.mockResolvedValue(task(1, { status: 'done', completed_at: '2026-11-30T09:00:00' }))

    const store = useTasksStore()
    await store.fetchAll()
    await store.toggleDone(store.tasks[0])

    expect(updateTask).toHaveBeenCalledWith(1, { status: 'done' })
    expect(store.tasks[0].status).toBe('done')
    expect(store.tasks[0].completed_at).toBe('2026-11-30T09:00:00')
  })

  it('flips done → todo (unchecking)', async () => {
    listTasks.mockResolvedValue([task(1, { status: 'done', completed_at: '2026-11-30T09:00:00' })])
    updateTask.mockResolvedValue(task(1))

    const store = useTasksStore()
    await store.fetchAll()
    await store.toggleDone(store.tasks[0])

    expect(updateTask).toHaveBeenCalledWith(1, { status: 'todo' })
    expect(store.tasks[0].status).toBe('todo')
    expect(store.tasks[0].completed_at).toBeNull()
  })
})

describe('tasks store remove', () => {
  it('removes the task and its whole subtree from the list', async () => {
    listTasks.mockResolvedValue([
      task(1),
      task(2, { parent_id: 1, position: 1 }),
      task(3, { parent_id: 1, position: 2 }),
      task(4, { parent_id: 2, position: 1 }),
      task(5),
    ])
    deleteTask.mockResolvedValue(undefined)

    const store = useTasksStore()
    await store.fetchAll()
    await store.remove(1)

    expect(deleteTask).toHaveBeenCalledWith(1)
    // The backend soft-deletes the whole subtree, so the local prune must too
    // (grandchild 4 included) — orphans would render as ghost root rows.
    expect(store.tasks.map((t) => t.id)).toEqual([5])
    expect(store.error).toBeNull()
  })

  it('rethrows and keeps the list when the delete fails', async () => {
    listTasks.mockResolvedValue([task(1)])
    deleteTask.mockRejectedValue(new Error('forbidden'))

    const store = useTasksStore()
    await store.fetchAll()
    await expect(store.remove(1)).rejects.toThrow('forbidden')

    expect(store.error).toBe('forbidden')
    expect(store.tasks.map((t) => t.id)).toEqual([1])
    const toast = useToastStore()
    expect(toast.toasts.map((t) => t.message)).toContain('Failed to delete task: forbidden')
  })
})

describe('tasks store reorder', () => {
  it('persists the batch and reloads the list from the server', async () => {
    listTasks
      .mockResolvedValueOnce([task(1), task(2)])
      .mockResolvedValueOnce([task(2, { position: 1 }), task(1, { position: 2 })])
    reorderTasks.mockResolvedValue({ reordered: 2 })

    const store = useTasksStore()
    await store.fetchAll()
    await store.reorder([
      { id: 2, parent_id: null, position: 1 },
      { id: 1, parent_id: null, position: 2 },
    ])

    expect(reorderTasks).toHaveBeenCalledWith([
      { id: 2, parent_id: null, position: 1 },
      { id: 1, parent_id: null, position: 2 },
    ])
    expect(listTasks).toHaveBeenCalledTimes(2)
    expect(store.tasks.map((t) => t.id)).toEqual([2, 1])
    expect(store.error).toBeNull()
  })

  it('does not reload and rethrows when the reorder call fails', async () => {
    listTasks.mockResolvedValue([task(1), task(2)])
    reorderTasks.mockRejectedValue(new Error('cycle detected'))

    const store = useTasksStore()
    await store.fetchAll()
    await expect(
      store.reorder([{ id: 2, parent_id: null, position: 1 }]),
    ).rejects.toThrow('cycle detected')

    expect(listTasks).toHaveBeenCalledTimes(1)
    expect(store.error).toBe('cycle detected')
    expect(store.tasks.map((t) => t.id)).toEqual([1, 2])
  })
})

describe('tasks store restore', () => {
  it('delegates to the API without mutating the list (the caller reloads)', async () => {
    listTasks.mockResolvedValue([task(1)])
    restoreTask.mockResolvedValue(task(2))

    const store = useTasksStore()
    await store.fetchAll()
    await store.restore(2)

    expect(restoreTask).toHaveBeenCalledWith(2)
    expect(store.tasks.map((t) => t.id)).toEqual([1])
  })
})

describe('tasks store smart-list counts', () => {
  it('derives all / important / done counts from the loaded tasks', async () => {
    listTasks.mockResolvedValue([
      task(1),
      task(2, { status: 'done', completed_at: '2026-11-30T09:00:00' }),
      task(3, { priority: 'high' }),
      task(4, { priority: 'highest' }),
      task(5, { is_deleted: true, deleted_at: '2026-11-29T00:00:00' }),
    ])

    const store = useTasksStore()
    await store.fetchAll()

    expect(store.allCount).toBe(4) // the trashed task is excluded
    expect(store.importantCount).toBe(2)
    expect(store.doneCount).toBe(1)
  })
})

describe('tasks store flow', () => {
  it('load → create → check off → delete → reload ends with the server list', async () => {
    listTasks
      .mockResolvedValueOnce([task(1), task(2)])
      .mockResolvedValue([
        task(1, { status: 'done', completed_at: '2026-11-30T09:00:00' }),
        task(3, { title: 'New task' }),
      ])
    createTask.mockResolvedValue(task(3, { title: 'New task' }))
    updateTask.mockResolvedValue(task(1, { status: 'done', completed_at: '2026-11-30T09:00:00' }))
    deleteTask.mockResolvedValue(undefined)

    const store = useTasksStore()
    await store.fetchAll()
    expect(store.tasks).toHaveLength(2)

    await store.create({ title: 'New task' })
    expect(store.tasks.map((t) => t.title)).toEqual(['task 1', 'task 2', 'New task'])

    await store.toggleDone(store.tasks[0])
    expect(store.tasks[0].status).toBe('done')

    await store.remove(2)
    expect(store.tasks.map((t) => t.id)).toEqual([1, 3])

    await store.fetchAll()
    expect(store.tasks.map((t) => t.id)).toEqual([1, 3])
    expect(store.allCount).toBe(2)
    expect(store.doneCount).toBe(1)
    expect(store.error).toBeNull()
    expect(store.loading).toBe(false)
  })
})
