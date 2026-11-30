import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { NoteResponse } from '../../types'

/**
 * NoteEditor unsaved-chip (journal status-bar parity): notes have autosave
 * OFF by design, so edits persist only through Ctrl+S / the Save button.
 * The chip is the persistent visual reminder — dirty shows it, saving
 * clears it. (Guards already catch note/page switches; this keeps the state
 * visible instead of only surfacing at the moment of loss.)
 */

function makeNote(overrides: Partial<NoteResponse> = {}): NoteResponse {
  return {
    id: 1,
    folder_id: 1,
    title: 'Hello',
    body: '# Hi\n\nSome content',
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

const note = makeNote()

vi.mock('../../api/notes', () => ({
  notesApi: {
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    exportPageMarkdown: vi.fn(),
    // The save path: doSave → store.updateNote → notesApi.update.
    update: vi.fn(async () => note),
  },
}))
// Setup calls aiStatus() and the media list — mock so the test never emits
// real fetches (they log ECONNREFUSED noise under happy-dom).
vi.mock('../../api/ai', () => ({
  aiApi: { status: vi.fn().mockResolvedValue({}) },
}))
vi.mock('../../api/media', () => ({
  mediaApi: { listForNote: vi.fn().mockResolvedValue([]) },
}))

// happy-dom lacks a few browser APIs the editor's composables touch.
beforeEach(() => {
  setActivePinia(createPinia())
  // Hermetic network: child components/stores may fire setup fetches (they
  // resolve against happy-dom's localhost:3000 and log ECONNREFUSED noise).
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    }),
  )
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
})

async function mountEditor() {
  const { default: NoteEditor } = await import('./NoteEditor.vue')
  const wrapper = mount(NoteEditor, {
    props: { note: makeNote(), folders: [], allTags: [] },
    global: {
      plugins: [createPinia()],
      stubs: {
        AiDrawerPanel: true,
        SnipOverlay: true,
        WebClipModal: true,
        MediaViewer: true,
        Teleport: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('NoteEditor unsaved chip', () => {
  it('is absent for a pristine note', async () => {
    const wrapper = await mountEditor()
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(false)
    expect(wrapper.text()).not.toContain('Unsaved — Ctrl+S')
    wrapper.unmount()
  })

  it('appears once the body is edited', async () => {
    const wrapper = await mountEditor()
    await wrapper.find('textarea').setValue('# Hi\n\nEdited content')
    await flushPromises()

    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(true)
    expect(wrapper.text()).toContain('Unsaved — Ctrl+S')
    // Mirrors the journal's pending chip (amber + pencil, status-bar scale).
    const chip = wrapper.find('span.text-amber-500')
    expect(chip.exists()).toBe(true)
    expect(chip.find('svg').exists()).toBe(true)
    wrapper.unmount()
  })

  it('clears after an explicit save', async () => {
    const wrapper = await mountEditor()
    await wrapper.find('textarea').setValue('# Hi\n\nEdited content')
    await flushPromises()
    expect(wrapper.text()).toContain('Unsaved — Ctrl+S')

    await wrapper.find('button[title="Save now"]').trigger('click')
    await flushPromises()

    const { notesApi } = await import('../../api/notes')
    expect(notesApi.update).toHaveBeenCalledWith(1, { body: '# Hi\n\nEdited content' })
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(false)
    expect(wrapper.text()).not.toContain('Unsaved — Ctrl+S')
    wrapper.unmount()
  })
})
