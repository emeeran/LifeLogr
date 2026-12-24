import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

/**
 * Mobile Notes list: root-only notebook chips whose filter covers the
 * subtree, an Unfiled chip, sortable rows, and ?note= in the URL when a note
 * opens (so Android back closes the sheet).
 */

const route = reactive<{ query: Record<string, string> }>({ query: {} })
const push = vi.fn(async () => {})
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => route,
  useRouter: () => ({ push, replace: vi.fn(async () => {}), back: vi.fn() }),
  onBeforeRouteLeave: vi.fn(),
}))

const items = [
  { id: 1, title: 'Root note', folder_id: 10, updated_at: '2026-01-03', created_at: '2026-01-01' },
  { id: 2, title: 'Deep note', folder_id: 11, updated_at: '2026-01-02', created_at: '2026-01-02' },
  { id: 3, title: 'Loose note', folder_id: null, updated_at: '2026-01-01', created_at: '2026-01-03' },
].map((n) => ({ body_snippet: '', is_pinned: false, is_encrypted: false, color: null, tags: [], ...n }))
const folders = [
  { id: 10, name: 'Work', parent_id: null, color: null, sort_order: 0, note_count: 1 },
  { id: 11, name: 'Sub', parent_id: 10, color: null, sort_order: 0, note_count: 1 },
]
vi.mock('../../api/notes', () => ({
  notesApi: {
    list: vi.fn(async () => ({ items, total: items.length, offset: 0, limit: 100 })),
    listFolders: vi.fn(async () => folders),
    search: vi.fn(),
    get: vi.fn(async (id: number) => ({ ...items.find((n) => n.id === id), body: '', pages: [] })),
    backlinks: vi.fn(async () => []),
  },
}))
vi.mock('../../api/tags', () => ({ tagsApi: { list: vi.fn(async () => []) } }))

beforeEach(() => {
  setActivePinia(createPinia())
  route.query = {}
  push.mockClear()
  localStorage.removeItem('lifelogr-notes-sort')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

async function mountView() {
  const { default: View } = await import('./MobileNotesView.vue')
  const w = mount(View, {
    global: {
      plugins: [createPinia()],
      stubs: { NoteEditor: true, Teleport: true, NoteCardList: false },
    },
  })
  await flushPromises()
  return w
}

const chipTexts = (w: Awaited<ReturnType<typeof mountView>>) =>
  w.findAll('.chip').map((c) => c.text().replace(/\s+/g, ' '))

describe('MobileNotesView', () => {
  it('shows All, Unfiled and root notebooks only, with subtree counts', async () => {
    const w = await mountView()
    expect(chipTexts(w)).toEqual(['All 3', 'Unfiled 1', 'Work 2'])
    w.unmount()
  })

  it('filters a root chip to its whole subtree, and Unfiled to loose notes', async () => {
    const w = await mountView()
    const vm = w.vm as unknown as { visibleNotes: { id: number }[] }
    await w.findAll('.chip')[2].trigger('click')
    expect(vm.visibleNotes.map((n) => n.id)).toEqual([1, 2])
    await w.findAll('.chip')[1].trigger('click')
    expect(vm.visibleNotes.map((n) => n.id)).toEqual([3])
    w.unmount()
  })

  it('cycles the sort order from the header', async () => {
    const w = await mountView()
    const vm = w.vm as unknown as { visibleNotes: { id: number }[] }
    expect(vm.visibleNotes.map((n) => n.id)).toEqual([1, 2, 3]) // last edited
    await w.find('button[aria-label^="Sort:"]').trigger('click') // created
    expect(vm.visibleNotes.map((n) => n.id)).toEqual([3, 2, 1])
    await w.find('button[aria-label^="Sort:"]').trigger('click') // title
    expect(vm.visibleNotes.map((n) => n.id)).toEqual([2, 3, 1])
    w.unmount()
  })

  it('puts the open note in the URL so back closes the sheet', async () => {
    const w = await mountView()
    const vm = w.vm as unknown as { openNote: (id: number) => Promise<void> }
    await vm.openNote(2)
    expect(push).toHaveBeenCalledWith({ query: { note: '2' } })
    w.unmount()
  })
})
