import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { NoteListItem, NoteResponse } from '../../types'

/**
 * NoteEditor preview interactions: GFM task boxes tick in place, [[links]]
 * open (or offer to create) notes, split view shows both panes, and the
 * outline lists headings.
 */

function makeNote(overrides: Partial<NoteResponse> = {}): NoteResponse {
  return {
    id: 1,
    folder_id: 3,
    title: 'Hello',
    body: '# Plan\n\n- [ ] first\n- [x] second\n\nSee [[Other Note]] and [[Missing]].',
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

const { create } = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../../api/notes', () => ({
  notesApi: {
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    backlinks: vi.fn(async () => []),
    update: vi.fn(async () => makeNote()),
    create,
  },
}))
vi.mock('../../api/ai', () => ({ aiApi: { status: vi.fn().mockResolvedValue({}) } }))
vi.mock('../../api/media', () => ({ mediaApi: { listForNote: vi.fn().mockResolvedValue([]) } }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  localStorage.setItem('lifelogr-notes-view', JSON.stringify('preview'))
  create.mockReset()
})
afterEach(() => {
  localStorage.removeItem('lifelogr-notes-view')
  localStorage.removeItem('lifelogr-notes-outline')
})

async function mountEditor(note = makeNote()) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const { useNotesStore } = await import('../../stores/notes')
  const store = useNotesStore()
  store.notes = [
    { id: 1, title: 'Hello' },
    { id: 7, title: 'Other Note' },
  ] as unknown as NoteListItem[]
  const { default: NoteEditor } = await import('./NoteEditor.vue')
  const wrapper = mount(NoteEditor, {
    props: { note, folders: [], allTags: [] },
    global: {
      plugins: [pinia],
      stubs: { AiDrawerPanel: true, SnipOverlay: true, WebClipModal: true, MediaViewer: true, Teleport: true },
    },
  })
  await flushPromises()
  return wrapper
}

describe('NoteEditor preview', () => {
  it('ticks a task box by rewriting the matching line', async () => {
    const wrapper = await mountEditor()
    const boxes = wrapper.findAll('.preview input[type="checkbox"]')
    expect(boxes).toHaveLength(2)
    expect((boxes[0].element as HTMLInputElement).disabled).toBe(false)
    await boxes[0].trigger('click')
    await flushPromises()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toContain('- [x] first')
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(true)
    wrapper.unmount()
  })

  it('opens a resolved [[link]] and marks unresolved ones', async () => {
    const wrapper = await mountEditor()
    const links = wrapper.findAll('.preview a.wikilink')
    expect(links.map((l) => l.text())).toEqual(['Other Note', 'Missing'])
    expect(links[1].classes()).toContain('missing')
    await links[0].trigger('click')
    expect(wrapper.emitted('open-note')).toEqual([[7]])
    wrapper.unmount()
  })

  it('offers to create the note behind an unresolved link', async () => {
    create.mockResolvedValue(makeNote({ id: 9, title: 'Missing', body: '' }))
    const wrapper = await mountEditor()
    await wrapper.findAll('.preview a.wikilink')[1].trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Create linked note?')
    const confirmBtn = wrapper.findAll('button').find((b) => b.text() === 'Create note')
    await confirmBtn!.trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({ title: 'Missing', body: '', folder_id: 3 })
    expect(wrapper.emitted('open-note')).toEqual([[9]])
    wrapper.unmount()
  })

  it('split view shows editor and preview side by side', async () => {
    const wrapper = await mountEditor()
    await wrapper.find('button[aria-label="Side-by-side preview"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('textarea').isVisible()).toBe(true)
    expect(wrapper.find('.preview').isVisible()).toBe(true)
    expect(wrapper.find('.preview').classes()).toContain('half')
    wrapper.unmount()
  })

  it('lists headings in the outline', async () => {
    localStorage.setItem('lifelogr-notes-outline', 'true')
    const wrapper = await mountEditor()
    expect(wrapper.find('aside[aria-label="Outline"]').text()).toContain('Plan')
    wrapper.unmount()
  })
})
