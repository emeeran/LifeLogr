# LifeSuvadi — Agent Context

## Project Purpose
> LifeSuvadi is a versatile, local-first **journaling + notes** app for Linux
> (Ubuntu 24.04). It provides a rich markdown writing experience with media
> attachments and voice/video clips, on-device OCR (Tesseract), hybrid
> full-text + semantic search, per-item AES-256-GCM encryption,
> optional encrypted cloud backup (Google Drive, OneDrive, Dropbox, Box,
> WebDAV/Synology), and an AI writing assistant that runs **locally via Ollama by
> default** (optionally any OpenAI-compatible cloud provider). It ships as a
> browser web app — single-user, backend bound to `127.0.0.1`, all data on disk —
> plus a Tauri Android phone app (`mobile/`, with its own Vue UI in `mobile/ui`) that syncs with it over the LAN.
> (The Tauri desktop shell and its PyInstaller sidecar were removed.)

## Go server (groot-go) — port in progress
- The backend is moving from Python to Go on groot-go, route by route:
  read `docs/MIGRATION.md` before touching `app/`, `cmd/` or a Python route.
  `app/` + `cmd/lifesuvadi/` are ours; `groot/`, `.groot/`, `groot.mk`,
  `docs/groot/` and `web/embed.go` are synced from groot-go — fix bugs there,
  then `make groot-upstream`; never import `app/` from `groot/`.
- The Go binary embeds `web/dist`, answers ported `/api/v1` routes from the
  same `lifelogr.db`, and forwards the rest to the Python backend. Ported
  routes keep the Python wire format (bare JSON, `{"detail": …}`), and Python
  still owns the schema.
- Go tests call the real handler against a real SQLite file with the real
  schema (`app/testdata/schema.sql`); expected values are literals. Standard
  library first: a new Go dependency needs a reason in the PR.
- `web/` is the React UI (pnpm); its groot kit (`web/vendor/groot`,
  `web/vite.groot.ts`, `web/tsconfig.groot.json`) is synced and read-only.
- `make go-check` vets and tests Go; `make build` builds the UI and `bin/lifesuvadi`.

## Conventions
- All secrets go in `backend/.env` — never hardcode, never commit it.
- Python packaging is `uv` only, never pip: `uv add <pkg>` to add dependencies; `uv run pytest` to run tests.
- Each PR must include updated tests and passing lint.
- SQLite uses WAL mode + FK enforcement automatically (see `database.py` event listener).
- **Schema migrations are inline**, not Alembic: `database.py:_migrate_schema` (`_COLUMN_MIGRATIONS` + `_INDEX_MIGRATIONS`) is the canonical, idempotent migration path. Add new columns/indexes there. (Alembic was removed to avoid drift between two competing systems.)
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
- **FTS5 setup runs in all builds** on the stdlib `sqlite3` (the PyInstaller-only `pysqlite3` swap went with the desktop shell).
- **Tags are split by entity:** **journal entries carry explicit tags** — the
  chip row at the bottom of `EntryEditor` is the tag editor, sent as `tag_ids`
  on save; a `#token` in an entry's body is plain text and never creates tags.
  **Notes keep the tags-in-text convention:** a note's tags are the `#hashtags`
  in its body, extracted by `services/hashtag.py` (`extract_hashtags` +
  `resolve_tag_ids`) and synced on save, with inline `#` autocomplete
  (`composables/useInlineTags.ts`, `components/editor/TagAutocomplete.tsx`).
- **Area guides load on demand:** web UI (React) conventions live in `web/CLAUDE.md`, the phone UI's (Vue) in `mobile/ui/CLAUDE.md`, the phone sync engine in `mobile/CLAUDE.md`, and the version-bump / release procedure in the `release` skill (`.claude/skills/release/SKILL.md`).
- **Notes are hierarchical:** `NoteFolder` supports nesting (sub-folders) with an acyclic guard; pages are tabbed sections within a note.
- **Note links:** `[[Title]]` / `[[Title|label]]` in note bodies (`utils/noteMarkdown.ts`,
  code-aware). Backlinks are computed on read (`GET /notes/{id}/backlinks`, mobile
  `notes_backlinks`) — no link table, so nothing new to sync.
- **DB boot safety:** `core/database` takes a rotating `lifelogr.db.boot-bak-*` snapshot before migrations; if `PRAGMA integrity_check` fails at boot, the newest good snapshot is restored and the corrupt file is quarantined (`_CORRUPT_PREFIX`).
- Never use silent `except: pass` — always log with context (`logger.warning`).
- Backup import validates tar members for path traversal before extraction.
- **Soft delete is restorable trash:** entry/note soft delete keeps media rows
  and files (restore is lossless). Permanent cleanup happens only in
  `EntryService.purge` (explicit `DELETE /entries/{id}/purge`, or the daily
  trash sweep past `TRASH_RETENTION_DAYS`). Any new delete path must unlink
  files only AFTER the DB commit succeeds.
- Body size limit: `max_length=1_000_000` on `EntryCreate.body`.
- **AI tools are registry-driven:** the web editor's AI tools are defined once in `web/src/composables/aiToolRegistry.ts` (id/label/icon/endpoint/resultField/param). The AI drawer, right-click context menu, and `useAiTools` composable all iterate it — no per-tool boilerplate. Tools backed by the generic `POST /api/v1/ai/tool/{tool_id}` endpoint also need a prompt builder added to `backend/app/services/ai_tool_registry.py`.
