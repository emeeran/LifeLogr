// Store-adapter router tests: the route table must resolve every REST path
// the mobile v1 scope needs (entries/tags/drafts/system) and fail fast with
// ApiError(404) on desktop-only paths — that 404 IS the capability gate.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { ApiError } from '../client'
import { mobileBlob, mobileRequest, mobileText } from './router'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const invokeMock = vi.mocked(invoke)

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue({})
})

function req(path: string, options?: Parameters<typeof mobileRequest>[1]) {
  return mobileRequest(path, options) as Promise<unknown>
}

describe('mobile router — route table', () => {
  it.each([
    ['GET', '/entries'],
    ['GET', '/entries?offset=0&limit=50&year=2026&month=11'],
    ['GET', '/entries/42'],
    ['POST', '/entries'],
    ['PATCH', '/entries/42'],
    ['DELETE', '/entries/42'],
    ['POST', '/entries/42/restore'],
    ['DELETE', '/entries/42/purge'],
    ['GET', '/entries/trash'],
    ['DELETE', '/entries/trash'],
    ['POST', '/entries/merge'],
    ['GET', '/entries/search?q=chai'],
    ['GET', '/entries/calendar/2026/11'],
    ['GET', '/entries/on-this-day'],
    ['GET', '/media/all'],
    ['GET', '/media/entry/1'],
    ['GET', '/media/1'],
    ['DELETE', '/media/1'],
    ['GET', '/recordings/entry/1'],
    ['DELETE', '/recordings/1'],
    ['GET', '/notes/9/media'],
    ['GET', '/tags'],
    ['POST', '/tags'],
    ['PATCH', '/tags/7'],
    ['DELETE', '/tags/7'],
    ['GET', '/system/integrity'],
    ['GET', '/notes'],
    ['POST', '/notes'],
    ['GET', '/notes/9'],
    ['GET', '/notes/9/backlinks'],
    ['PATCH', '/notes/9'],
    ['DELETE', '/notes/9'],
    ['POST', '/notes/9/restore'],
    ['POST', '/notes/9/pin'],
    ['GET', '/notes/folders'],
    ['POST', '/notes/folders'],
    ['PATCH', '/notes/folders/3'],
    ['DELETE', '/notes/folders/3'],
    ['POST', '/notes/9/pages'],
    ['PATCH', '/notes/9/pages/4'],
    ['DELETE', '/notes/9/pages/4'],
    ['GET', '/tags/tree'],
    ['GET', '/templates'],
    ['POST', '/templates'],
  ])('resolves %s %s', async (method, path) => {
    await expect(req(path, { method })).resolves.toBeDefined()
    expect(invokeMock).toHaveBeenCalled()
  })

  it.each([
    ['POST', '/ai/rewrite'],
    // Removed features (events, tasks, stats) have no mobile route at all.
    ['GET', '/events'],
    ['GET', '/tasks'],
    ['GET', '/entries/stats'],
    ['GET', '/backup/configs'],
    ['POST', '/entries/import/file'],
    ['GET', '/entries/geotags'],
    ['GET', '/jobs/abc'],
    ['GET', '/settings'],
    // Still desktop-only until the P4 crypto work: per-item note encryption
    // and backend-side recording capture.
    ['POST', '/recordings/start'],
    ['POST', '/recordings/stop'],
    ['POST', '/media/from-path'],
  ])('gates desktop-only %s %s as ApiError 404', async (method, path) => {
    await expect(req(path, { method })).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
    })
  })
  it('routes on-phone encryption (H5) to the core commands', async () => {
    // api/encryption.ts shapes: entries/notes encrypt + decrypt + status +
    // the free-text selection tools all hit the mobile router now.
    await req('/entries/9/encryption/encrypt', {
      method: 'POST',
      body: JSON.stringify({ passphrase: 'pw' }),
    })
    expect(invokeMock).toHaveBeenCalledWith('entries_encrypt', {
      id: 9,
      passphrase: 'pw',
    })
    await req('/notes/9/encryption/encrypt', {
      method: 'POST',
      body: JSON.stringify({ passphrase: 'pw' }),
    })
    expect(invokeMock).toHaveBeenCalledWith('notes_encrypt', { id: 9, passphrase: 'pw' })
    await req('/entries/9/encryption/status')
    expect(invokeMock).toHaveBeenCalledWith('entries_encryption_status', { id: 9 })
    await req('/encryption/encrypt-text', {
      method: 'POST',
      body: JSON.stringify({ text: 'sel', passphrase: 'pw' }),
    })
    expect(invokeMock).toHaveBeenCalledWith('encrypt_text', {
      text: 'sel',
      passphrase: 'pw',
    })
  })

})

describe('mobile router — argument mapping', () => {
  it('passes list params to entries_list', async () => {
    await req('/entries?offset=10&limit=25&tag_ids=1,2&year=2026&month=3')
    expect(invokeMock).toHaveBeenCalledWith('entries_list', {
      offset: 10,
      limit: 25,
      tagIds: '1,2',
      year: 2026,
      month: 3,
      templateId: null,
    })
  })

  it('passes the parsed JSON body to entries_create', async () => {
    const payload = { entry_date: '2026-11-20', body: 'hi', tag_ids: [1] }
    await req('/entries', { method: 'POST', body: JSON.stringify(payload) })
    expect(invokeMock).toHaveBeenCalledWith('entries_create', { payload })
  })

  it('passes merge entry ids', async () => {
    await req('/entries/merge', {
      method: 'POST',
      body: JSON.stringify({ entry_ids: [3, 4] }),
    })
    expect(invokeMock).toHaveBeenCalledWith('entries_merge', { entryIds: [3, 4] })
  })

  it('note backlinks map to notes_backlinks with the note id', async () => {
    await req('/notes/9/backlinks')
    expect(invokeMock).toHaveBeenCalledWith('notes_backlinks', { id: 9 })
  })

  it('search passes q plus paging', async () => {
    await req('/entries/search?q=chai%20latte&offset=5&limit=10')
    expect(invokeMock).toHaveBeenCalledWith('entries_search', {
      q: 'chai latte',
      offset: 5,
      limit: 10,
    })
  })
})

describe('mobile router — error contract', () => {
  it('maps Rust {status, detail} wire errors to ApiError', async () => {
    invokeMock.mockRejectedValueOnce({ status: 404, detail: 'entry not found' })
    const err = await req('/entries/99').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(404)
    expect((err as ApiError).detail).toBe('entry not found')
  })

  it('maps plain string rejections (panics) to ApiError 500', async () => {
    invokeMock.mockRejectedValueOnce('boom')
    const err = await req('/entries/1').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(500)
  })
})

describe('mobile router — binary/text transports', () => {
  it('blobRequest-style paths fail fast until the P2 media protocol', async () => {
    await expect(mobileBlob('/media/1/file')).rejects.toMatchObject({ status: 404 })
  })

  it('textRequest-style paths (desktop exports) fail fast', async () => {
    await expect(mobileText('/entries/export/markdown')).rejects.toMatchObject({
      status: 404,
    })
  })
})

describe('mobile router — FormData handling', () => {
  it('media upload maps FormData to the bytes-taking command', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }))
    form.append('entry_id', '7')
    await expect(req('/media', { method: 'POST', body: form })).resolves.toBeDefined()
    expect(invokeMock).toHaveBeenCalledWith(
      'media_upload',
      expect.objectContaining({
        entryId: 7,
        filename: 'a.png',
        mime: 'image/png',
        // Base64 across IPC, not a number array.
        dataB64: btoa(String.fromCharCode(1, 2, 3)),
      }),
    )
  })

  it('recording upload carries duration and format fields', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1])], 'r.webm', { type: 'audio/webm' }))
    form.append('entry_id', '7')
    form.append('duration_seconds', '3.5')
    form.append('audio_format', 'webm')
    await expect(req('/recordings', { method: 'POST', body: form })).resolves.toBeDefined()
    expect(invokeMock).toHaveBeenCalledWith(
      'recordings_upload',
      expect.objectContaining({
        entryId: 7,
        filename: 'r.webm',
        mime: 'audio/webm',
        dataB64: 'AQ==',
        durationSeconds: 3.5,
        audioFormat: 'webm',
      }),
    )
  })

  it('upload without a file part fails fast', async () => {
    const form = new FormData()
    form.append('entry_id', '7')
    await expect(req('/media', { method: 'POST', body: form })).rejects.toMatchObject({
      status: 404,
    })
  })

  it('note media upload maps to the bytes-taking command', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([4])], 'n.png', { type: 'image/png' }))
    await expect(
      req('/notes/9/media', { method: 'POST', body: form }),
    ).resolves.toBeDefined()
    expect(invokeMock).toHaveBeenCalledWith(
      'notes_media_upload',
      expect.objectContaining({ noteId: 9, filename: 'n.png', dataB64: 'BA==' }),
    )
  })
})
