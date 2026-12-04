// Mobile transport router — the store adapter's heart.
//
// Maps the REST shapes every `api/*` module emits onto on-device Tauri
// commands backed by the Rust SQLite store. The route table doubles as the
// capability manifest: any path without a route throws `ApiError(404, …)`,
// which is how desktop-only features fail fast and visibly on mobile
// (PRD N1–N4: AI/TTS/OCR/export/backup stay desktop-side).
//
// Contract: handlers receive (params, query, body) and return the same JSON
// shape the desktop FastAPI endpoint would — no mobile-specific response
// types, so `frontend/src/types` stays single-sourced.

import { invoke } from '@tauri-apps/api/core'
import { ApiError, type RequestOptions } from '../client'
import { notAvailableOnMobile, toApiError } from './errors'
import { formDataToUpload } from './files'

// ---------------------------------------------------------------------------
// Handlers — media + recordings (P2: uploads arrive as bytes via files.ts)
// ---------------------------------------------------------------------------

const uploadMedia: Handler = async ({ body, query }) => {
  if (!(body instanceof FormData)) throw notAvailableOnMobile('POST /media (upload)')
  const { files, fields } = await formDataToUpload(body)
  const file = files[0]
  if (!file) throw notAvailableOnMobile('POST /media (no file part)')
  return invoke('media_upload', {
    entryId: num(query.get('entry_id') ?? fields.entry_id ?? '0'),
    filename: file.filename,
    mime: file.mime,
    bytes: file.bytes,
    caption: fields.caption ?? null,
  })
}

const getMedia: Handler = async ({ params }) => invoke('media_get', { id: num(params.id) })

const listMediaByEntry: Handler = async ({ params }) =>
  invoke('media_list_by_entry', { entryId: num(params.id) })

const listAllMedia: Handler = async ({ query }) =>
  invoke('media_list_all', {
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 50),
    mediaType: query.get('media_type'),
  })

const deleteMedia: Handler = async ({ params }) => invoke('media_delete', { id: num(params.id) })

const uploadRecording: Handler = async ({ body, query }) => {
  if (!(body instanceof FormData)) throw notAvailableOnMobile('POST /recordings (upload)')
  const { files, fields } = await formDataToUpload(body)
  const file = files[0]
  if (!file) throw notAvailableOnMobile('POST /recordings (no file part)')
  // Duration arrives via a FormData field (set by the mobile recorder).
  const duration = numOr(fields.duration_seconds, 0)
  const format = (fields.audio_format ?? file.mime.split('/')[1] ?? 'webm').split(';')[0]
  return invoke('recordings_upload', {
    entryId: num(query.get('entry_id') ?? fields.entry_id ?? '0'),
    bytes: file.bytes,
    durationSeconds: duration,
    audioFormat: format,
  })
}

const listRecordingsByEntry: Handler = async ({ params }) =>
  invoke('recordings_list_by_entry', { entryId: num(params.id) })

const deleteRecording: Handler = async ({ params }) =>
  invoke('recordings_delete', { id: num(params.id) })

const uploadNoteMedia: Handler = async ({ params, body }) => {
  if (!(body instanceof FormData)) throw notAvailableOnMobile('POST /notes/:id/media')
  const { files } = await formDataToUpload(body)
  const file = files[0]
  if (!file) throw notAvailableOnMobile('POST /notes/:id/media (no file part)')
  return invoke('notes_media_upload', {
    noteId: num(params.id),
    filename: file.filename,
    mime: file.mime,
    bytes: file.bytes,
  })
}

const listNoteMedia: Handler = async ({ params }) =>
  invoke('notes_media_list', { noteId: num(params.id) })

// ---------------------------------------------------------------------------
// Handlers — encryption (H5: on-phone encryption with the desktop's exact
// at-rest contract; the SPA's api/encryption.ts drives these REST paths).
const encryptEntry: Handler = async ({ params, body }) =>
  invoke('entries_encrypt', {
    id: num(params.id),
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

const decryptEntry: Handler = async ({ params, body }) =>
  invoke('entries_decrypt', {
    id: num(params.id),
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

const encryptNote: Handler = async ({ params, body }) =>
  invoke('notes_encrypt', {
    id: num(params.id),
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

const decryptNote: Handler = async ({ params, body }) =>
  invoke('notes_decrypt', {
    id: num(params.id),
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

const entryEncryptionStatus: Handler = async ({ params }) =>
  invoke('entries_encryption_status', { id: num(params.id) })

const noteEncryptionStatus: Handler = async ({ params }) =>
  invoke('notes_encryption_status', { id: num(params.id) })

const encryptText: Handler = async ({ body }) =>
  invoke('encrypt_text', {
    text: ((body ?? {}) as { text?: string }).text ?? '',
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

const decryptText: Handler = async ({ body }) =>
  invoke('decrypt_text', {
    encryptedText: ((body ?? {}) as { encrypted_text?: string }).encrypted_text ?? '',
    passphrase: ((body ?? {}) as { passphrase?: string }).passphrase ?? '',
  })

// Handlers — app lock (P3). Reminders routes were removed with the reminders
// module (Calendar & Tasks plan T1.5) — the backend now serves events/tasks.
// ---------------------------------------------------------------------------

const applockIsSet: Handler = async () => invoke('applock_is_set')

const applockSet: Handler = async ({ body }) =>
  invoke('applock_set', {
    passcode: ((body ?? {}) as { passcode?: string }).passcode ?? '',
  })

const applockVerify: Handler = async ({ body }) =>
  invoke('applock_verify', {
    passcode: ((body ?? {}) as { passcode?: string }).passcode ?? '',
  })

interface RouteContext {
  params: Record<string, string>
  query: URLSearchParams
  body: unknown
}

type Handler = (ctx: RouteContext) => Promise<unknown>

interface Route {
  method: string
  pattern: RegExp
  handler: Handler
}

// ---------------------------------------------------------------------------
// Handlers — entries
// ---------------------------------------------------------------------------

const listEntries: Handler = async ({ query }) => {
  return invoke('entries_list', {
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 50),
    tagIds: query.get('tag_ids') ?? null,
    year: numOrNull(query.get('year')),
    month: numOrNull(query.get('month')),
    templateId: numOrNull(query.get('template_id')),
  })
}

const getEntry: Handler = async ({ params }) => invoke('entries_get', { id: num(params.id) })

const createEntry: Handler = async ({ body }) => invoke('entries_create', { payload: body })

const updateEntry: Handler = async ({ params, body }) =>
  invoke('entries_update', { id: num(params.id), payload: body })

const deleteEntry: Handler = async ({ params }) => invoke('entries_delete', { id: num(params.id) })

const restoreEntry: Handler = async ({ params }) =>
  invoke('entries_restore', { id: num(params.id) })

const purgeEntry: Handler = async ({ params }) => invoke('entries_purge', { id: num(params.id) })

const trashList: Handler = async ({ query }) =>
  invoke('entries_trash', {
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 50),
  })

const trashEmpty: Handler = async () => invoke('entries_trash_empty')

const mergeEntries: Handler = async ({ body }) => {
  const payload = (body ?? {}) as { entry_ids?: number[] }
  return invoke('entries_merge', { entryIds: payload.entry_ids ?? [] })
}

const searchEntries: Handler = async ({ query }) =>
  invoke('entries_search', {
    q: query.get('q') ?? '',
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 20),
  })

const calendarMonth: Handler = async ({ params }) =>
  invoke('entries_calendar', { year: num(params.year), month: num(params.month) })

const onThisDay: Handler = async () => invoke('entries_on_this_day')

const entryStats: Handler = async ({ query }) =>
  invoke('entries_stats', { weeks: numOr(query.get('weeks'), 12) })

// ---------------------------------------------------------------------------
// Handlers — tags
// ---------------------------------------------------------------------------

const listTags: Handler = async () => invoke('tags_list')

// /tags/tree returns the same TagResponse[] shape as /tags on mobile — the
// store builds the tree in one flat list; the store adapter maps both paths
// onto one command (tagsApi.tree consumers keep working).
const tagTree: Handler = listTags

const createTag: Handler = async ({ body }) => invoke('tags_create', { payload: body })

const updateTag: Handler = async ({ params, body }) =>
  invoke('tags_update', { id: num(params.id), payload: body })

const deleteTag: Handler = async ({ params }) => invoke('tags_delete', { id: num(params.id) })

// ---------------------------------------------------------------------------
// Handlers — drafts (FR-31 write-through; no desktop REST counterpart)
// ---------------------------------------------------------------------------

const getDraft: Handler = async () => invoke('drafts_get')

const saveDraft: Handler = async ({ body }) => {
  const payload = (body ?? {}) as { title?: string | null; body?: string }
  return invoke('drafts_save', { title: payload.title ?? null, body: payload.body ?? '' })
}

// ---------------------------------------------------------------------------
// Handlers — system (offline parity for Settings → data health)
// ---------------------------------------------------------------------------

const systemIntegrity: Handler = async () => invoke('system_integrity')

// Global search (keyword mode; semantic 501s in the command until P2).
// Tag/mood/date filters are desktop palette features — dropped on mobile for now.
const globalSearch: Handler = async ({ query }) =>
  invoke('search_all', {
    q: query.get('q') ?? '',
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 30),
    mode: query.get('mode'),
  })

// Templates (composer picker): mobile lists them; create/update/delete sync
// from the desktop, user-created ones work locally.
const listTemplates: Handler = async () => invoke('templates_list')

const createTemplate: Handler = async ({ body }) => invoke('templates_create', { payload: body })

// ---------------------------------------------------------------------------
// Handlers — notes (browse + edit; encryption/media routes stay desktop-only)
// ---------------------------------------------------------------------------

const searchNotes: Handler = async ({ query }) =>
  invoke('notes_search', {
    q: query.get('q') ?? '',
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 20),
  })

const listNotes: Handler = async ({ query }) => {
  const folderRaw = query.get('folder_id')
  return invoke('notes_list', {
    offset: numOr(query.get('offset'), 0),
    limit: numOr(query.get('limit'), 50),
    // Adapter convention: -1 encodes "unfiled" (folder IS NULL).
    folderId: folderRaw != null ? Number(folderRaw) : null,
    isPinned: query.get('is_pinned') === 'true' ? true : query.get('is_pinned') === 'false' ? false : null,
  })
}

const getNote: Handler = async ({ params }) => invoke('notes_get', { id: num(params.id) })

const createNote: Handler = async ({ body }) => invoke('notes_create', { payload: body ?? {} })

const updateNote: Handler = async ({ params, body }) =>
  invoke('notes_update', { id: num(params.id), payload: body ?? {} })

const deleteNote: Handler = async ({ params }) => invoke('notes_delete', { id: num(params.id) })

const restoreNote: Handler = async ({ params }) => invoke('notes_restore', { id: num(params.id) })

const pinNote: Handler = async ({ params, body }) =>
  invoke('notes_set_pinned', { id: num(params.id), payload: body ?? {} })

const listNoteFolders: Handler = async () => invoke('notes_folders_list')

const createNoteFolder: Handler = async ({ body }) =>
  invoke('notes_folders_create', { payload: body ?? {} })

const updateNoteFolder: Handler = async ({ params, body }) =>
  invoke('notes_folders_update', { id: num(params.id), payload: body ?? {} })

const deleteNoteFolder: Handler = async ({ params }) =>
  invoke('notes_folders_delete', { id: num(params.id) })

const createNotePage: Handler = async ({ params, body }) =>
  invoke('notes_pages_create', { noteId: num(params.id), payload: body ?? {} })

const updateNotePage: Handler = async ({ params, body }) =>
  invoke('notes_pages_update', {
    noteId: num(params.id),
    pageId: num(params.pageId),
    payload: body ?? {},
  })

const deleteNotePage: Handler = async ({ params }) =>
  invoke('notes_pages_delete', { noteId: num(params.id), pageId: num(params.pageId) })

// ---------------------------------------------------------------------------
// Handlers — events (Phase F route-table extension: the Calendar tab needs
// the occurrences window, CRUD, trash — the desktop's CalendarGrid drove
// these same REST paths from api/events.ts).
const listEvents: Handler = async ({ query }) =>
  invoke('events_list', {
    from: query.get('from') ?? '',
    to: query.get('to') ?? '',
  })

const getEvent: Handler = async ({ params }) => invoke('events_get', { id: num(params.id) })

const createEvent: Handler = async ({ body }) => invoke('events_create', { payload: body ?? {} })

const updateEvent: Handler = async ({ params, body }) =>
  invoke('events_update', { id: num(params.id), payload: body ?? {} })

const deleteEvent: Handler = async ({ params }) => invoke('events_delete', { id: num(params.id) })

const restoreEvent: Handler = async ({ params }) =>
  invoke('events_restore', { id: num(params.id) })

const listDeletedEvents: Handler = () => invoke('events_trash')

// Handlers — tasks (Phase C route-table extension: the Tasks tab previously
// had no mobile routes at all and 404'd at the router level)
// ---------------------------------------------------------------------------

const listTasks: Handler = async ({ query }) =>
  invoke('tasks_list', {
    status: query.get('status'),
    includeDone: query.get('include_done') === 'false' ? false : null,
    includeDeleted: query.get('include_deleted') === 'true' ? true : null,
  })

const getTask: Handler = async ({ params }) => invoke('tasks_get', { id: num(params.id) })

const createTask: Handler = async ({ body }) => invoke('tasks_create', { payload: body ?? {} })

const updateTask: Handler = async ({ params, body }) =>
  invoke('tasks_update', { id: num(params.id), payload: body ?? {} })

const deleteTask: Handler = async ({ params }) => invoke('tasks_delete', { id: num(params.id) })

const restoreTask: Handler = async ({ params }) =>
  invoke('tasks_restore', { id: num(params.id) })

const reorderTasks: Handler = async ({ body }) => {
  const payload = (body ?? {}) as { items?: unknown[] }
  return invoke('tasks_reorder', { items: payload.items ?? [] })
}

// ---------------------------------------------------------------------------
// Route table
// ---------------------------------------------------------------------------

const ROUTES: Route[] = [
  {
    method: 'POST',
    pattern: /^\/entries\/(?<id>\d+)\/encryption\/encrypt$/,
    handler: encryptEntry,
  },
  {
    method: 'POST',
    pattern: /^\/entries\/(?<id>\d+)\/encryption\/decrypt$/,
    handler: decryptEntry,
  },
  {
    method: 'GET',
    pattern: /^\/entries\/(?<id>\d+)\/encryption\/status$/,
    handler: entryEncryptionStatus,
  },
  {
    method: 'POST',
    pattern: /^\/notes\/(?<id>\d+)\/encryption\/encrypt$/,
    handler: encryptNote,
  },
  {
    method: 'POST',
    pattern: /^\/notes\/(?<id>\d+)\/encryption\/decrypt$/,
    handler: decryptNote,
  },
  {
    method: 'GET',
    pattern: /^\/notes\/(?<id>\d+)\/encryption\/status$/,
    handler: noteEncryptionStatus,
  },
  { method: 'POST', pattern: /^\/encryption\/encrypt-text$/, handler: encryptText },
  { method: 'POST', pattern: /^\/encryption\/decrypt-text$/, handler: decryptText },
  { method: 'GET', pattern: /^\/events$/, handler: listEvents },
  { method: 'POST', pattern: /^\/events$/, handler: createEvent },
  { method: 'GET', pattern: /^\/events\/trash$/, handler: listDeletedEvents },
  { method: 'GET', pattern: /^\/events\/(?<id>\d+)$/, handler: getEvent },
  { method: 'PATCH', pattern: /^\/events\/(?<id>\d+)$/, handler: updateEvent },
  { method: 'DELETE', pattern: /^\/events\/(?<id>\d+)$/, handler: deleteEvent },
  { method: 'POST', pattern: /^\/events\/(?<id>\d+)\/restore$/, handler: restoreEvent },
  { method: 'GET', pattern: /^\/entries$/, handler: listEntries },
  { method: 'GET', pattern: /^\/entries\/(?<id>\d+)$/, handler: getEntry },
  { method: 'POST', pattern: /^\/entries$/, handler: createEntry },
  { method: 'PATCH', pattern: /^\/entries\/(?<id>\d+)$/, handler: updateEntry },
  { method: 'DELETE', pattern: /^\/entries\/(?<id>\d+)$/, handler: deleteEntry },
  { method: 'POST', pattern: /^\/entries\/(?<id>\d+)\/restore$/, handler: restoreEntry },
  { method: 'DELETE', pattern: /^\/entries\/(?<id>\d+)\/purge$/, handler: purgeEntry },
  { method: 'GET', pattern: /^\/entries\/trash$/, handler: trashList },
  { method: 'DELETE', pattern: /^\/entries\/trash$/, handler: trashEmpty },
  { method: 'POST', pattern: /^\/entries\/merge$/, handler: mergeEntries },
  { method: 'GET', pattern: /^\/entries\/search$/, handler: searchEntries },
  {
    method: 'GET',
    pattern: /^\/entries\/calendar\/(?<year>\d{4})\/(?<month>\d{1,2})$/,
    handler: calendarMonth,
  },
  { method: 'GET', pattern: /^\/entries\/on-this-day$/, handler: onThisDay },
  { method: 'GET', pattern: /^\/entries\/stats$/, handler: entryStats },

  { method: 'GET', pattern: /^\/tags$/, handler: listTags },
  { method: 'GET', pattern: /^\/tags\/tree$/, handler: tagTree },
  { method: 'POST', pattern: /^\/tags$/, handler: createTag },
  { method: 'PATCH', pattern: /^\/tags\/(?<id>\d+)$/, handler: updateTag },
  { method: 'DELETE', pattern: /^\/tags\/(?<id>\d+)$/, handler: deleteTag },

  { method: 'GET', pattern: /^\/templates$/, handler: listTemplates },
  { method: 'POST', pattern: /^\/templates$/, handler: createTemplate },

  { method: 'GET', pattern: /^\/notes\/search$/, handler: searchNotes },
  { method: 'GET', pattern: /^\/notes$/, handler: listNotes },
  { method: 'POST', pattern: /^\/notes$/, handler: createNote },
  { method: 'GET', pattern: /^\/notes\/folders$/, handler: listNoteFolders },
  { method: 'POST', pattern: /^\/notes\/folders$/, handler: createNoteFolder },
  {
    method: 'PATCH',
    pattern: /^\/notes\/folders\/(?<id>\d+)$/,
    handler: updateNoteFolder,
  },
  {
    method: 'DELETE',
    pattern: /^\/notes\/folders\/(?<id>\d+)$/,
    handler: deleteNoteFolder,
  },
  { method: 'GET', pattern: /^\/notes\/(?<id>\d+)$/, handler: getNote },
  { method: 'PATCH', pattern: /^\/notes\/(?<id>\d+)$/, handler: updateNote },
  { method: 'DELETE', pattern: /^\/notes\/(?<id>\d+)$/, handler: deleteNote },
  { method: 'POST', pattern: /^\/notes\/(?<id>\d+)\/restore$/, handler: restoreNote },
  { method: 'POST', pattern: /^\/notes\/(?<id>\d+)\/pin$/, handler: pinNote },
  {
    method: 'POST',
    pattern: /^\/notes\/(?<id>\d+)\/pages$/,
    handler: createNotePage,
  },
  {
    method: 'PATCH',
    pattern: /^\/notes\/(?<id>\d+)\/pages\/(?<pageId>\d+)$/,
    handler: updateNotePage,
  },
  {
    method: 'DELETE',
    pattern: /^\/notes\/(?<id>\d+)\/pages\/(?<pageId>\d+)$/,
    handler: deleteNotePage,
  },

  // Draft recovery rides the API layer so useDraftRecovery works on mobile
  // without a fork (desktop backend ignores these paths).
  { method: 'GET', pattern: /^\/drafts$/, handler: getDraft },
  { method: 'PUT', pattern: /^\/drafts$/, handler: saveDraft },

  { method: 'GET', pattern: /^\/tasks$/, handler: listTasks },
  { method: 'POST', pattern: /^\/tasks$/, handler: createTask },
  { method: 'POST', pattern: /^\/tasks\/reorder$/, handler: reorderTasks },
  { method: 'GET', pattern: /^\/tasks\/(?<id>\d+)$/, handler: getTask },
  { method: 'PATCH', pattern: /^\/tasks\/(?<id>\d+)$/, handler: updateTask },
  { method: 'DELETE', pattern: /^\/tasks\/(?<id>\d+)$/, handler: deleteTask },
  { method: 'POST', pattern: /^\/tasks\/(?<id>\d+)\/restore$/, handler: restoreTask },

  { method: 'GET', pattern: /^\/system\/integrity$/, handler: systemIntegrity },
  { method: 'GET', pattern: /^\/search$/, handler: globalSearch },

  { method: 'POST', pattern: /^\/media$/, handler: uploadMedia },
  { method: 'GET', pattern: /^\/media\/all$/, handler: listAllMedia },
  { method: 'GET', pattern: /^\/media\/entry\/(?<id>\d+)$/, handler: listMediaByEntry },
  { method: 'GET', pattern: /^\/media\/(?<id>\d+)$/, handler: getMedia },
  { method: 'DELETE', pattern: /^\/media\/(?<id>\d+)$/, handler: deleteMedia },
  { method: 'POST', pattern: /^\/recordings$/, handler: uploadRecording },
  {
    method: 'GET',
    pattern: /^\/recordings\/entry\/(?<id>\d+)$/,
    handler: listRecordingsByEntry,
  },
  { method: 'DELETE', pattern: /^\/recordings\/(?<id>\d+)$/, handler: deleteRecording },
  { method: 'POST', pattern: /^\/notes\/(?<id>\d+)\/media$/, handler: uploadNoteMedia },
  { method: 'GET', pattern: /^\/notes\/(?<id>\d+)\/media$/, handler: listNoteMedia },


  { method: 'GET', pattern: /^\/applock$/, handler: applockIsSet },
  { method: 'PUT', pattern: /^\/applock$/, handler: applockSet },
  { method: 'POST', pattern: /^\/applock\/verify$/, handler: applockVerify },
]

// ---------------------------------------------------------------------------
// Transport entry points
// ---------------------------------------------------------------------------

function splitPath(path: string): { pathname: string; query: URLSearchParams } {
  const qIndex = path.indexOf('?')
  if (qIndex === -1) return { pathname: path, query: new URLSearchParams() }
  return {
    pathname: path.slice(0, qIndex),
    query: new URLSearchParams(path.slice(qIndex + 1)),
  }
}

export async function mobileRequest<T>(
  path: string,
  options?: RequestOptions,
  _config?: { signal?: AbortSignal },
): Promise<T> {
  const { pathname, query } = splitPath(path)
  const method = (options?.method ?? 'GET').toUpperCase()
  const route = ROUTES.find((r) => r.method === method && r.pattern.test(pathname))
  if (!route) throw notAvailableOnMobile(`${method} ${pathname}`)

  const match = route.pattern.exec(pathname)
  const params = (match?.groups as Record<string, string>) ?? {}
  let body: unknown = null
  if (typeof options?.body === 'string') {
    try {
      body = JSON.parse(options.body)
    } catch {
      body = null
    }
  } else if (options?.body instanceof FormData) {
    // Upload routes consume FormData directly (see files.ts).
    body = options.body
  }

  try {
    return (await route.handler({ params, query, body })) as T
  } catch (thrown) {
    throw toApiError(thrown)
  }
}

export async function mobileBlob(path: string): Promise<Blob> {
  throw notAvailableOnMobile(`GET ${path} (binary: media protocol lands in P2)`)
}

export async function mobileText(path: string): Promise<string> {
  throw notAvailableOnMobile(`GET ${path} (text: desktop-only export flow)`)
}

// ---------------------------------------------------------------------------
// Query param coercion helpers (URLSearchParams yields strings or null)
// ---------------------------------------------------------------------------

function num(s: string): number {
  const n = Number(s)
  if (!Number.isFinite(n)) throw new ApiError(422, `invalid numeric param: ${s}`)
  return n
}

function numOr(s: string | null, fallback: number): number {
  if (s == null) return fallback
  const n = Number(s)
  return Number.isFinite(n) ? n : fallback
}

function numOrNull(s: string | null): number | null {
  if (s == null || s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
