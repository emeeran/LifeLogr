import { create } from 'zustand'
import type { TagCreate, TagResponse, TagUpdate } from '../types'
import { tagsApi } from '../api/tags'
import { errorMessage } from '../utils/errorMessage'
import { failStoreError } from './storeError'

interface TagsState {
  tags: TagResponse[]
  loading: boolean
  error: string | null
  /** Alias of `fetchTree`. */
  fetchAll: () => Promise<void>
  fetchTree: () => Promise<void>
  /** Resolves null when the tag already existed (harmless, no toast). */
  createTag: (data: TagCreate) => Promise<TagResponse | null>
  updateTag: (id: number, data: TagUpdate) => Promise<TagResponse>
  mergeTag: (id: number, targetId: number) => ReturnType<typeof tagsApi.merge>
  deleteUnused: () => Promise<number>
  deleteTag: (id: number) => Promise<void>
}

export const useTagsStore = create<TagsState>()((set, get) => {
  const fail = (fallback: string, e: unknown) =>
    failStoreError((error) => set({ error }), fallback, e)

  return {
    tags: [],
    loading: false,
    error: null,

    fetchAll: () => get().fetchTree(),

    // Flat, not just roots: nested tags (e.g. from a Diarium import) must show
    // in the editor's tag picker and the timeline/calendar filters too.
    async fetchTree() {
      set({ loading: true })
      try {
        set({ tags: await tagsApi.listAll(), error: null })
      } catch (e: unknown) {
        fail('Failed to load tags', e)
      } finally {
        set({ loading: false })
      }
    },

    async createTag(data) {
      try {
        const tag = await tagsApi.create(data)
        await get().fetchTree()
        return tag
      } catch (e: unknown) {
        // Creating a tag that already exists is a normal, harmless outcome of the
        // inline `#tag` autocomplete — refresh and move on without an error toast.
        const duplicate =
          (typeof e === 'object' && e !== null && (e as { status?: number }).status === 409) ||
          /exist/i.test(errorMessage(e))
        if (duplicate) {
          await get().fetchTree()
          return null
        }
        fail('Failed to create tag', e)
        throw e
      }
    },

    async updateTag(id, data) {
      try {
        const tag = await tagsApi.update(id, data)
        await get().fetchTree()
        return tag
      } catch (e: unknown) {
        fail('Failed to update tag', e)
        throw e
      }
    },

    async mergeTag(id, targetId) {
      try {
        const tag = await tagsApi.merge(id, targetId)
        await get().fetchTree()
        return tag
      } catch (e: unknown) {
        fail('Failed to merge tags', e)
        throw e
      }
    },

    async deleteUnused() {
      try {
        const { deleted } = await tagsApi.deleteUnused()
        await get().fetchTree()
        return deleted
      } catch (e: unknown) {
        fail('Failed to delete unused tags', e)
        throw e
      }
    },

    async deleteTag(id) {
      try {
        await tagsApi.delete(id)
      } catch (e: unknown) {
        fail('Failed to delete tag', e)
        throw e
      }
      await get().fetchTree()
    },
  }
})
