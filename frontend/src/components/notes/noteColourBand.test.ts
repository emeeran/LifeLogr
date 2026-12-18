/**
 * Note colour labels as bands (Settings → Appearance → Note colour labels).
 *
 * Default "dot" keeps the original markers; "band" draws a tinted band behind
 * notebook and note names in the tree, note cards, every page tab (leaf) and
 * the open note's title.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { NOTE_COLOUR_STYLE_KEY } from '../../composables/useNoteColourStyle'
import { useNotesStore } from '../../stores/notes'
import type { NoteListItem, NoteResponse } from '../../types'

// The tree and card list are virtualized and have no height in jsdom; render
// every row so the assertions see real rows.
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
vi.mock('../../utils/fileDialog', () => ({ pickFile: vi.fn(async () => null) }))

const ROSE = '#e11d48'
const SKY = '#0284c7'

function makeNote(over: Partial<NoteResponse> = {}): NoteResponse {
  return {
    id: 1,
    folder_id: 3,
    parent_note_id: null,
    title: 'Plans',
    body: '',
    is_pinned: false,
    color: null,
    is_encrypted: false,
    encrypted_at: null,
    tags: [],
    pages: [
      {
        id: 10,
        note_id: 1,
        title: 'Ideas',
        body: '',
        sort_order: 0,
        color: SKY,
        created_at: '2026-01-02T00:00:00',
        updated_at: '2026-01-02T00:00:00',
      },
    ],
    sort_order: 0,
    created_at: '2026-01-02T00:00:00',
    updated_at: '2026-01-02T00:00:00',
    ...over,
  }
}

function setStyle(style: 'dot' | 'band' | null) {
  if (style === null) localStorage.removeItem(NOTE_COLOUR_STYLE_KEY)
  else localStorage.setItem(NOTE_COLOUR_STYLE_KEY, style)
}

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
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
})
afterEach(() => setStyle(null))

describe('NotePageTabs colour bands', () => {
  async function mountTabs() {
    const { default: NotePageTabs } = await import('./NotePageTabs.vue')
    const store = useNotesStore()
    store.folders = [{ id: 3, name: 'Work', parent_id: null, color: ROSE }] as never
    return mount(NotePageTabs, {
      props: { note: makeNote(), activePageId: null },
      global: { stubs: { Teleport: true } },
    })
  }

  it('keeps dots and plain tabs by default', async () => {
    setStyle(null)
    const w = await mountTabs()
    expect(w.findAll('.ptab-dot')).toHaveLength(1)
    expect(w.findAll('.ptab.tinted')).toHaveLength(0)
  })

  it('bands every leaf, and the Main tab in the note’s notebook colour', async () => {
    setStyle('band')
    const w = await mountTabs()
    const tabs = w.findAll('.ptab')
    expect(w.findAll('.ptab-dot')).toHaveLength(0)
    // Main tab: the note has no colour of its own, so it takes the notebook's.
    expect(tabs[0].classes()).toContain('tinted')
    expect(tabs[0].attributes('style')).toContain(ROSE)
    // The page keeps its own colour.
    expect(tabs[1].classes()).toContain('tinted')
    expect(tabs[1].attributes('style')).toContain(SKY)
  })
})

describe('NoteCardList colour bands', () => {
  const item = { ...makeNote({ color: ROSE }), body_snippet: '' } as unknown as NoteListItem

  async function mountList() {
    const { default: NoteCardList } = await import('./NoteCardList.vue')
    return mount(NoteCardList, { props: { notes: [item], activeId: null } })
  }

  it('only tints cards in band mode', async () => {
    setStyle('dot')
    const dot = await mountList()
    await flushPromises()
    const plain = dot.find('.note-card')
    expect(plain.exists()).toBe(true)
    expect(plain.classes()).not.toContain('banded')

    setStyle('band')
    const band = await mountList()
    await flushPromises()
    const card = band.find('.note-card')
    expect(card.classes()).toContain('banded')
    // The band's colour comes from --card-tint; without it the band is blank.
    expect(card.attributes('style')).toContain(`--card-tint: ${ROSE}`)
  })
})

describe('NotesView tree colour bands', () => {
  async function mountView() {
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.list).mockResolvedValue({
      items: [{ ...makeNote({ color: SKY }), body_snippet: '' }],
      total: 1,
    } as never)
    vi.mocked(notesApi.listFolders).mockResolvedValue([
      { id: 3, name: 'Work', parent_id: null, note_count: 1, color: ROSE },
    ] as never)
    localStorage.removeItem('lifelogr-notes-rail-mode')
    const { default: NotesView } = await import('./NotesView.vue')
    const w = mount(NotesView, {
      global: { plugins: [createPinia()], stubs: { NoteEditor: true, Teleport: true } },
    })
    await flushPromises()
    return w
  }

  it('draws a stripe and a dot by default', async () => {
    setStyle(null)
    const w = await mountView()
    expect(w.find('.folder-stripe').exists()).toBe(true)
    expect(w.find('.note-dot').exists()).toBe(true)
    expect(w.find('.banded').exists()).toBe(false)
    w.unmount()
  })

  it('bands the notebook and note names in band mode', async () => {
    setStyle('band')
    const w = await mountView()
    expect(w.find('.folder-stripe').exists()).toBe(false)
    expect(w.find('.note-dot').exists()).toBe(false)
    const folder = w.find('.tree-row.banded')
    const note = w.find('.note-leaf.banded')
    expect(folder.attributes('style')).toContain(ROSE)
    expect(note.attributes('style')).toContain(SKY)
    w.unmount()
  })
})
