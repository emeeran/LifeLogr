// Sync API tests: the typed wrapper must forward every call with the exact
// argument shapes the Rust dispatch expects (camelCase ↔ snake_case is
// Tauri's automatic mapping; payload keys are the dispatch contract).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import {
  pair,
  status,
  runNow,
  forget,
  log,
  conflicts,
  resolveConflict,
  mediaStatus,
  mediaPull,
  mediaSyncFiles,
  decryptEntry,
  decryptNote,
} from './sync'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const invokeMock = vi.mocked(invoke)

beforeEach(() => {
  invokeMock.mockReset()
  invokeMock.mockResolvedValue({})
})

describe('mobile sync API', () => {
  it('pair forwards the pairing arguments verbatim', async () => {
    await pair({ host: '192.168.1.50', port: 18766, code: '123456', deviceName: 'pixel' })
    expect(invokeMock).toHaveBeenCalledWith('sync_pair', {
      host: '192.168.1.50',
      port: 18766,
      code: '123456',
      deviceName: 'pixel',
    })
  })

  it('runNow / status / forget carry no payload', async () => {
    await runNow()
    expect(invokeMock).toHaveBeenCalledWith('sync_run_now')
    await status()
    expect(invokeMock).toHaveBeenCalledWith('sync_status')
    await forget()
    expect(invokeMock).toHaveBeenCalledWith('sync_forget')
  })

  it('log and media calls pass their optionals', async () => {
    await log(20)
    expect(invokeMock).toHaveBeenCalledWith('sync_log', { limit: 20 })
    await conflicts()
    expect(invokeMock).toHaveBeenCalledWith('sync_conflicts')
    await mediaStatus()
    expect(invokeMock).toHaveBeenCalledWith('sync_media_status')
    await mediaPull('abc')
    expect(invokeMock).toHaveBeenCalledWith('sync_media_pull', { uuid: 'abc' })
    await mediaSyncFiles(1024)
    expect(invokeMock).toHaveBeenCalledWith('sync_media_sync_files', { maxBytes: 1024 })
  })

  it('conflict resolution and decryption forward ids + strings', async () => {
    await resolveConflict(3, 'phone')
    expect(invokeMock).toHaveBeenCalledWith('sync_conflict_resolve', { id: 3, keep: 'phone' })
    await decryptEntry(7, 'hunter2')
    expect(invokeMock).toHaveBeenCalledWith('entries_decrypt', { id: 7, passphrase: 'hunter2' })
    await decryptNote(8, 'hunter2')
    expect(invokeMock).toHaveBeenCalledWith('notes_decrypt', { id: 8, passphrase: 'hunter2' })
  })
})
