import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as tasksApi from '../api/tasks'
import type { TaskCreate, TaskResponse, TaskStatus, TaskUpdate } from '../types'
import { failStoreError } from './storeError'

/**
 * Tasks store — flat server list + client-side tree assembly (useTaskTree).
 * Smart-List counts (All / Important / In progress / Done) are computed.
 */
export const useTasksStore = defineStore('tasks', () => {
  const tasks = ref<TaskResponse[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchAll(opts: { include_deleted?: boolean } = {}) {
    loading.value = true
    try {
      tasks.value = await tasksApi.listTasks({
        include_done: true,
        include_deleted: opts.include_deleted,
      })
      error.value = null
    } catch (e: unknown) {
      failStoreError(error, 'Failed to load tasks', e)
    } finally {
      loading.value = false
    }
  }

  async function create(data: TaskCreate): Promise<TaskResponse> {
    try {
      const t = await tasksApi.createTask(data)
      tasks.value.push(t)
      return t
    } catch (e: unknown) {
      failStoreError(error, 'Failed to create task', e)
      throw e
    }
  }

  async function update(id: number, data: TaskUpdate): Promise<TaskResponse> {
    try {
      const t = await tasksApi.updateTask(id, data)
      const i = tasks.value.findIndex((x) => x.id === id)
      if (i !== -1) tasks.value[i] = t
      return t
    } catch (e: unknown) {
      failStoreError(error, 'Failed to update task', e)
      throw e
    }
  }

  /** Checkoff helper: toggles done, which drives completed_at server-side. */
  async function toggleDone(task: TaskResponse) {
    const next: TaskStatus = task.status === 'done' ? 'todo' : 'done'
    return update(task.id, { status: next })
  }

  async function remove(id: number) {
    try {
      await tasksApi.deleteTask(id)
      // The backend soft-deletes the whole subtree, so drop every descendant,
      // not just direct children — one-level pruning left grandchildren as
      // ghost root rows until the next full fetch (useTaskTree renders
      // orphans as roots).
      const dead = new Set<number>([id])
      let grew = true
      while (grew) {
        grew = false
        for (const t of tasks.value) {
          if (t.parent_id != null && dead.has(t.parent_id) && !dead.has(t.id)) {
            dead.add(t.id)
            grew = true
          }
        }
      }
      tasks.value = tasks.value.filter((t) => !dead.has(t.id))
    } catch (e: unknown) {
      failStoreError(error, 'Failed to delete task', e)
      throw e
    }
  }

  async function restore(id: number) {
    await tasksApi.restoreTask(id)
  }

  async function reorder(
    items: { id: number; parent_id: number | null; position: number }[],
  ) {
    try {
      await tasksApi.reorderTasks(items)
      await fetchAll()
    } catch (e: unknown) {
      failStoreError(error, 'Failed to reorder tasks', e)
      throw e
    }
  }

  // ── Smart Lists (EPIM parity) ──
  const allCount = computed(() => tasks.value.filter((t) => !t.is_deleted).length)
  // Deleted rows ride along whenever the trash view loads into this store —
  // the smart-list counts must describe the live list, not the trash.
  const importantCount = computed(
    () =>
      tasks.value.filter(
        (t) => !t.is_deleted && (t.priority === 'high' || t.priority === 'highest'),
      ).length,
  )
  const doneCount = computed(
    () => tasks.value.filter((t) => !t.is_deleted && t.status === 'done').length,
  )

  return {
    tasks,
    loading,
    error,
    fetchAll,
    create,
    update,
    toggleDone,
    remove,
    restore,
    reorder,
    allCount,
    importantCount,
    doneCount,
  }
})
