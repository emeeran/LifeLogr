import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

/**
 * Notebook deletes must never hide notes or sub-notebooks: a notebook whose
 * parent is not live is shown at the top level, and a note whose notebook is
 * not live is shown under Unfiled.
 */

// The tree is virtualized and has no height in jsdom; render every row.
vi.mock('@tanstack/vue-virtual', async () => {
  const { computed, unref } = await import('vue')
  return {
    useVirtualizer: (options: unknown) =>
      computed(() => {
        const count = (unref(options) as { count?: number } | undefined)?.count ?? 0
        const items = Array.from({ length: count }, (_, i) => ({
          key: i,
          index: i,
          start: i * 30,
          size: 30,
        }))
        return {
          getVirtualItems: () => items,
          getTotalSize: () => count * 30,
          measureElement: () => {},
          scrollToIndex: () => {},
        }
      }),
  }
})

vi.mock('../../api/notes', () => ({
  notesApi: {
    list: vi.fn(async () => ({ items: [], total: 0 })),
    search: vi.fn(async () => ({ items: [], total: 0 })),
    listFolders: vi.fn(async () => []),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    createFolder: vi.fn(),
    deleteFolder: vi.fn(),
    importMarkdownFile: vi.fn(),
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    listNoteMedia: vi.fn(async () => []),
    exportPageMarkdown: vi.fn(),
  },
}))

vi.mock('../../api/tags', () => ({
  tagsApi: {
    list: vi.fn(async () => []),
    listAll: vi.fn(async () => []),
    tree: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../../utils/fileDialog', () => ({
  pickFile: vi.fn(async () => null),
}))

beforeEach(() => {
  setActivePinia(createPinia())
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
  window.confirm = vi.fn(() => true)
})

describe('NotesView tree after a notebook delete', () => {
  it('shows orphaned notebooks at the top level and orphaned notes as Unfiled', async () => {
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.list).mockResolvedValue({
      items: [
        {
          id: 1,
          folder_id: 77, // notebook no longer in the live list
          parent_note_id: null,
          title: 'Stranded note',
          is_pinned: false,
          sort_order: 0,
          color: null,
          tags: [],
          updated_at: '2026-01-02T00:00:00',
        },
      ],
      total: 1,
    } as never)
    vi.mocked(notesApi.listFolders).mockResolvedValue([
      // parent 99 is deleted: this notebook must still appear, as a root.
      { id: 4, name: 'Orphan notebook', parent_id: 99, note_count: 0, color: null },
    ] as never)
    localStorage.removeItem('lifelogr-notes-rail-mode')

    const { default: NotesView } = await import('./NotesView.vue')
    const wrapper = mount(NotesView, {
      global: { plugins: [createPinia()], stubs: { NoteEditor: true, Teleport: true } },
    })
    await flushPromises()

    const vm = wrapper.vm as unknown as { unfiledNotes: { id: number }[] }
    expect(vm.unfiledNotes.map((n) => n.id)).toEqual([1])
    const rows = wrapper.findAll('.tree-row').map((r) => r.text())
    expect(rows.some((t) => t.includes('Orphan notebook'))).toBe(true)
    wrapper.unmount()
  })
})
