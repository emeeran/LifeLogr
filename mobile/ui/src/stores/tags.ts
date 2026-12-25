import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { TagResponse, TagCreate, TagUpdate } from '../types'
import { tagsApi } from '../api/tags'
import { errorMessage } from '../utils/errorMessage'
import { failStoreError } from './storeError'

export const useTagsStore = defineStore('tags', () => {
  const tags = ref<TagResponse[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)


  // Flat, not just roots: nested tags (e.g. from a Diarium import) must show
  // in the editor's tag picker and the timeline/calendar filters too. The
  // phone's store ignores the query and already returns every tag.
  async function fetchTree() {
    loading.value = true
    try {
      tags.value = await tagsApi.listAll()
      error.value = null
    } catch (e: unknown) {
      failStoreError(error, 'Failed to load tags', e)
    } finally {
      loading.value = false
    }
  }

  async function createTag(data: TagCreate) {
    try {
      const tag = await tagsApi.create(data)
      await fetchTree()
      return tag
    } catch (e: unknown) {
      // Creating a tag that already exists is a normal, harmless outcome of the
      // inline `#tag` autocomplete — refresh and move on without an error toast.
      const duplicate =
        ('status' in (e as object) && (e as { status?: number }).status === 409) ||
        /exist/i.test(errorMessage(e))
      if (duplicate) {
        await fetchTree()
        return null
      }
      failStoreError(error, 'Failed to create tag', e)
      throw e
    }
  }

  async function updateTag(id: number, data: TagUpdate) {
    try {
      const tag = await tagsApi.update(id, data)
      await fetchTree()
      return tag
    } catch (e: unknown) {
      failStoreError(error, 'Failed to update tag', e)
      throw e
    }
  }

  async function mergeTag(id: number, targetId: number) {
    try {
      const tag = await tagsApi.merge(id, targetId)
      await fetchTree()
      return tag
    } catch (e: unknown) {
      failStoreError(error, 'Failed to merge tags', e)
      throw e
    }
  }

  async function deleteUnused() {
    try {
      const { deleted } = await tagsApi.deleteUnused()
      await fetchTree()
      return deleted
    } catch (e: unknown) {
      failStoreError(error, 'Failed to delete unused tags', e)
      throw e
    }
  }

  async function deleteTag(id: number) {
    try {
      await tagsApi.delete(id)
    } catch (e: unknown) {
      failStoreError(error, 'Failed to delete tag', e)
      throw e
    }
    await fetchTree()
  }

  return {
    tags,
    loading,
    error,
    fetchAll: fetchTree,
    fetchTree,
    createTag,
    updateTag,
    mergeTag,
    deleteUnused,
    deleteTag,
  }
})
