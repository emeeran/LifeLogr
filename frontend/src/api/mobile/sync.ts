// Mobile sync API — the typed wrapper over the shell's sync commands
// (Phase E). The engine (pairing, envelopes, pull/push, media transfer)
// lives in `mobile/src-tauri/core/src/sync/`; these functions are the SPA's
// only entry points, mirroring `api/mobile/router.ts`'s invoke contract:
// camelCase JS args map to the shell's snake_case parameters automatically.

import { invoke } from '@tauri-apps/api/core'
import { ensureLocalNetwork } from '../../utils/localNetwork'

/** `sync_pair` → `{device_id, host, port}`. */
export async function pair(params: {
  host: string
  port: number
  code: string
  deviceName: string
}): Promise<{ device_id: number; host: string; port: number }> {
  await ensureLocalNetwork()
  return invoke('sync_pair', params)
}

export interface SyncStatus {
  paired: boolean
  host: string | null
  port: number | null
  device_id?: number
  device_name?: string
  bootstrapped?: boolean
  last_result: string | null
  last_sync_at: string | null
  pending_outbox: number
  conflicts: number
}

export async function status(): Promise<SyncStatus> {
  return invoke('sync_status')
}

/** Un-pair: forgets host/secret; the local data stays. */
export async function forget(): Promise<void> {
  await invoke('sync_forget')
}

export interface SyncRunResult {
  pulled: number
  pushed: number
  tombstones: number
  media: number
}

/** One full cycle: open session → bootstrap-or-pull → drain → manifest. */
export async function runNow(opts: { auto?: boolean } = {}): Promise<SyncRunResult> {
  await ensureLocalNetwork(opts)
  return invoke('sync_run_now')
}

export interface SyncLogRow {
  direction: string
  entity: string | null
  count: number
  detail: string | null
  at: string
}

export async function log(limit = 50): Promise<SyncLogRow[]> {
  return invoke('sync_log', { limit })
}

export interface MergeMarker {
  id: number
  entity: string
  local_id: number
  field_group: string
  winner: Record<string, unknown>
  loser: Record<string, unknown>
  created_at: string
}

export async function conflicts(): Promise<MergeMarker[]> {
  return invoke('sync_conflicts')
}

/** `keep: 'local'` (desktop's pulled version) | `'phone'` (the loser). */
export async function resolveConflict(id: number, keep: 'local' | 'phone'): Promise<void> {
  await invoke('sync_conflict_resolve', { id, keep })
}

export interface MediaStatus {
  total: number
  ready: number
  missing: number
  ready_bytes: number
  missing_bytes: number
}

export async function mediaStatus(): Promise<MediaStatus> {
  return invoke('sync_media_status')
}

/** Pull one file by uuid (the viewer opening a media row). */
export async function mediaPull(uuid: string): Promise<void> {
  await ensureLocalNetwork()
  await invoke('sync_media_pull', { uuid })
}

export interface MediaSyncResult {
  pulled: number
  bytes: number
  /** Files skipped this run (each retried next time) and up to 3 reasons. */
  failed: number
  errors: string[]
}

/** Budgeted bulk pull: pending files, smallest-first (default 50 MiB). One
 *  file that can't be pulled is skipped, not fatal. */
export async function mediaSyncFiles(maxBytes?: number): Promise<MediaSyncResult> {
  await ensureLocalNetwork()
  return invoke('sync_media_sync_files', { maxBytes })
}

/** The viewer's Download on the phone: copy an attachment (pulling it from
 *  the desktop first if needed) into Download/LifeSuvadi. Returns the path. */
export async function mediaSave(id: number): Promise<{ path: string }> {
  return invoke('sync_media_save', { id })
}

/** E7: decrypt an encrypted entry in place (body + mood, scrypt/PBKDF2). */
export async function decryptEntry(id: number, passphrase: string): Promise<void> {
  await invoke('entries_decrypt', { id, passphrase })
}

/** E7: decrypt an encrypted note in place (body). */
export async function decryptNote(id: number, passphrase: string): Promise<void> {
  await invoke('notes_decrypt', { id, passphrase })
}
