# LifeLogr — API Reference

> REST API documentation for the LifeLogr backend (FastAPI).

Base URL: `http://localhost:8000/api/v1`

> In the **web** build the launcher picks a free local port (it prefers **18765** so
> that OAuth sign-in callbacks complete on the loopback interface), falls back to
> `8000`–`8019`, and finally to an OS-assigned ephemeral port. The backend always
> binds to `127.0.0.1` (loopback only).

---

## Table of Contents

1. [Authentication & Limits](#authentication--limits)
2. [Entries](#entries)
3. [Notes](#notes)
4. [Tags](#tags)
5. [Templates](#templates)
6. [Media](#media)
7. [Recordings](#recordings)
8. [Video Notes](#video-notes)
9. [Search](#search)
10. [AI](#ai)
11. [AI Providers](#ai-providers)
12. [TTS](#tts)
13. [Prompts](#prompts)
14. [Encryption](#encryption)
15. [Tasks](#tasks)
16. [Events](#events)
17. [Export](#export)
18. [Backup & Cloud Providers](#backup--cloud-providers)
19. [Sync](#sync)
20. [Context](#context)
21. [Jobs](#jobs)
22. [System](#system)
23. [Settings](#settings)
24. [Error Responses](#error-responses)

---

## Authentication & Limits

LifeLogr runs locally as a **single-user** app and binds to `127.0.0.1` only — there
is **no authentication by default**. Two hardening layers exist for non-default
deployments:

- **`API_TOKEN`** (env var): when set, every `/api/*` call must carry
  `Authorization: Bearer <token>` (constant-time compare).
- **Host-header guard:** requests whose `Host` is not a loopback name
  (`127.0.0.1`, `localhost`, `tauri.localhost`) are rejected with `403`
  (DNS-rebinding defence).

Behind a reverse proxy / shared deployment, set `API_TOKEN` and add auth at the
proxy layer.

**Rate limiting:** 60 requests/minute per IP, **scoped to production deployments
only** (`APP_ENV=production`) — the desktop app does not self-throttle its background
enrichment. Additionally, **destructive** requests (database wipe/reset endpoints) are
limited to **5 per 60 s in every environment**, and cross-origin `Origin` headers on
destructive requests are rejected with `403`.

---

## Entries

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/entries` | Create a journal entry |
| `GET` | `/entries` | List entries (paginated, filterable) |
| `GET` | `/entries/calendar/{year}/{month}` | All entries for a calendar month |
| `GET` | `/entries/search` | Legacy entry search (prefer `/search`) |
| `GET` | `/entries/{entry_id}` | Get a single entry |
| `PATCH` | `/entries/{entry_id}` | Update an entry |
| `DELETE` | `/entries/{entry_id}` | Soft-delete an entry |
| `POST` | `/entries/{entry_id}/restore` | Restore a soft-deleted entry (re-indexes FTS) |
| `POST` | `/entries/reset` | **Irreversible** — delete all entries, tags, media, recordings |
| `POST` | `/entries/import` | Import entries from a JSON payload (response: `{imported, skipped, skip_reasons}` only) |
| `POST` | `/entries/import/file` | Import from an uploaded file (`.diary` / `.json` / Daylio CSV / `.zip`) |
| `POST` | `/entries/deduplicate` | Find & soft-delete duplicates (by date + title) |
| `POST` | `/entries/merge` | Merge same-day entries into one (body: `{ "entry_ids": [1, 2] }` — ≥2 ids, all sharing the same `entry_date`) |
| `GET` | `/entries/export/markdown` | Export as Markdown ZIP |
| `GET` | `/entries/export/archive` | Export entries + media + notes + events as the native LifeLogr archive ZIP v2 (re-importable, media links remapped) |
| `GET` | `/entries/export/diarium` | Export as JSON array (tooling interchange; Diarium has no JSON import) |
| `GET` | `/entries/export/json` | Export as JSON |
| `GET` | `/entries/export/diarium-db` | Export as a Diarium-native `.diary` SQLite database (real 3.3.x schema, trackers + events) |
| `GET` | `/entries/export/daylio-csv` | Export as Daylio-format CSV (Diarium's documented migration import) |
| `GET` | `/entries/export/dayone-zip` | Export as a Day One JSON ZIP (`Journal.json` + `photos/<md5>.<ext>`) — Diarium's attachment-capable migration import. `?scope=new` (default) pushes only entries Diarium lacks; `scope=all` exports everything. `as_job=true` → `{job_id}` |
| `GET` | `/entries/export/html-zip` | Export as a styled HTML ZIP |
| `GET` | `/entries/trash` | List soft-deleted entries |
| `DELETE` | `/entries/trash` | Empty the trash (permanent delete past retention) |
| `GET` | `/entries/stats` | Entry statistics (counts, streaks, total words) |
| `GET` | `/entries/on-this-day` | Entries from the same date in past years |
| `GET` | `/entries/geotags` | Distinct geotags for mapping |
| `POST` | `/entries/backfill-titles` | AI/generate titles for untitled entries (`as_job` supported) |
| `DELETE` | `/entries/{entry_id}/purge` | **Irreversible** — permanently delete a soft-deleted entry + its media files |

### Create Entry
```
POST /entries
```
```json
{ "entry_date": "2026-05-19", "title": "My Day", "body": "Content…", "tag_ids": [1, 3] }
```
**Response:** `201` → `EntryResponse`. Body is capped at 1,000,000 characters.

### List Entries
```
GET /entries?offset=0&limit=50&tag_ids=1&tag_ids=2&year=2026&month=5
```
Returns `EntryListResponse` (`items`, `total`, `offset`, `limit`). Each item includes
`tags`, `media_count`, `has_recording`, and `is_encrypted`.

### Update Entry
```
PATCH /entries/{entry_id}
```
```json
{ "title": "New title", "mood": null, "tag_ids": [2], "latitude": 52.52 }
```
**Response:** `EntryResponse`. **Absent-vs-`null` semantics:** `title`, `mood`,
`latitude` and `longitude` sent as an **explicit `null`** are *cleared*; a field
left out of the body is left *untouched* (a partial PATCH can't wipe fields you
didn't send). `tag_ids` is a full replacement when present; `null`/absent keeps
the existing tags. Body edits keep the denormalized word count in step
(encrypted entries report `word_count: 0`).

### Import from file
```
POST /entries/import/file     (multipart/form-data, field: file)
     ?mode=merge|append       (default: merge)
     &skip_duplicates=true|false
     &as_job=true|false
```
Supports Diarium `.diary` (SQLite backup), `.json` (both lowercase interchange and Diarium's capitalized tick-keyed shape), Daylio CSV, Day One `.zip`, and Markdown `.zip` archives.

`mode=merge` (default) is safe to repeat: entries are matched by the source's own id
(Diarium `DiaryEntryId`) and then by date + body prefix, missing attachments are restored
(content-hash dedupe), and text changes are applied only when the local copy is untouched
since the previous import. `mode=append` always inserts, and sets `skip_duplicates=false`.
**Response:** `{ "imported": 15, "updated": 2, "skipped": 2, "media_backfilled": 233, "conflicts": 1, "skip_reasons": [...] }`

### Deduplicate
```
POST /entries/deduplicate
```
**Response:** `{ "groups_found": 3, "duplicates_removed": 3 }`

---

## Notes

Notes are standalone documents organized into **folders**, each with tabbed **pages**
and its own **media**.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/notes` | Create a note |
| `GET` | `/notes` | List notes (paginated) |
| `GET` | `/notes/search` | Full-text search notes |
| `POST` | `/notes/reorder` | Batch-reorder notes (`POST /notes/folders/reorder` for folders) |
| `POST` | `/notes/{note_id}/restore` | Restore a soft-deleted note |
| `PATCH` | `/notes/{note_id}/pin` | Toggle pin |
| `GET` | `/notes/export/markdown` · `/json` · `/html` | Export the whole notes collection |
| `POST` | `/notes/import/file` | Import notes from an uploaded file (`.json` / Markdown `.zip`; oversized uploads → `413`) |
| `GET` | `/notes/{note_id}/export/markdown` | Export one note as a `.md` file |
| `POST` | `/notes/import/markdown` | Import a `.md` file as a new note |
| `POST` | `/notes/web-clip` | Fetch a URL's text as markdown (SSRF-hardened; creates no note) |
| `GET` | `/notes/{note_id}` | Get a note (with pages) |
| `PATCH` | `/notes/{note_id}` | Update a note |
| `POST` | `/notes/folders` · `GET` · `PATCH /{id}` · `DELETE /{id}` | Folder CRUD |
| `POST` | `/notes/{note_id}/pages` | Add a page |
| `PATCH` | `/notes/{note_id}/pages/{page_id}` | Update a page |
| `DELETE` | `/notes/{note_id}/pages/{page_id}` | Delete a page |
| `POST` | `/notes/{note_id}/pages/reorder` | Reorder pages |
| `POST` | `/notes/{note_id}/media` | Attach media (upload) |
| `POST` | `/notes/{note_id}/media/from-path` | Attach media from a local file path (desktop) |
| `GET` | `/notes/{note_id}/media` | List a note's media |
| `GET` | `/notes/{note_id}/media/{media_id}/file` | Download a note media file |
| `DELETE` | `/notes/{note_id}/media/{media_id}` | Delete note media |
| `POST` | `/notes/{note_id}/media/{media_id}/ocr` | OCR a note image (`?lang=eng`) |

### Web-clip
```
POST /notes/web-clip        { "url": "https://example.com/article" }
```
Fetches the page **server-side** through an SSRF-hardened extractor (internal /
loopback addresses blocked on every hop, including redirects) and returns
`{ "markdown": "…" }`. It does **not** create or attach to a note — the caller
decides where to put the content.

### Import notes
```
POST /notes/import/file     (multipart/form-data, field: file)
     ?as_job=true|false
```
Accepts a LifeLogr notes `.json` export or a Markdown `.zip` (the formats
`GET /notes/export/json` and `/notes/export/markdown` produce). The upload is
spooled to disk behind the shared import size cap (`MAX_IMPORT_SIZE_BYTES`) —
an oversized file, or an oversized zip member (decompression bomb), is rejected
with **`413`** instead of being read into memory. `as_job=true` runs the insert
loop as a job and returns `202 { "job_id", "kind" }`. **Response (synchronous):**
`{ "imported": n, "skipped": n, … }`.

---

## Tags

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/tags` | Create a tag (optional `parent_id` for hierarchy) |
| `GET` | `/tags` | List tags |
| `GET` | `/tags/tree` | Hierarchical tree with `children` |
| `GET` | `/tags/{tag_id}` | Get a tag |
| `PATCH` | `/tags/{tag_id}` | Rename a tag |
| `DELETE` | `/tags/{tag_id}` | Delete a tag |

Tags are **shared** across entries and notes.

---

## Templates

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/templates` | List templates (built-in + custom) |
| `POST` | `/templates` | Create a custom template |
| `PATCH` | `/templates/{template_id}` | Update (custom only) |
| `DELETE` | `/templates/{template_id}` | Delete (custom only) |

```json
{ "name": "My Template", "body": "## Section 1\n\n## Section 2\n" }
```

---

## Media

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/media` | Upload a media file (max 25 MB → `400`) |
| `POST` | `/media/batch` | Upload multiple files |
| `POST` | `/media/from-path` | Import from a local path (desktop drag-drop; sandboxed by `validate_import_path`) |
| `GET` | `/media/all` | Media timeline (gallery; bounded pagination + optional type filter) |
| `GET` | `/media/entry/{entry_id}` | List media for an entry |
| `GET` | `/media/{media_id}` | Media metadata |
| `GET` | `/media/{media_id}/file` | Download the binary |
| `GET` | `/media/{media_id}/thumb` | Cached thumbnail (≤640 px WebP; encrypted items are served decrypted from an encrypted `.webp.llm1` sibling). The UI uses this for the lightbox ≤ 2× viewport and rewrites markdown `/file` images to it |
| `POST` | `/media/{media_id}/ocr` | OCR an image (`?lang=eng`) |
| `DELETE` | `/media/{media_id}` | Delete media (cleans up the file) |

### Upload
```
POST /media        (multipart/form-data: file, entry_id, caption?)
```
**Response:** `MediaResponse` (`id`, `entry_id`, `filename`, `media_type`,
`file_size`, `caption`, …).

### Media timeline
```
GET /media/all?offset=0&limit=50&media_type=image
```

| Param | Type | Default | Description |
|---|---|---|---|
| `offset` | int | `0` | Must be ≥ 0 |
| `limit` | int | `50` | Bounded **1–200** (SQLite reads `LIMIT -1` as "all rows", so the limit is clamped, not defaulted to unbounded) |
| `media_type` | string | — | One of `image` · `video` · `audio` · `document` (anything else → `422`) |

**Response:** `MediaTimelineResponse` — `items` (media metadata plus the owning
entry's date and title, for grouping) and `total`.

### OCR
```
POST /media/{media_id}/ocr?lang=eng
```
**Response:** `{ "text": "recognized text…" }`

`lang` is a Tesseract code — `eng` or `tam` (see Settings → Appearance → OCR
language). The note-image endpoint `POST /notes/{note_id}/media/{media_id}/ocr` behaves
identically. Images are stored as WebP; OCR runs locally via **Tesseract** (never leaves
the device). Returns HTTP 400 for an unsupported language code, or HTTP 500 with an
install hint if Tesseract or the requested language pack is missing.

---

## Recordings

Voice clips attached to entries.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/recordings` | Upload a recording (`file` + `entry_id`) |
| `POST` | `/recordings/start` | Start a backend-driven recording |
| `POST` | `/recordings/stop` | Stop and persist the recording |
| `GET` | `/recordings/entry/{entry_id}` | List recordings for an entry |
| `GET` | `/recordings/{recording_id}` | Get recording metadata |
| `DELETE` | `/recordings/{recording_id}` | Delete a recording |

**Response (`VoiceRecordingResponse`):** includes `duration_seconds`,
`audio_format`, and `media_id` (the recording is stored as media).

> **Speech-to-text transcription is not available** in this release. Recordings are
> stored as audio attachments only.

---

## Video Notes

Short video clips attached to entries.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/videos` | Upload a video note |
| `GET` | `/videos/entry/{entry_id}` | List videos for an entry |
| `GET` | `/videos/{video_id}` | Video metadata |
| `GET` | `/videos/{video_id}/file` | Download the video file |
| `DELETE` | `/videos/{video_id}` | Delete a video note |

---

## Search

### Global Search
```
GET /search?q={query}&mode=hybrid&tag_ids=1,2&date_from=2026-01-01&date_to=2026-12-31&offset=0&limit=20
```

| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | **Required.** Query |
| `mode` | string | `hybrid` | `keyword` · `semantic` · `hybrid` |
| `tag_ids` | string | — | Comma-separated tag IDs |
| `mood` | string | — | Filter by mood |
| `date_from` / `date_to` | string | — | `YYYY-MM-DD` |
| `offset` / `limit` | int | `0` / `20` | Pagination (`limit` capped at 100) |

| Mode | Description |
|---|---|
| `keyword` | SQLite FTS5 full-text, BM25-ranked |
| `semantic` | Meaning-based via `nomic-embed-text` embeddings |
| `hybrid` | Keyword + semantic via Reciprocal Rank Fusion |

**Response:** `GlobalSearchResponse` — `items` (each with `snippet` of highlighted
match, `rank`, a nullable `similarity_score`, and a `type` discriminator
`"entry" | "note"`), `total`, `offset`, `limit`. Results span entries and notes.

> Semantic / hybrid modes require the embedding model and enriched entries. If a cloud
> AI provider is active, embeddings are generated through it.

---

## AI

AI runs **locally via Ollama by default** and can optionally route through a cloud
provider (see [AI Providers](#ai-providers)). When a cloud provider is active, these
endpoints call it; otherwise they call local Ollama. Ollama is the automatic fallback
if the cloud provider is unreachable.

### Status & models
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/ai/status` | Service status (Ollama availability, model, embed model) |
| `POST` | `/ai/pull-model?model=…` | Trigger a background Ollama model pull → `{job_id}` |
| `GET` | `/ai/pull-model/{job_id}` | Poll pull progress (jobs are in-memory; TTL 1 h, cap 50) |
| `DELETE` | `/ai/pull-model/{job_id}` | Cancel a pull |

### On-demand text tools
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/ai/grammar-check` | Grammar check |
| `POST` | `/ai/spell-check` | Spell check |
| `POST` | `/ai/rewrite` | Rewrite (style/instructions) |
| `POST` | `/ai/rewrite-for-clarity` | Rewrite for clarity |
| `POST` | `/ai/change-tone` | Change tone |
| `POST` | `/ai/change-voice` | Active ↔ passive voice |
| `POST` | `/ai/expand` | Expand text |
| `POST` | `/ai/define-text` | Define terms |
| `POST` | `/ai/analyze-text` | Emotions/themes/summary of text |
| `POST` | `/ai/suggest-tags` | Suggest tags for content |
| `POST` | `/ai/continue-writing` | Writer's-block continuation |
| `POST` | `/ai/tool/{tool_id}` | **Generic registry tool** (see below) |

#### Generic tool (`POST /ai/tool/{tool_id}`)
Registry-driven tools — `result` returned as plain text:

| `tool_id` | Output |
|---|---|
| `rewrite` | rewrite in the author's own voice; `param` = a mode (e.g. tone/style instruction set) |
| `summarize` | summary; `param` selects a mode (sentences / bullets / actions …) |
| `expand` | restrained elaboration in the author's voice (~30 % longer) |
| `shorten` | condensed (~half length) |
| `title` | concise (≤8 words) title |
| `translate` | translation into `param` language — one of 10 fixed languages (default `Spanish`) |

**Body:** `{ "text": "…", "param": "French" }` (`param` optional, validated against
the tool's allowed values). **Response:** `{ "result": "…" }`.
Errors: `404` unknown tool · `400` invalid `param` · `422` empty `text`
(Pydantic `min_length=1`).

### Insights (background-generated, read here)
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/ai/themes` | Recurring themes across entries |

> Background analysis (summary, sentiment, reflection prompts, tag suggestions,
> embeddings) runs automatically after you save an entry, controlled by the per-feature
> toggles in **Settings → AI**.

---

## AI Providers

Manage optional cloud providers. All cloud presets speak the OpenAI chat-completions
API: **OpenAI, Groq, OpenRouter, Kimi (Moonshot), Google Gemini**, plus a **Custom**
endpoint. API keys are AES-GCM encrypted at rest and **never returned** by the API.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/ai/providers/presets` | Catalogue of provider presets (label, base URL, defaults) |
| `GET` | `/ai/providers` | List configured providers |
| `POST` | `/ai/providers` | Add a provider (`name`, `preset`, `base_url`, `model`, `api_key?`) |
| `PATCH` | `/ai/providers/{provider_id}` | Update a provider |
| `DELETE` | `/ai/providers/{provider_id}` | Delete a provider |
| `POST` | `/ai/providers/{provider_id}/activate` | Set as the active provider |
| `POST` | `/ai/providers/{provider_id}/test` | Probe the endpoint (1-token completion) |
| `GET` | `/ai/providers/{provider_id}/models` | List models the endpoint exposes (`GET /models`) |
| `POST` | `/ai/providers/models` | Preview models for a not-yet-saved provider config |

**Precedence:** the active provider is used; if none is active (or it's the `ollama`
preset), local Ollama is used. See [Privacy & Data Egress](#system) for what this
means for data leaving the device.

---

## TTS

Read-aloud via Microsoft Edge TTS, cached on disk.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/tts/voices` | List available voices (server-side cached 24 h) |
| `GET` | `/tts/entry/{entry_id}?voice=…&rate=…&volume=…&pitch=…` | Synthesize an entry → **MP3 audio blob** (Range-capable). `422` when the entry has no readable text |
| `POST` | `/tts/speak` | Synthesize arbitrary text → `{ "key": "<cache-key>" }` (empty key for blank text) |
| `GET` | `/tts/file/{key}` | Fetch a cached TTS audio file by key (Range-capable) |
| `POST` | `/tts/prewarm` | Background-cache TTS for an entry |

**Body (`/tts/speak`):** `{ "text": "…", "voice": "en-US-AvaNeural", "rate": "+0%", "volume": "+0%", "pitch": "+0Hz" }`
**Response:** `{ "key": "…" }` — play it back via `GET /tts/file/{key}`.
Text is capped at **50,000 characters** per request; longer input is rejected.

---

## Prompts

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/prompts/today` | Today's writing prompt |

---

## Encryption

AES-256-GCM with a scrypt-derived key (per-item salt).

### Entry encryption
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/entries/{entry_id}/encryption/encrypt` | Encrypt an entry |
| `POST` | `/entries/{entry_id}/encryption/decrypt` | Decrypt an entry |
| `GET` | `/entries/{entry_id}/encryption/status` | Encryption status |

### Note encryption
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/notes/{note_id}/encryption/encrypt` | Encrypt a note |
| `POST` | `/notes/{note_id}/encryption/decrypt` | Decrypt a note |
| `GET` | `/notes/{note_id}/encryption/status` | Encryption status |

**Body:** `{ "passphrase": "…" }`

### Global text encryption
Selection-level encrypt/decrypt of arbitrary text (used by the editor's
encrypt-selection action). Both refuse with `403` while the app runs on the
default `SECRET_KEY`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/encryption/encrypt-text` | Encrypt text with a passphrase |
| `POST` | `/encryption/decrypt-text` | Decrypt a payload |

---

## Tasks

Hierarchical tasks — a **tree**. The API returns **flat rows**; the client
assembles the tree from `parent_id` plus the fractional sibling `position`.
Kanban-style status stages drive the columns; `completed_at` is maintained by
the service on status transitions (never sent by the client).

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/tasks` | Create a task (optionally nested under `parent_id`) |
| `GET` | `/tasks` | List tasks (flat; optional stage filter) |
| `POST` | `/tasks/reorder` | Apply a drag-drop batch (new parents + fractional positions) |
| `GET` | `/tasks/{task_id}` | Get a task (soft-deleted rows included — trash needs them) |
| `PATCH` | `/tasks/{task_id}` | Update a task |
| `DELETE` | `/tasks/{task_id}` | Soft-delete the task **and its subtree** |
| `POST` | `/tasks/{task_id}/restore` | Restore a soft-deleted task subtree |

### Create Task
```
POST /tasks
```
```json
{
  "title": "Draft the trip itinerary",
  "notes": "Trains first, then hotels",
  "status": "todo",
  "priority": "high",
  "start_date": "2026-05-20T09:00:00",
  "due_date": "2026-06-01T17:00:00",
  "progress": 30,
  "parent_id": null,
  "linked_entity_type": "entry",
  "linked_entity_id": 42
}
```
**Response:** `201` → `TaskResponse`. `status` is `todo` · `in_progress` ·
`done` (default `todo`); `priority` is `low` · `normal` · `high` · `highest`
(default `normal`); `progress` is an optional 0–100 integer; `title` ≤ 255
chars, `notes` ≤ 100,000. `linked_entity_type`/`linked_entity_id` are an
optional soft link to an **entry** or **note** and must be sent together
(`422` if only one is present).

### List Tasks
```
GET /tasks?status=in_progress&include_done=true&include_deleted=false
```
Returns `list[TaskResponse]` (flat — build the tree client-side). `include_done`
defaults to `true`, `include_deleted` to `false`. An unknown `status` value
returns `400`.

### Update Task
```
PATCH /tasks/{task_id}
```
Partial update. `parent_id` honours absent-vs-`null` semantics: an explicit
`null` **promotes the task to a root**, while a real id reparents it
(cycle-guarded — self-parenting or nesting a task under one of its own
children returns `400`). `linked_entity_type`/`linked_entity_id` follow the
same rule (explicit `null` clears the link). Setting `status` moves the card
between Kanban columns; the service sets/clears `completed_at`.

### Delete / restore
`DELETE /tasks/{task_id}` soft-deletes the task **and its whole subtree**
(`204`); descendants share the delete stamp so the daily trash sweep treats
them as one unit. `POST /tasks/{task_id}/restore` brings the subtree back
losslessly — a restored child whose parent is still trashed surfaces as a root
orphan rather than being silently re-parented. Tasks past the trash retention
period are purged by the **daily sweep** (there is no per-task purge endpoint,
unlike entries).

### Reorder
```
POST /tasks/reorder
```
```json
{ "items": [ { "id": 3, "parent_id": 1, "position": 1.5 } ] }
```
Applies a drag-drop batch — each row carries its new parent and fractional
sibling position (`position` ≥ 0; `items` must be non-empty). The batch is
all-or-nothing and cycle-checked against both the batch's own edges and the
stored tree: `404` if any id is unknown, `400` on a cycle. **Response:**
`{ "reordered": n }`.

---

## Events

Calendar events — one-shot or **recurring** (`daily`/`weekly`/`monthly`/
`yearly` + `interval`, weekly `weekdays`, `until`). An event with `notify_at`
set fires a desktop notification once. Events absorbed the removed reminders
module: legacy reminder rows were migrated into events at boot, and an event's
`notify_at` is the notification-bearing case.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/events` | Create an event (one-shot or recurring) |
| `GET` | `/events` | Occurrences starting within `[from, to)` (recurrence materialised) |
| `GET` | `/events/trash` | Soft-deleted events (restorable trash, newest first) |
| `POST` | `/events/import.ics` | Import events from ICS (iCalendar) text |
| `GET` | `/events/export.ics` | Download every non-deleted event as an ICS file |
| `GET` | `/events/{event_id}` | Get an event (soft-deleted rows included) |
| `PATCH` | `/events/{event_id}` | Update an event |
| `DELETE` | `/events/{event_id}` | Soft-delete an event (restorable) |
| `POST` | `/events/{event_id}/restore` | Restore a soft-deleted event |

### Create Event
```
POST /events
```
```json
{
  "title": "Dentist",
  "description": "Checkup",
  "start_at": "2026-06-02T10:00:00",
  "end_at": "2026-06-02T10:45:00",
  "all_day": false,
  "color": "#3b82f6",
  "recurrence": "weekly",
  "interval": 1,
  "weekdays": "0,4",
  "until": "2026-08-31",
  "notify_at": "2026-06-02T09:45:00"
}
```
**Response:** `201` → `EventResponse`. Validation (`422`): `end_at` must not
precede `start_at`; `weekdays`/`until` require `recurrence` to be set;
`weekdays` applies **only** to weekly recurrence and is a comma-separated day
list (`0` = Mon … `6` = Sun, ≤ 13 chars); `interval` is 1–1000; `title` ≤ 255
chars, `description` ≤ 100,000. Leave `recurrence` `null` for a one-shot event.

### List occurrences
```
GET /events?from=2026-06-01T00:00:00&to=2026-07-01T00:00:00
```
`from` and `to` are **required** datetime query params. Returns
`list[EventOccurrence]` — every occurrence (not event) that **starts** within
the half-open `[from, to)` window: recurring events are expanded into one row
per repetition, a non-recurring event yields exactly one. Each occurrence
carries `event_id`, `title`, `color`, `all_day`, `occurrence_start`,
`occurrence_end`.

### Update Event
```
PATCH /events/{event_id}
```
Partial update. Nullable fields — `description`, `end_at`, `color`, `notify_at`,
`recurrence`, `weekdays`, `until` — accept an **explicit `null`** to *clear*
them (a field left out is left untouched; sending `recurrence: null` is how you
turn a recurring event into a one-shot one). Non-nullable fields (`title`,
`start_at`, `all_day`, `interval`) apply only when sent non-null. `end_at`
before `start_at` returns `400`; invalid `weekdays` tokens are rejected with
`422`.

### ICS import / export
```
POST /events/import.ics        (body: text/plain ICS content, ≤ 1,000,000 chars)
GET  /events/export.ics        (→ text/calendar attachment "lifelogr-events.ics")
```
Import maps `RRULE`s onto LifeLogr's recurrence columns where they fit
(daily/weekly/monthly/yearly + `INTERVAL` + `BYDAY` + `UNTIL`); anything else
imports as a one-time event and is reported in `warnings`. **Response:**
`{ "imported": n, "warnings": [...] }`.

### Notifications
Event notification jobs (`event_notify_{id}`) are APScheduler `DateTrigger`
jobs. Every mutating endpoint above **re-arms** them immediately, so an event
created or edited while the app is open fires without a restart. Missed
notifications (app closed at `notify_at`) are caught up ~30 s after launch;
anything missed by more than **24 h** is marked delivered without firing.

---

## Export

Whole-journal document exports (in addition to the per-format entry exports under
`/entries/export/*`).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/export/html?start_date=…&end_date=…` | Styled single HTML document |
| `GET` | `/export/pdf?start_date=…&end_date=…` | PDF (desktop — bundled fpdf2) |
| `GET` | `/export/obsidian-vault` | Obsidian-compatible Markdown ZIP (formerly `/export/markdown`, which was shadowed by the entries router and never reachable) |

> Exports never include encrypted content in cleartext.

---

## Backup & Cloud Providers

### Local backup & schedule
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/backup/export` | Download a full `.tar.gz` (DB + media) |
| `POST` | `/backup/import` | Restore from an uploaded `.tar.gz` (manifest-verified, path-traversal-safe, atomic) |
| `POST` | `/backup/verify` | Check an uploaded archive's integrity manifest **without** restoring; returns `{valid, legacy, files, bytes, created_at, errors[], missing[]}` |
| `POST` | `/backup/schedule` | Schedule an automated backup (cron) |
| `GET` | `/backup/schedule` | Current schedule |
| `GET` | `/backup/schedule/status` | Current schedule + last-run status |
| `DELETE` | `/backup/schedule` | Remove the schedule |

### Config & cloud run
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/backup/config` | Create a backup config (provider + credentials + cron) |
| `GET` | `/backup/config` | List backup configs |
| `DELETE` | `/backup/config/{config_id}` | Delete a config |
| `POST` | `/backup/config/{config_id}/test` | Test a cloud connection |
| `POST` | `/backup/config/migrate-credentials` | Upgrade legacy v1 credentials → v2 (HKDF) |
| `POST` | `/backup/run` | Incremental backup to the configured provider |
| `POST` | `/backup/run-now` | Run a backup immediately (local or cloud) |
| `GET` | `/backup/snapshots` | Paginated backup history |
| `DELETE` | `/backup/snapshots/{snapshot_id}` | Delete a snapshot (+ cloud file) |
| `POST` | `/backup/restore` | Restore from the latest cloud backup |

### OAuth cloud providers
Each provider exposes the same pair; the callback is served on the loopback
`127.0.0.1:18765` so the sign-in round-trips locally. Tokens are encrypted at rest and
auto-refreshed.

| Method | Path | Provider |
|---|---|---|
| `GET` | `/backup/google-drive/auth-url` · `/callback` | Google Drive (`drive.file`, `drive.appdata`) |
| `GET` | `/backup/onedrive/auth-url` · `/callback` | OneDrive (`Files.ReadWrite.AppFolder offline_access`) |
| `GET` | `/backup/dropbox/auth-url` · `/callback` | Dropbox (`token_access_type=offline`) |
| `GET` | `/backup/box/auth-url` · `/callback` | Box (rotating refresh tokens) |

**WebDAV / Synology NAS** are configured via `POST /backup/config` with
`provider: "webdav"` (Synology is stored as `webdav`).

---

## Sync

Device sync for the mobile companion — an **encrypted, session-scoped**
delta-sync protocol. It runs on a **separate LAN listener** (bound to the
machine's LAN IP, port `SYNC_LISTENER_PORT` — default **18766**) which is
**off by default** (`PUT /settings/device-sync {"enabled": true}`) and serves
*only* this router, so nothing else is exposed on the LAN. Full protocol:
`docs/plans/sync-protocol.md`.

### Pairing & session (unenveloped)
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/sync/pair/init` | Start pairing → `{ "pairing_id", "salt" }`. The 6-digit `code` is returned **only to loopback callers** (the desktop's own Settings UI); a LAN caller never sees it |
| `GET` | `/sync/pair/pending` | The desktop's current pairing window → `{ "pairing_id", "salt", "device_name", "seconds_remaining" }`, **never the code**. Lets a phone that was only given the 6-digit code finish pairing · `404` when no window is open |
| `POST` | `/sync/pair/confirm` | Phone proves it holds the code → device credentials |
| `POST` | `/sync/session/open` | Open an encrypted session → session id used as `X-Sync-Session` |

### Session-scoped (enveloped)
Every request below carries the `X-Sync-Session: <id>` header and an
**encrypted envelope** body; responses are sealed the same way, so nothing
readable crosses the LAN:

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/sync/changes` | Delta pull since a cursor — body (inside the envelope): `{ "cursor", "entity" }` |
| `POST` | `/sync/push` | Apply phone-side changes (`{ "changes": [...] }`) → `{ "results" }` |
| `POST` | `/sync/media/manifest` | Manifest of media blobs to pull |
| `POST` | `/sync/bootstrap/manifest` | Per-entity row counts + the starting cursor |
| `POST` | `/sync/bootstrap/{entity}` | Full rows for one entity (offset/limit paged) |
| `POST` | `/sync/secret/media` | The media encryption key, sealed |

### Media & devices
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/sync/media/pull/{uuid}` | Raw media bytes — authenticated by an HMAC `X-Sync-Media-Proof` header instead of the JSON envelope (envelopes can't carry multi-MB bodies efficiently). `401` bad proof/expired session/revoked device · `404` unknown uuid or missing file |
| `GET` | `/sync/devices` | List paired devices (desktop-local management UI, loopback) |
| `POST` | `/sync/devices/{device_id}/revoke` | Revoke a device → `{ "status": "revoked" }` |

**Pull cursor format:** `"<timestamp>|<key[,key…]>"` — a **keyset** cursor
holding the page's max `updated_at` plus the entity's tiebreaker key (`id`,
or the composite `(entry_id, tag_id)` / `(note_id, tag_id)` pair on the two
junction tables). Pages are 50 rows; the phone pulls until an empty page. A
bare-timestamp (v1) cursor parses leniently as a zero key — the boundary
timestamp group is re-pulled once rather than rows being skipped.
`POST /sync/changes` returns `{ "cursor", "items", "tombstones",
"tombstone_cursor" }` (the tombstone cursor advances only on the page that
advanced the main cursor).

---

## Context

Local-context surfaces — everything stays on-device, nothing is persisted.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/context/photos` | List local images by date from a user-chosen directory (read-only scan) |
| `POST` | `/context/calendar` | Parse a local `.ics` calendar file (never persisted) |

---

## Jobs

Every endpoint that accepts `as_job=true` (large exports, imports, title
backfill, …) returns `{ "job_id": "…" }` instead of blocking. Poll it here:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/jobs/{job_id}` | Job status |
| `GET` | `/jobs/{job_id}/result` | Job result (when complete) |

---

## System

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/system/integrity` | Cached integrity report. The startup battery runs ~60 s after boot, so the report may be empty until then; findings also surface in Settings → Data → Maintenance |
| `POST` | `/system/integrity` | Re-run integrity checks |
| `POST` | `/system/integrity/rebuild-search-index` | Rebuild the FTS5 search index |
| `GET` | `/system/egress-report` | **Privacy egress report** (see below) |
| `POST` | `/system/client-errors` | Renderer error report → backend log (204; text-only fields, 20/min, deduplicated) |
| `GET` | `/system/shutdown-state` | `{busy, reasons, backups_in_progress, jobs}` — what a window close must not interrupt |

### Egress report
`GET /system/egress-report` returns a per-surface table of what leaves the device:

| Surface | `leaves_device` |
|---|---|
| Cloud AI tools & analysis | `true` only when a non-Ollama provider is active |
| Embeddings | mirrors the AI provider |
| Cloud backup | `true` only for configured providers |
| Web-clip | `false` (only the URL leaves; content stays local) |
| OCR | `false` (local Tesseract) |

The **Settings → Privacy** tab renders this report live.


## Settings

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/settings` | Get application settings |
| `PUT` | `/settings` | Update application settings |
| `GET` | `/settings/models` | List available AI models |
| `GET` | `/settings/storage-path` | Storage path info |
| `POST` | `/settings/storage-path` | Relocate the data directory |
| `POST` | `/settings/vacuum` | Vacuum the database |
| `POST` | `/settings/encrypt-media` | Run the media-encryption migration (encrypt/decrypt all attachment files to match `ENCRYPT_MEDIA`; `400` when media encryption is off) |
| `POST` | `/settings/recovery-kit/export` | Export a scrypt-wrapped recovery kit (`lifelogr-recovery.json`) |
| `POST` | `/settings/recovery-kit/import` | Import a recovery kit (probe-verifies it can read the data; `confirm_replace` required to replace an active non-default key) |
| `PUT` | `/settings/device-sync` | Enable/disable the LAN device-sync listener (`{"enabled": bool}`); persisted across restarts → `{ "enabled", "running", "host", "port", "persisted": true }` |

`GET /settings` is the API-consumer source of truth for the app version (`APP_VERSION`).
Its `device_sync` block reports the listener state (`{ "enabled", "running", "host", "port" }`)
that the desktop **Settings → Sync** tab renders.
The in-app **About** version is injected at frontend build time (`VITE_APP_VERSION`),
so it always matches the installed bundle.

---

## Error Responses

All errors use:
```json
{ "detail": "Error message describing what went wrong" }
```

| Code | Meaning |
|---|---|
| `200` | Success |
| `201` | Created |
| `204` | No Content (successful deletion) |
| `400` | Bad Request (invalid input; oversized media uploads — `MediaSizeError` — land here) |
| `403` | Forbidden (cross-origin destructive request, untrusted `Host` header, or default-`SECRET_KEY` text encryption) |
| `404` | Not Found |
| `409` | Conflict |
| `413` | Payload Too Large (recordings, backup and import endpoints convert oversized uploads to `413`) |
| `422` | Validation Error (Pydantic) |
| `429` | Too Many Requests (rate limited; destructive endpoints 5/60 s in all environments) |
| `500` | Internal Server Error |
| `501` | Not Implemented (missing optional dependency) |
| `502` | Upstream failure (e.g. TTS synthesis error) |

### Validation errors (422)
```json
{
  "detail": [
    { "loc": ["body", "entry_date"], "msg": "field required", "type": "missing" }
  ]
}
```

### Interactive docs
In development, interactive API docs are available at:
- **Swagger UI:** `http://localhost:8000/docs` (ReDoc is permanently disabled)

> Disabled in production (`APP_ENV=production`).
