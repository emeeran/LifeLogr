# LifeLogr — Agent Context

## Project Purpose
> LifeLogr is a versatile, local-first **journaling + notes** app for Linux
> (Ubuntu 24.04). It provides a rich markdown writing experience with media
> attachments and voice/video clips, on-device OCR (Tesseract), hybrid
> full-text + semantic search, per-item AES-256-GCM encryption,
> optional encrypted cloud backup (Google Drive, OneDrive, Dropbox, Box,
> WebDAV/Synology), and an AI writing assistant that runs **locally via Ollama by
> default** (optionally any OpenAI-compatible cloud provider). Two builds ship: a
> Tauri desktop app and a browser web app — both single-user, backend bound to
> `127.0.0.1`, all data on disk.

## Tech Stack
| Layer      | Technology                                                          |
|------------|---------------------------------------------------------------------|
| Backend    | Python 3.11+, FastAPI (async), Pydantic v2, SQLAlchemy 2.x          |
| Database   | SQLite (WAL mode, FK enforced) + FTS5 + local embeddings           |
| Frontend   | Vue 3 SPA · Vite · TypeScript · Pinia · TailwindCSS v4              |
| Desktop    | Tauri v2 (Rust) shell + PyInstaller-bundled backend sidecar         |
| AI / OCR   | Ollama (local default; optional cloud), Tesseract OCR               |
| Packaging  | `uv` for Python (never pip); npm for frontend; cargo for Tauri      |
| Testing    | pytest, httpx, pytest-asyncio; Vitest; Playwright                   |
| Linting    | ruff, mypy (strict); vue-tsc                                        |
| OS         | Ubuntu 24.04 LTS                                                    |

## Key Commands
```bash
make setup        # Install dependencies
make test         # Run tests
make lint         # ruff + mypy
make run          # Start dev server
```

## Project Structure
```
lifelogr/
├── backend/
│   ├── app/
│   │   ├── main.py          # FastAPI entry point
│   │   ├── core/            # Config, DB session, security
│   │   ├── routers/         # Route handlers
│   │   ├── models/          # ORM models
│   │   ├── schemas/         # Pydantic schemas
│   │   └── services/        # Business logic
│   ├── tests/
│   │   ├── unit/
│   │   └── integration/
│   ├── .env                 # Local secrets (never commit)
│   └── pyproject.toml
├── docs/                    # ARCHITECTURE + manual/ + design/
├── AGENTS.md                # ← You are here
└── Makefile
```

## Conventions
- All secrets go in `backend/.env` — never hardcode.
- `uv add <pkg>` to add dependencies; `uv run pytest` to run tests.
- Each PR must include updated tests and passing lint.
- SQLite uses WAL mode + FK enforcement automatically (see `database.py` event listener).
- **Schema migrations are inline**, not Alembic: `database.py:_migrate_schema` (`_COLUMN_MIGRATIONS` + `_INDEX_MIGRATIONS`) is the canonical, idempotent desktop migration path. Add new columns/indexes there. (Alembic was removed to avoid drift between two competing systems.)
- **Removed features stay removed (slimming, 2026-12):** Calendar events /
  scheduling + desktop notifications, Tasks, the Stats dashboard, and Read
  Aloud (Edge TTS) were deleted outright. Their `events`/`tasks` (and legacy
  `reminders`) tables are left **dormant** in user DBs — never drop them in
  `_drop_removed_feature_tables`, and never add ORM models/migrations for
  them (locked by `tests/unit/test_boot_teardown.py`). The journal month
  calendar of entries, per-entry weather `EntryEvent`s, and the read-only
  `.ics` context drawer (`services/ics_service.py`) are separate and stay.
- **Mobile sync entities are registry-driven:** the synced entity set is
  `_SYNC_TABLES` in `services/sync_service.py` and MUST stay in lockstep with
  `docs/schema/mobile-store.sql` (the phone's store schema). A new synced
  entity needs, in the same PR: `uuid` + `updated_at` on the model **and** in
  `_COLUMN_MIGRATIONS`, a backfill entry in both `_migrate_schema` passes
  (uuid + updated_at), a keyset index `(updated_at, id)` in `_INDEX_MIGRATIONS`,
  and — for tables with no soft delete — a `_TOMBSTONE_TABLES` entry (purge
  paths hard-delete soft-delete tables too: entries/notes/note_folders are
  all listed). Phone push (`_FIELD_GROUPS`) covers entries/notes. Retired
  entities (`_RETIRED_ENTITIES`: events/tasks) answer old phones' pull and
  bootstrap with empty, caught-up pages instead of a 400. The desktop pairing
  UI is Settings → Data → Devices (`GET/PUT /settings/device-sync`,
  `POST /sync/pair/init`, `GET /sync/devices`, `POST /sync/devices/{id}/revoke`).
- **FTS5 setup runs in all builds** (including PyInstaller): the `pysqlite3` swap in `app/main.py` fixes the qualified-column bug that previously forced skipping FTS in frozen builds.
- **Tags are split by entity:** **journal entries carry explicit tags** — the
  chip row at the bottom of `EntryEditor` is the tag editor, sent as `tag_ids`
  on save; a `#token` in an entry's body is plain text and never creates tags.
  **Notes keep the tags-in-text convention:** a note's tags are the `#hashtags`
  in its body, extracted by `services/hashtag.py` (`extract_hashtags` +
  `resolve_tag_ids`) and synced on save, with inline `#` autocomplete
  (`composables/useInlineTags.ts`, `components/editor/TagAutocomplete.vue`).
- **Notes are hierarchical:** `NoteFolder` supports nesting (sub-folders) with an acyclic guard; pages are tabbed sections within a note.
- **Notes autosave** (debounced, `lifelogr-autosave-interval`; toggle
  `lifelogr-notes-autosave`, default on). Hosts call the editor's `flush()` before
  switching notes and the router guard calls `ui.flushNotesEditor()` first, so the
  unsaved-changes prompt only appears for edits that genuinely weren't saved.
- **Note links:** `[[Title]]` / `[[Title|label]]` in note bodies (`utils/noteMarkdown.ts`,
  code-aware). Backlinks are computed on read (`GET /notes/{id}/backlinks`, mobile
  `notes_backlinks`) — no link table, so nothing new to sync.
- **Notes menus are data:** row / note / page actions go through
  `components/common/ActionMenu.vue` (floating menu on desktop, bottom sheet on
  mobile; right-click or long-press via `composables/useLongPress.ts`). Gate
  platform-specific UI on `caps` from `utils/runtime.ts`, never on `isTauri`
  (it is also true in the Android shell).
- **DB boot safety:** `core/database` takes a rotating `lifelogr.db.boot-bak-*` snapshot before migrations; if `PRAGMA integrity_check` fails at boot, the newest good snapshot is restored and the corrupt file is quarantined (`_CORRUPT_PREFIX`).
- Never use silent `except: pass` — always log with context (`logger.warning`).
- Backup import validates tar members for path traversal before extraction.
- **Soft delete is restorable trash:** entry/note soft delete keeps media rows
  and files (restore is lossless). Permanent cleanup happens only in
  `EntryService.purge` (explicit `DELETE /entries/{id}/purge`, or the daily
  trash sweep past `TRASH_RETENTION_DAYS`). Any new delete path must unlink
  files only AFTER the DB commit succeeds.
- Body size limit: `max_length=1_000_000` on `EntryCreate.body`.
- **Versioning:** `make bump V=x.y.z` updates all seven sources — `backend/pyproject.toml`, `backend/app/core/config.py` (`APP_VERSION`), `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/tauri.conf.json`, `frontend/package.json`, AND `mobile/src-tauri/Cargo.toml` + `mobile/src-tauri/tauri.conf.json` (the Android APK's `versionName`/`versionCode`) — together (these drive the `.deb`/AppImage filename). The About tab shows the version injected at **frontend build time** via `VITE_APP_VERSION` (see `frontend/src/version.ts`); the build passes it from `Cargo.toml` (`desktop/Makefile` + `.github/workflows/build.yml`), so the UI always matches the bundle without waiting for the backend. The backend's `APP_VERSION` (via `/api/v1/settings`) is the API-consumer source of truth. The `.deb` build auto-generates a `SECRET_KEY`.
- **Mobile sync engine (Phase E):** the phone half of
  `docs/plans/sync-protocol.md` is `mobile/src-tauri/core/src/sync/` with a
  transport-injected dispatch (`sync::dispatch`) separate from the store
  commands. Mutating entries/notes commands MUST enqueue a `sync_outbox` op
  (inside the same transaction) or their changes never reach the desktop;
  field groups mirror the desktop's `_FIELD_GROUPS`. All crypto is
  byte-exact with `sync_service.py`/`encryption_service.py` and pinned by
  `mobile/src-tauri/core/tests/sync_roundtrip.rs` vectors — regenerate
  those from Python when a primitive changes. See `mobile/README.md`.
- **AI tools are registry-driven:** the editor's AI tools are defined once in `frontend/src/composables/aiToolRegistry.ts` (id/label/icon/endpoint/resultField/param). The AI drawer, right-click context menu, and `useAiTools` composable all iterate it — no per-tool boilerplate. Tools backed by the generic `POST /api/v1/ai/tool/{tool_id}` endpoint also need a prompt builder added to `backend/app/services/ai_tool_registry.py`.
