/** Fixtures shared by the Notes component tests. */
import { vi } from 'vitest'
import { act } from '@testing-library/react'
import type { NotePageResponse, NoteResponse } from '../../types'

const STAMP = '2026-01-01T00:00:00'

export function makePage(overrides: Partial<NotePageResponse> = {}): NotePageResponse {
  return {
    id: 7,
    note_id: 1,
    title: 'Page B',
    body: 'page body',
    sort_order: 1,
    color: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  }
}

export function makeNote(overrides: Partial<NoteResponse> = {}): NoteResponse {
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
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  }
}

export function makeNotesApiMock(overrides: Record<string, unknown> = {}) {
  return {
    list: vi.fn(async () => ({ items: [], total: 0 })),
    search: vi.fn(async () => ({ items: [], total: 0 })),
    listFolders: vi.fn(async () => []),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(async () => makeNote()),
    delete: vi.fn(),
    createFolder: vi.fn(),
    deleteFolder: vi.fn(),
    updatePage: vi.fn(),
    importMarkdownFile: vi.fn(),
    uploadMedia: vi.fn(),
    mediaFileUrl: vi.fn(() => ''),
    ocrNoteMedia: vi.fn(),
    webClip: vi.fn(),
    backlinks: vi.fn(async () => []),
    encrypt: vi.fn(async () => ({ id: 1, is_encrypted: true })),
    ...overrides,
  }
}

/** `@tanstack/react-virtual` without layout: every row is rendered. */
export function virtualAllRows() {
  return {
    useVirtualizer: ({ count }: { count: number }) => ({
      getVirtualItems: () =>
        Array.from({ length: count }, (_, i) => ({ key: i, index: i, start: i * 30, size: 30 })),
      getTotalSize: () => count * 30,
      measureElement: () => {},
      scrollToIndex: () => {},
    }),
  }
}

/** Hermetic network + the browser APIs happy-dom lacks. */
export function stubBrowser(fetchMock = vi.fn()) {
  if (!fetchMock.getMockImplementation()) {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
  }
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
}

/** Settle pending promises (Vue's flushPromises), also under fake timers. */
export async function flushPromises() {
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve))
  })
}
