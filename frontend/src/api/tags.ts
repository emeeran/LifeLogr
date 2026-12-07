import { request } from './client'
import type { TagResponse, TagCreate, TagUpdate } from '../types'

export const tagsApi = {
  create(data: TagCreate): Promise<TagResponse> {
    return request('/tags', { method: 'POST', body: JSON.stringify(data) })
  },

  list(): Promise<TagResponse[]> {
    return request('/tags')
  },

  /** Every tag, nested ones included (the tag manager's list). */
  listAll(): Promise<TagResponse[]> {
    return request('/tags?flat=true')
  },

  merge(id: number, targetId: number): Promise<TagResponse> {
    return request(`/tags/${id}/merge`, {
      method: 'POST',
      body: JSON.stringify({ target_id: targetId }),
    })
  },

  deleteUnused(): Promise<{ deleted: number }> {
    return request('/tags/unused', { method: 'DELETE' })
  },

  tree(): Promise<TagResponse[]> {
    return request('/tags/tree')
  },

  update(id: number, data: TagUpdate): Promise<TagResponse> {
    return request(`/tags/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  },

  delete(id: number): Promise<void> {
    return request(`/tags/${id}`, { method: 'DELETE' })
  },
}
