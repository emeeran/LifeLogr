import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { NoteResponse } from '../../types'

/**
 * The mobile editor stays out of the way: a title line and the text. Page
 * tabs only appear once a note has pages, the formatting strip only while the
 * body has focus, backlinks only in preview, and pin / lock / add-page live in
 * the "⋯" menu.
 */

vi.mock('../../utils/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/runtime')>()
  return {
    ...real,
    runtime: 'mobile',
    isMobile: true,
    isDesktop: false,
    caps: { ...real.caps, ai: false, exportImport: false, webClip: false },
  }
})

function makeNote(overrides: Partial<NoteResponse> = {}): NoteResponse {
  return {
    id: 1,
    folder_id: null,
    title: 'Hello',
    body: 'Some text',
    is_pinned: false,
    color: null,
    is_encrypted: false,
    encrypted_at: null,
    tags: [],
    pages: [],
    created_at: '2026-01-01T00:00:00',
    updated_at: '2026-01-01T00:00:00',
    ...overrides,
  } as NoteResponse
}

vi.mock('../../api/notes', () => ({
  notesApi: {
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    backlinks: vi.fn(async () => []),
    update: vi.fn(async () => makeNote()),
    encryptionStatus: vi.fn(async () => ({ is_encrypted: false })),
    encrypt: vi.fn(),
    decrypt: vi.fn(),
  },
}))
vi.mock('../../api/ai', () => ({ aiApi: { status: vi.fn().mockResolvedValue({}) } }))
vi.mock('../../api/media', () => ({ mediaApi: { listForNote: vi.fn().mockResolvedValue([]) } }))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  localStorage.removeItem('lifelogr-notes-view')
})

async function mountEditor(note = makeNote()) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const { default: NoteEditor } = await import('./NoteEditor.vue')
  const wrapper = mount(NoteEditor, {
    props: { note, folders: [], allTags: [] },
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: { AiDrawerPanel: true, SnipOverlay: true, WebClipModal: true, MediaViewer: true, Teleport: true },
    },
  })
  await flushPromises()
  return wrapper
}

describe('NoteEditor on mobile', () => {
  it('shows only the title and the text until you start typing', async () => {
    const wrapper = await mountEditor()
    expect(wrapper.find('.note-header').text()).toBe('')
    expect(wrapper.find('.note-header button').exists()).toBe(false) // no pin / lock / view buttons
    expect(wrapper.find('.page-tabs').exists()).toBe(false)
    expect(wrapper.find('.fmt-strip').exists()).toBe(false)

    await wrapper.find('textarea').trigger('focus')
    expect(wrapper.find('.fmt-strip').exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows page tabs once the note has pages', async () => {
    const wrapper = await mountEditor(
      makeNote({ pages: [{ id: 5, note_id: 1, title: 'Two', body: '', color: null, sort_order: 0, created_at: '', updated_at: '' }] }),
    )
    expect(wrapper.text()).toContain('Two')
    wrapper.unmount()
  })

  it('keeps backlinks for the preview', async () => {
    const { default: NoteBacklinks } = await import('./NoteBacklinks.vue')
    const wrapper = await mountEditor()
    expect(wrapper.findComponent(NoteBacklinks).exists()).toBe(false)
    ;(wrapper.vm as unknown as { setViewMode: (m: string) => void }).setViewMode('preview')
    await flushPromises()
    expect(wrapper.findComponent(NoteBacklinks).exists()).toBe(true)
    wrapper.unmount()
  })

  it('moves add-page and the lock into the ⋯ menu', async () => {
    const wrapper = await mountEditor()
    ;(wrapper.vm as unknown as { openActions: () => void }).openActions()
    await flushPromises()
    const labels = wrapper.findAll('[role="menuitem"]').map((b) => b.text())
    expect(labels).toEqual(expect.arrayContaining(['Add page', 'Lock with passphrase…', 'Pin to top']))

    const lock = wrapper.findAll('[role="menuitem"]').find((b) => b.text() === 'Lock with passphrase…')
    await lock!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Set encryption passphrase')
    wrapper.unmount()
  })
})
