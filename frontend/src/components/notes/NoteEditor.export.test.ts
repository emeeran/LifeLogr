import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useToastStore } from '../../stores/toast'
import type { NoteResponse } from '../../types'

/**
 * NoteEditor single-note Markdown export (T32): the export must go through
 * the shared API client (blobRequest), not a raw fetch — i.e. the request
 * carries the /api/v1 base path of the client, and a non-2xx response
 * surfaces as a toast built from ApiError's parsed `detail`, not a bare
 * status code.
 */

vi.mock('../../api/notes', () => ({
  notesApi: {
    uploadMedia: vi.fn(),
    uploadMediaFromPath: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    backlinks: vi.fn(async () => []),
    exportPageMarkdown: vi.fn(),
    ocrNoteMedia: vi.fn(),
    webClip: vi.fn(),
  },
}))
vi.mock('../../api/ai', async () => {
  const { makeAiMocks } = await import('../../test-utils/apiMocks')
  return makeAiMocks()
})
vi.mock('../../api/media', () => ({
  mediaApi: { listForNote: vi.fn().mockResolvedValue([]) },
}))
vi.mock('../../utils/fileDialog', () => ({
  saveFile: vi.fn(async () => true),
  saveUrlAs: vi.fn(async () => true),
  pickFile: vi.fn(),
  pickFolder: vi.fn(),
  pickPath: vi.fn(),
  uploadFileAs: vi.fn(),
  pickAndUploadJson: vi.fn(),
}))

const fetchMock = vi.fn()

function makeNote(overrides: Partial<NoteResponse> = {}): NoteResponse {
  return {
    id: 1,
    folder_id: 1,
    parent_note_id: null,
    title: 'Hello',
    body: '# Hi\n\nSome content',
    is_pinned: false,
    color: null,
    is_encrypted: false,
    encrypted_at: null,
    tags: [],
    pages: [],
    sort_order: 0,
    created_at: '2026-01-01T00:00:00',
    updated_at: '2026-01-01T00:00:00',
    ...overrides,
  }
}

// happy-dom lacks a few browser APIs the editor's composables touch.
beforeEach(async () => {
  setActivePinia(createPinia())
  fetchMock.mockReset()
  // The fileDialog mock is module-level — clear calls between tests.
  const { saveFile } = await import('../../utils/fileDialog')
  vi.mocked(saveFile).mockClear()
  vi.stubGlobal('fetch', fetchMock)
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

async function clickExport() {
  const wrapper = await mountEditor()
  // Export lives in the header's "⋯" note menu.
  await wrapper.find('button[aria-label="More note actions"]').trigger('click')
  await flushPromises()
  const button = wrapper
    .findAll('button[role="menuitem"]')
    .find((b) => b.text().includes('Export as Markdown'))
  expect(button?.exists()).toBe(true)
  await button!.trigger('click')
  await flushPromises()
  return wrapper
}

describe('NoteEditor exportMarkdown (T32)', () => {
  it('downloads the blob fetched through the shared client path', async () => {
    const blob = new Blob(['---\ntitle: Hello\n---\n\n# Hi'])
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => blob,
    })

    const wrapper = await clickExport()

    // blobRequest prefixes the client's /api/v1 base — a raw fetch would have
    // hit notesApi.exportSingleMarkdownUrl's absolute URL the same way, but
    // through the sidecar-readiness gate and ApiError contract.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls).toContain('/api/v1/notes/1/export/markdown')

    const { saveFile } = await import('../../utils/fileDialog')
    expect(vi.mocked(saveFile)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(saveFile)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: blob,
        defaultName: 'hello.md',
      }),
    )
    wrapper.unmount()
  })

  it('surfaces a non-2xx export as a toast built from the backend detail', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ detail: 'Note not found' }),
    })

    const wrapper = await clickExport()

    const toast = useToastStore()
    expect(toast.toasts).toHaveLength(1)
    expect(toast.toasts[0].type).toBe('error')
    // ApiError.message, not the old bare `Export failed (404)`.
    expect(toast.toasts[0].message).toBe('Export failed: Note not found')
    const { saveFile } = await import('../../utils/fileDialog')
    expect(vi.mocked(saveFile)).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
