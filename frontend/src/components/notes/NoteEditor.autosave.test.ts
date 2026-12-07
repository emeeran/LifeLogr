import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { NoteResponse } from '../../types'

/**
 * NoteEditor autosave: edits persist on their own after the Settings → Editor
 * interval (same key as the journal), with the status bar showing
 * Edited → Saved. With autosave switched off, the old explicit flow remains:
 * an "Unsaved — Ctrl+S" reminder and a Save button.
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
    backlinks: vi.fn(async () => []),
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

describe('NoteEditor autosave', () => {
  afterEach(() => {
    vi.useRealTimers()
    localStorage.removeItem('lifelogr-notes-autosave')
    localStorage.removeItem('lifelogr-autosave-interval')
  })

  it('shows no save state for a pristine note', async () => {
    const wrapper = await mountEditor()
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(false)
    expect(wrapper.find('.save-state').text()).toBe('')
    wrapper.unmount()
  })

  it('saves on its own after the interval and reports Saved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.update).mockClear()
    const wrapper = await mountEditor()
    await wrapper.find('textarea').setValue('# Hi\n\nEdited content')
    await flushPromises()
    expect(wrapper.find('.save-state').text()).toContain('Edited')
    expect(notesApi.update).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2100)
    await flushPromises()

    expect(notesApi.update).toHaveBeenCalledWith(1, { body: '# Hi\n\nEdited content' })
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(false)
    expect(wrapper.find('.save-state').text()).toContain('Saved')
    wrapper.unmount()
  })

  it('debounces: keeps waiting while the user is still typing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.update).mockClear()
    const wrapper = await mountEditor()
    const ta = wrapper.find('textarea')
    await ta.setValue('a')
    await vi.advanceTimersByTimeAsync(1500)
    await ta.setValue('ab')
    await vi.advanceTimersByTimeAsync(1500)
    expect(notesApi.update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(700)
    await flushPromises()
    expect(notesApi.update).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('flushes pending edits when the editor unmounts (note switch)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.update).mockClear()
    const wrapper = await mountEditor()
    await wrapper.find('textarea').setValue('switching away')
    wrapper.unmount()
    await flushPromises()
    expect(notesApi.update).toHaveBeenCalledWith(1, { body: 'switching away' })
  })
})

describe('NoteEditor with autosave off', () => {
  beforeEach(() => {
    localStorage.setItem('lifelogr-notes-autosave', 'false')
  })
  afterEach(() => {
    localStorage.removeItem('lifelogr-notes-autosave')
  })

  it('shows the Ctrl+S reminder and saves only on request', async () => {
    const { notesApi } = await import('../../api/notes')
    vi.mocked(notesApi.update).mockClear()
    const wrapper = await mountEditor()
    await wrapper.find('textarea').setValue('# Hi\n\nEdited content')
    await flushPromises()
    expect(wrapper.text()).toContain('Unsaved — Ctrl+S')

    const save = wrapper.findAll('button').find((b) => b.text() === 'Save')
    expect(save).toBeTruthy()
    await save!.trigger('click')
    await flushPromises()

    expect(notesApi.update).toHaveBeenCalledWith(1, { body: '# Hi\n\nEdited content' })
    expect((wrapper.vm as { isDirty: boolean }).isDirty).toBe(false)
    expect(wrapper.text()).not.toContain('Unsaved — Ctrl+S')
    wrapper.unmount()
  })
})
