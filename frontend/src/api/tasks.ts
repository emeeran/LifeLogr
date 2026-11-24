import { request } from './client'
import type { TaskCreate, TaskResponse, TaskUpdate } from '../types'

export const createTask = (data: TaskCreate) =>
  request<TaskResponse>('/tasks', {
    method: 'POST',
    body: JSON.stringify(data),
  })

export interface ListTasksParams {
  status?: string
  include_done?: boolean
  include_deleted?: boolean
}

export const listTasks = (params: ListTasksParams = {}) => {
  const qs = new URLSearchParams()
  if (params.status) qs.set('status', params.status)
  if (params.include_done === false) qs.set('include_done', 'false')
  if (params.include_deleted) qs.set('include_deleted', 'true')
  const suffix = qs.toString() ? `?${qs}` : ''
  return request<TaskResponse[]>(`/tasks${suffix}`)
}

export const getTask = (id: number) => request<TaskResponse>(`/tasks/${id}`)

export const updateTask = (id: number, data: TaskUpdate) =>
  request<TaskResponse>(`/tasks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })

export const deleteTask = (id: number) =>
  request<void>(`/tasks/${id}`, { method: 'DELETE' })

export const restoreTask = (id: number) =>
  request<TaskResponse>(`/tasks/${id}/restore`, { method: 'POST' })

export const reorderTasks = (
  items: { id: number; parent_id: number | null; position: number }[],
) =>
  request<{ reordered: number }>('/tasks/reorder', {
    method: 'POST',
    body: JSON.stringify({ items }),
  })
