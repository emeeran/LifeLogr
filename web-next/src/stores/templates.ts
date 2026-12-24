import { create } from 'zustand'
import { templatesApi } from '../api/templates'
import type { TemplateCreate, TemplateResponse, TemplateUpdate } from '../types'
import { failStoreError } from './storeError'

interface TemplatesState {
  templates: TemplateResponse[]
  loading: boolean
  error: string | null
  fetchAll: () => Promise<void>
  create: (data: TemplateCreate) => Promise<TemplateResponse>
  update: (id: number, data: TemplateUpdate) => Promise<TemplateResponse>
  remove: (id: number) => Promise<void>
}

export const useTemplatesStore = create<TemplatesState>()((set) => {
  const fail = (fallback: string, e: unknown) =>
    failStoreError((error) => set({ error }), fallback, e)

  return {
    templates: [],
    loading: false,
    error: null,

    async fetchAll() {
      set({ loading: true })
      try {
        set({ templates: await templatesApi.list(), error: null })
      } catch (e: unknown) {
        fail('Failed to load templates', e)
      } finally {
        set({ loading: false })
      }
    },

    async create(data) {
      try {
        const t = await templatesApi.create(data)
        set((s) => ({
          templates: [...s.templates, t].sort((a, b) => a.name.localeCompare(b.name)),
        }))
        return t
      } catch (e: unknown) {
        fail('Failed to create template', e)
        throw e
      }
    },

    async update(id, data) {
      try {
        const t = await templatesApi.update(id, data)
        set((s) => ({ templates: s.templates.map((x) => (x.id === id ? t : x)) }))
        return t
      } catch (e: unknown) {
        fail('Failed to update template', e)
        throw e
      }
    },

    async remove(id) {
      try {
        await templatesApi.remove(id)
      } catch (e: unknown) {
        fail('Failed to delete template', e)
        throw e
      }
      set((s) => ({ templates: s.templates.filter((x) => x.id !== id) }))
    },
  }
})
