# LifeLogr — Developer Handbook

> The comprehensive guide to working *in* the LifeLogr codebase. It covers
> environment setup, the repository and module layout, the request/data flows you
> will touch most, conventions, testing, build/release, and step-by-step recipes
> for extending the app.
>
> Companions: [ARCHITECTURE.md](ARCHITECTURE.md) (deep design + gotchas),
> [CONTRIBUTING.md](../CONTRIBUTING.md) (short contribution rules),
> [User Manual](manual/USER_MANUAL.md), [API Reference](manual/API_REFERENCE.md),
> [Deployment](manual/DEPLOYMENT.md), and [Release Process](RELEASE_PROCESS.md).

---

## Table of Contents

1. [What you are working on](#1-what-you-are-working-on)
2. [Getting started](#2-getting-started)
3. [Repository map](#3-repository-map)
4. [Backend tour](#4-backend-tour)
5. [Data model & migrations](#5-data-model--migrations)
6. [Frontend tour](#6-frontend-tour)
7. [Desktop (Tauri) tour](#7-desktop-tauri-tour)
8. [Coding conventions](#8-coding-conventions)
9. [Testing](#9-testing)
10. [Recipes: extending the app](#10-recipes-extending-the-app)
11. [Debugging & troubleshooting](#11-debugging--troubleshooting)
12. [Build, packaging & release](#12-build-packaging--release)
13. [Security model for contributors](#13-security-model-for-contributors)
14. [Documentation map](#14-documentation-map)
15. [Glossary](#15-glossary)

---

## 1. What you are working on

LifeLogr is a **single-user, local-first journaling and notes app for Linux**. The
backend is a FastAPI service bound to **loopback only**; all durable state lives in
one data directory on disk. There are two shipping builds (Tauri desktop and a
browser-served web app) that share the same backend and SPA, plus in-progress
mobile-client scaffolding (`docs/plans/PRD-mobile.md`).

### Invariants to preserve

Treat these as review-blocking unless the change explicitly argues otherwise:

- **Local-first / privacy by default.** Nothing leaves the machine unless the user
  opts in (cloud AI, cloud backup, weather, online map tiles). Any new network
  surface needs an entry in the egress report (Settings → Privacy).
- **Loopback only.** The API is unauthenticated and single-user. Production binds
  must stay on `127.0.0.1`; `API_TOKEN` is the escape hatch for non-loopback
  deployments. The Docker image binds `0.0.0.0` *inside* the container only.
- **Soft delete is lossless.** Entry/note/task/event delete is reversible; media
  files are unlinked only during permanent purge and only **after** the DB commit.
- **Inline migrations, no Alembic.** Schema evolution lives in
  `backend/app/core/database.py` and must be idempotent on every boot.
- **Version parity.** Seven version sources move together via `make bump`; docs
  version strings must match `frontend/package.json` (`make check-version`,
  `make docs-check`).
- **No silent failures.** Never write `except: pass`; log with context.

---

## 2. Getting started

### Prerequisites

| Tool | Version / notes |
|---|---|
| Python | 3.11+ (backend). Managed **only** with `uv` — never `pip`. |
| Node.js | 20+ (frontend). |
| Rust | stable toolchain + Tauri v2 CLI (desktop builds only). |
| System libs | `tesseract-ocr` for OCR; GStreamer/`libportaudio2` for media/audio; `libpipewire-0.3-dev` to compile the screen-snip feature. |

`desktop/scripts/setup-linux.sh` (also shipped as a desktop resource) installs the
Linux runtime dependencies.

### Install and run

```bash
make setup        # backend: uv sync --frozen · frontend: npm ci
make run          # backend on http://127.0.0.1:8000 (uvicorn --reload)
cd frontend && npm run dev   # Vite on http://localhost:5173, proxies /api

./dev.sh          # optional: both servers on auto-picked free ports
```

`dev.sh` finds free ports, exports `VITE_BACKEND_PORT`, starts uvicorn and Vite, and
stops both on Ctrl+C.

### Where your data lives (development)

| Item | Default location |
|---|---|
| Data directory | platform default `~/.local/share/lifelogr` (Linux) |
| Database | `{DATA_DIR}/lifelogr.db` (+ `-wal`, `-shm`) |
| Media | `{DATA_DIR}/media` |
| TTS cache | `{DATA_DIR}/tts` |
| Weather cache | `{DATA_DIR}/weather` |
| Secret key (managed runs) | `{DATA_DIR}/.secret_key` |
| **Desktop** data directory | `~/.local/share/com.lifelogr.desktop/` |
| **Web-deb** data directory | `~/.local/share/lifelogr/` |
| Storage override | `~/.config/lifelogr/data-location.json` |
| Desktop shell log | `{desktop data dir}/lifelogr-desktop.log` (rotates to `.log.1`) |

The desktop and web builds use **separate databases** by default. To point a dev
backend elsewhere, set `LIFELOGR_DATA_DIR` (highest precedence) or `DATA_DIR`.

Reset dev state by stopping the server and removing the data directory (or the
`lifelogr.db*` files). Never delete a data directory that holds a real journal.

### Configuration

Settings are `pydantic-settings` in `backend/app/core/config.py`, loaded from
`backend/.env` (dev) and `{DATA_DIR}/.env` (packaged runs). A real environment
variable beats every file. Start from `backend/.env.example`.

`DATA_DIR` resolution order:

1. `LIFELOGR_DATA_DIR` environment variable
2. persisted storage override (`~/.config/lifelogr/data-location.json`)
3. `DATA_DIR` environment variable
4. platform default

Frequently used variables:

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | `production` enables boot validation and rate limiting. |
| `SECRET_KEY` | insecure placeholder | AES root key for encrypted credentials/media. Required for non-launcher runs. |
| `API_TOKEN` | empty | Optional bearer token for every `/api/*` call. |
| `BIND_HOST` / `BIND_PORT` | `127.0.0.1` / `18765` | Bind address for direct runs. |
| `ALLOW_DEVICE_SYNC` | `false` | Enables the LAN sync listener (`:18766`, `/sync/*` only). |
| `DATABASE_URL` | derived | Override the SQLite URL (tests use this). |
| `TRASH_RETENTION_DAYS` | `30` | Days before the sweep permanently purges soft-deleted items. |
| `MAX_MEDIA_SIZE_BYTES` | 25 MiB | Upload cap per media file. |
| `MAX_IMPORT_SIZE_BYTES` | 2 GiB | Cap for streamed archive/import uploads. |
| `OLLAMA_*` | localhost defaults | Local AI endpoint/model names. |
| `AI_ENABLE_*` | `true` | Per-feature enrichment toggles. |
| `ENCRYPT_MEDIA` | `false` | Encrypt attachment files for encrypted items. |
| `WEATHER_ENABLED`, `MAP_ONLINE_TILES` | `false` | Opt-in egress features. |

### Command reference

| Command | What it does |
|---|---|
| `make setup` | `uv sync --frozen` + `npm ci` |
| `make run` | Backend dev server (`:8000`) |
| `make test` | Backend pytest (stubs `frontend/dist` if missing) |
| `make lint` | `ruff check` + `mypy app/` (strict) |
| `make fe-test` | Vitest |
| `make fe-typecheck` | `vue-tsc -b` |
| `make fe-lint` | ESLint over `src` and `tests` |
| `make fe-build` | Production SPA build |
| `make check` | Everything CI runs: backend lint+tests, frontend typecheck+tests+lint |
| `make check-version` | The seven version sources agree |
| `make docs-check` | Docs version strings match `frontend/package.json` |
| `make bump V=x.y.z` | Bump all seven version sources |
| `make clean` | Remove Python caches |

---

## 3. Repository map

```
LifeLogr/
├── backend/                    # FastAPI service (Python 3.11+)
│   ├── app/
│   │   ├── main.py             # app factory, lifespan, middleware, router wiring
│   │   ├── core/               # config, database, security, fts, jobs, paths, …
│   │   ├── models/             # SQLAlchemy ORM models (registry in __init__.py)
│   │   ├── routers/            # HTTP endpoints (one module per resource)
│   │   ├── schemas/            # Pydantic v2 request/response models
│   │   └── services/           # business logic (no HTTP concerns)
│   └── tests/                  # unit/, integration/, golden/, helpers/, conftest.py
├── frontend/                   # Vue 3 + Vite + TypeScript SPA
│   └── src/
│       ├── api/                # typed backend clients (one module per domain)
│       ├── components/<area>/  # UI, grouped by feature
│       ├── composables/        # reusable stateful logic
│       ├── stores/             # Pinia stores
│       ├── utils/              # pure helpers
│       ├── router.ts, main.ts, App.vue
│       └── test/               # vitest setup/shim
│   └── tests/                  # Playwright e2e specs
├── desktop/                    # Tauri v2 shell (Rust) + sidecar packaging
│   ├── src-tauri/src/main.rs   # process lifecycle, commands, capture
│   ├── scripts/                # build-frontend.sh, pyinstaller.spec, setup-linux.sh
│   └── Makefile                # frontend → sidecar → bundle
├── scripts/                    # check_version.py, build-web-deb.sh, sidecar smoke
├── docs/                       # architecture, manuals, plans, design, schema
├── media/screenshots/          # README imagery
├── assets/                     # app logo / shipped static assets
├── Makefile                    # dev + check + version gates
└── Dockerfile, docker-compose.yml
```

---

## 4. Backend tour

### Request lifecycle (`app/main.py`)

Startup/shutdown runs in the FastAPI **lifespan**. Boot steps are warn-only — a
failure in one (settings load, sync listener, deprecated-model fixups, integrity
checks, scheduler) never blocks readiness. Shutdown gives the whole teardown a
shared ~2 s deadline so a hung step can't make window close feel stuck.

The HTTP middleware stack adds defence in depth:

- **CORS** for the Vite dev origin, Tauri origins and the loopback SPA port.
- **Request logging** with a short correlation id; 5xx logs at warning level.
- **Rate limiting** (`RATE_LIMIT`, default 60/min) — skipped for managed local
  runs, static/health/media streaming and job polling.
- **CSRF origin guard** — rejects mutating requests from untrusted origins.
- **Destructive-endpoint guard** — stricter origin allowlist plus a 5/60 s
  throttle for wholesale wipes (reset, backup import/restore, bulk import, empty
  trash, per-entry purge) and irreversible single-resource deletes.
- **Host + optional token guard** — rejects DNS-rebinding `Host` headers; when
  `API_TOKEN` is set, every `/api/*` call must carry it.

Domain exceptions map to HTTP centrally: `NotFoundError` → 404,
`ConflictError` → 409, `MediaSizeError`/`ValidationError` → 400,
`OllamaServiceError` → 504, `DefaultSecretKeyError` → 400; escaped `httpx` errors
→ 502; anything else → 500. Unknown `/api/*` paths return a real 404 (never the
SPA fallback).

### Routers

Routers live in `backend/app/routers/` and are mounted under `/api/v1`. One
module per resource: `entries`, `notes`, `events`, `tasks`, `tags`, `templates`,
`media`, `recordings`, `video_notes`, `search`, `tts`, `prompts`, `ai`, `export`,
`backup`, the four OAuth providers (`google_drive`, `onedrive`, `dropbox`, `box`),
`encryption`, `settings`, `system`, `jobs`, `context`, `sync`. Keep routers thin:
parse/validate, call a service, map errors.

### Services

Business logic lives in `backend/app/services/` and is HTTP-agnostic. Key services:

| Area | Services |
|---|---|
| Journals & notes | `entry_service`, `note_service`, `note_media_service`, `tag_service`, `hashtag`, `title_service` |
| Calendar & tasks | `event_service`, `ics_service`, `task_service` |
| Media & recordings | `media_service`, `media_crypto`, `media_migration`, `recording_service`, `video_service`, `ocr_service` |
| Search & AI | `search_service`, `semantic_cache`, `ollama_service`, `ai_provider_service`, `ai_tool_registry`, `enrichment_service` |
| Data movement | `export_service`, `notes_export_service`, `importers/`, `backup_service`, `cloud_sync_service`, `recovery_kit` |
| Platform | `scheduler_service`, `desktop_notify`, `sync_service`, `sync_listener`, `settings_service`, `storage_service`, `weather_service`, `web_clip_service` |

Service conventions worth knowing:

- **Async everywhere.** DB access is async SQLAlchemy; `refresh()` does not reload
  `selectin` relationships, and M2M assignment raises `MissingGreenlet` — reload,
  then write join rows explicitly.
- **Body/upload limits** are enforced at the boundary (`EntryCreate.body` ≤
  1,000,000 chars; media ≤ 25 MiB; imports spool to disk and cap at
  `MAX_IMPORT_SIZE_BYTES`).
- **Privacy re-checks** happen immediately before background AI writes, so a job
  queued against a plaintext entry can't write after it was encrypted/deleted.
- **SSRF:** outbound fetches must reuse `web_clip_service` guards (internal-IP
  block, DNS-rebinding check, per-redirect-hop validation).

### Database layer (`app/core/database.py`)

- `create_async_engine` with `aiosqlite`; a connect listener sets WAL,
  `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=10000`,
  `auto_vacuum=INCREMENTAL`.
- `init_db()` runs the boot preflight (quick/full integrity check), rotating
  snapshots (`lifelogr.db.boot-bak-*`), `create_all`, and the idempotent schema
  migrations / FTS setup.
- **All models must be imported in `models/__init__.py`** so they register on
  `Base.metadata`; lazy-only imports would be skipped by `create_all`.
- Full-text search uses FTS5 virtual tables (`entries_fts`, `notes_fts`) kept in
  sync by triggers; ciphertext is never indexed.
- Background work uses the job registry (`core/jobs.py`) with progress reporting,
  plus APScheduler for backups, maintenance, event notifications and integrity
  checks.

### AI

`ai_provider_service` resolves the active provider: **Ollama locally by default**,
optionally any OpenAI-compatible cloud provider. Ollama is the automatic fallback.
API keys are AES-GCM encrypted at rest and never returned by the API. Editor AI
tools are registry-driven — see [§10](#10-recipes-extending-the-app).

---

## 5. Data model & migrations

### Model groups

| Group | Models (`app/models/`) |
|---|---|
| Journals | `Entry`, `EntryEvent`, `EntryEmbedding`, `EntrySentiment`, `EntryPrompt` |
| Notes | `Note`, `NoteFolder`, `NotePage`, `NoteTag`, `NoteEmbedding`, `NoteMedia` |
| Tags | `Tag`, `EntryTag` |
| Calendar & tasks | `Event`, `Task` |
| Media | `Media`, `VoiceRecording`, `VideoNote` |
| Content | `Template`, `DailyPrompt` |
| Sync | `SyncDevice`, `SyncTombstone` |
| Backup & AI config | `BackupConfig`, `BackupSchedule`, `BackupSnapshot`, `AIProvider` |

Important relationships and behaviour:

- **Notes are hierarchical:** nested folders; pages are tabbed sections; tags are
  the `#hashtags` in the note body, resolved on save.
- **Journal entries carry explicit tags** (the chip row); `#tokens` in an entry
  body are plain text and never create tags.
- **Tasks are a tree** via a self-FK `parent_id` with an acyclic guard and
  fractional sibling `position`; delete/restore operate on the whole subtree.
  `tasks.linked_entity_type/id` are polymorphic links with **no DB FK** — entry
  purge paths must clear them.
- **Events absorbed reminders.** Recurring events are expanded per query window;
  desktop notifications are APScheduler `DateTrigger` jobs reconciled by
  `SchedulerService.sync_event_jobs()` after every write and caught up at boot.
- **`entries.word_count`** is maintained so stats don't load every body.

### Adding a column or index

Append a tuple to `_COLUMN_MIGRATIONS` or `_INDEX_MIGRATIONS` in
`backend/app/core/database.py`; each is applied conditionally (`PRAGMA
table_info` / `CREATE INDEX IF NOT EXISTS`). Add a one-time backfill hook if the
new column needs data. Do not introduce Alembic.

### Trash and retention

Soft-deleted entries, notes, tasks and events are restorable. The daily sweep
purges anything past `TRASH_RETENTION_DAYS`; permanent purge unlinks media only
after the DB commit. Any new delete path must follow the same order.

### Device sync

`app/services/sync_service.py` implements the desktop side of the mobile protocol
(design: `docs/plans/sync-protocol.md`). Pulls are keyset-paginated with the
cursor `"<updated_at>|<key[,key…]>"`; deletes travel as tombstones. Schema v7 added
the `updated_at` columns and keyset indexes required by the cursor. The LAN
listener is off unless `ALLOW_DEVICE_SYNC=true`.

---

## 6. Frontend tour

### Bootstrap

`src/main.ts` creates the app, installs Pinia and the router, migrates legacy
localStorage keys, keeps `ui.activeView` in sync with the route, installs global
error reporting (Vue handler + `error`/`unhandledrejection`), and — in Tauri —
asks the shell for the real backend port before mounting. `App.vue` renders either
`AppShell` (desktop/web) or `MobileShell`, plus the toaster, confirm host,
shutdown overlay and health banner.

### Routing

`src/router.ts` maps views to lazy-loaded components:

| Path | Component |
|---|---|
| `/` | redirects to `/calendar` (mobile → `/timeline`) |
| `/calendar` | `components/calendar/CalendarGrid.vue` |
| `/timeline` | `components/timeline/TimelineView.vue` |
| `/notes` | `components/notes/NotesView.vue` |
| `/tasks` | `components/tasks/TasksView.vue` |
| `/media` | `components/media/MediaTimelineView.vue` |
| `/stats` | `components/stats/StatsView.vue` |
| `/trash` | `components/trash/TrashView.vue` |
| `/settings` | `components/settings/SettingsView.vue` |
| `/reminders` | redirects to `/tasks` |

A global `beforeEach` guard prompts before leaving a dirty editor.

### API layer

`src/api/client.ts` is the single `request()` wrapper (fetch, JSON/FormData,
errors, backend-origin discovery, readiness polling). Add domain methods to the
matching module (`entries.ts`, `notes.ts`, `events.ts`, `tasks.ts`, `ai.ts`,
`search.ts`, `settings.ts`, `media.ts`, `tts.ts`, `data.ts`, …). In dev, Vite
proxies `/api` and `/health` to `VITE_BACKEND_PORT` (default `8000`).

### Stores & composables

- Pinia stores: `entries`, `notes`, `ui`, `tts`, `search`, `tags`, `backup`,
  `systemHealth`, `events`, `tasks`, `templates`, `toast`.
- Composables: editor (`useRichTextEditor`, `useEditorHistory`, `useAutoSave`,
  `useFindReplace`, `useDraftRecovery`), attachments/recordings, calendar/tasks,
  markdown preview, plus `useConfirm` (modal confirmation — never
  `window.confirm`), `useModalFocus` (focus trap), `useHotkey`,
  `useJobProgress`, `useUpdateChecker`.
- `aiToolRegistry.ts` and `shortcutRegistry.ts` are single sources of truth; when
  adding a tool/shortcut, edit the registry, not each consumer.

### Components

Grouped by feature under `src/components/`: `calendar/`, `common/`, `editor/`,
`entry/`, `layout/`, `media/`, `notes/`, `recordings/`, `scribble/`, `search/`,
`settings/`, `stats/`, `tasks/`, `templates/`, `timeline/`, `trash/`. There is no
`views/` directory — routed components live in their feature folder.

Rendering markdown/HTML goes through the shared sanitizing path (DOMPurify);
`v-html` without sanitization is a review blocker. Styling is Tailwind CSS v4.

---

## 7. Desktop (Tauri) tour

The desktop app is a Rust **shell** (`desktop/src-tauri/src/main.rs`) plus a
PyInstaller-built **backend sidecar** (`lifelogr-backend`).

### Process lifecycle

1. Resolve the app data dir and initialise file logging.
2. Pick the backend port (prefers 18765); reclaim it from a stale LifeLogr sidecar
   if needed. A *foreign* listener is never killed — the app moves to a free port
   instead and the webview asks `get_backend_port` before its first request.
3. Spawn the sidecar with `--host 127.0.0.1 --port <port>`, wait for `/health`.
4. Register the global screen-snip hotkey (`Ctrl+Shift+S`); failure is non-fatal.
5. On close, poll shutdown state, signal the sidecar (SIGTERM, then SIGKILL),
   verify no orphaned process/listener remains, and exit.

`/health` is the shared contract: a compact or spaced JSON body whose `status` is
`"ok"`. The shell only trusts a listener that identifies as LifeLogr.

### Commands exposed to the webview

| Command | Purpose |
|---|---|
| `get_backend_port` | Real backend port (may differ from the default). |
| `check_deps` | Report missing system dependencies. |
| `run_setup` | Run the bundled Linux setup script. |
| `capture_screen` | Screen-region capture → image bytes (snip). |
| `save_url_as` / `upload_file_as` | Streamed file transfers from/to the user's chosen path. |
| `exit_now` | Force-exit path used by shutdown. |

### Build features

Cargo features (default `["snip", "snip-wayland"]`):

- `snip` → xcap capture (needs `libpipewire-0.3-dev`).
- `snip-wayland` → XDG desktop portal capture (GNOME's only route).
- `devtools` → webview inspector; **excluded from default** so it never ships.
  Build without capture support with
  `cargo tauri build --no-default-features`.

### Capabilities

`capabilities/default.json` grants the minimum: open `http(s)`/`mailto`/`tel` in the
system handler, dialog-picked read/write (runtime-scoped — no static paths),
clipboard reads. Anything broader needs a security justification.

---

## 8. Coding conventions

### Python

- `ruff` (line length **100**, target `py311`) and **`mypy` strict** must pass.
- Async I/O throughout; never block the event loop with sync file/DB work on a
  request path.
- Use the domain exceptions in `core/exceptions.py`; let the central handlers map
  them to HTTP.
- Log with context: `logger.warning("...", exc_info=True)`. No silent `except`.
- Keep routers thin; put logic in services. Add a Pydantic schema for every
  request/response shape.
- Prefer explicit, typed code; model registrations belong in `models/__init__.py`.

### TypeScript / Vue

- `vue-tsc -b` must pass. Use `<script setup lang="ts">` and the Composition API.
- State belongs in Pinia stores; reusable stateful logic in composables.
- Use `useConfirm` for confirmations and `useModalFocus` for dialogs (accessible
  focus trap, Esc, focus restore).
- Sanitize any rendered HTML (`renderMarkdown` / DOMPurify).
- ESLint is pragmatic: unused vars are errors (`_`-prefixed ignored), `v-html`
  warns. Don't reformat unrelated code.

### Files and names

- Backend: `snake_case.py`; one router/service/schema per resource.
- Frontend: `PascalCase.vue` for components, `useX.ts` for composables,
  `x.ts` for stores/api modules.
- Tests sit next to the code (`*.test.ts`) or under `tests/` (Playwright,
  integration/golden fixtures).

### Comments

Explain **why**, not what. The codebase uses comments to record non-obvious
constraints (data-loss guards, ordering, platform quirks); match that discipline
rather than adding narration.

### Git

- Branch `feature/<topic>` or `fix/<topic>`; `main` is protected.
- Conventional-commit prefixes (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
- **No AI co-author trailers.**
- Every behavioural PR includes tests and keeps the CHANGELOG/manuals in step.

---

## 9. Testing

### Backend (pytest)

Configuration lives in `backend/pyproject.toml` (`asyncio_mode = "auto"`). Fixtures
in `backend/tests/conftest.py` give you:

- `db_engine` — throwaway SQLite engine with the full schema, production pragmas
  and real FTS triggers.
- `db_session` — a session on that engine; also repoints the app's background
  `async_session` factory so scheduler/background writes hit the test DB.
- `client` — `httpx.AsyncClient` over ASGI, sharing the same session.
- autouse isolation for the process-wide semantic cache.

Layout:

```
backend/tests/
├── conftest.py
├── helpers/        # Diarium/Day One/Daylio fixture builders
├── golden/         # real export fixtures (.zip, .csv)
├── unit/           # pure services, config, parsers, security
├── integration/    # HTTP flows, imports/exports, backup, sync, encryption
└── test_*.py       # focused regression tests (pagination, patch semantics, …)
```

Run a subset:

```bash
cd backend && uv run pytest tests/unit/test_cron.py -q
cd backend && uv run pytest tests/integration/test_events_api.py -q
```

The suite enforces `fail_under = 78` coverage. Tests must exercise the real path
(FTS triggers, FK cascade, production pragmas) — not a simplified stand-in.

### Frontend (Vitest)

`frontend/vitest.config.ts` runs `src/**/*.test.ts` under `happy-dom`, with a
storage shim and the Vue plugin. Tests cover pure helpers and setup-order
regressions (store races, autosave/close ordering, date masking, AI guards).

```bash
cd frontend && npm test                 # or make fe-test
cd frontend && npx vitest run src/stores/entries.store.test.ts
```

### End-to-end (Playwright)

`frontend/tests/*.spec.ts` covers critical flows (entries, settings, media,
recordings, trash/shell, blank-screen boot). Config starts the Vite dev server on
`:5173`; retries and traces are enabled.

```bash
cd frontend && npm run test:e2e
```

### The pre-push gate

```bash
make check          # ruff + mypy + pytest + vue-tsc + vitest + eslint
make check-version  # version sources agree
make docs-check     # docs version strings match
```

`make check` mirrors CI's backend/frontend jobs. CI additionally runs Playwright,
shellcheck/web-deb packaging, `docker build`, and the Rust `cargo check`.

---

## 10. Recipes: extending the app

### Add a database column or index

1. Add/modify the ORM column in `app/models/<model>.py`.
2. Append the migration tuple in `app/core/database.py`.
3. Add a backfill hook if existing rows need values.
4. Update the Pydantic schema and the service.
5. Add a test that boots the schema and asserts the column/behaviour.

### Add a REST resource

1. Create `app/models/<thing>.py`; export it in `models/__init__.py`.
2. Add `app/schemas/<thing>.py`.
3. Add `app/services/<thing>_service.py` (validation, transactions, side effects).
4. Add `app/routers/<thing>.py` and `app.include_router(...)` in `main.py`.
5. Document it in `docs/manual/API_REFERENCE.md`.
6. Test at the service and HTTP layers.

### Add an AI tool

1. Add the tool id/label/icon/endpoint/result field to
   `frontend/src/composables/aiToolRegistry.ts`.
2. If it uses the generic `POST /api/v1/ai/tool/{tool_id}` endpoint, add a prompt
   builder to `backend/app/services/ai_tool_registry.py`.
3. The AI drawer, context menu and `useAiTools` pick it up from the registry.

### Add a scheduled job or event notification

- Route all event writes through `EventService`, which re-arms jobs via
  `SchedulerService.sync_event_jobs()`. Never schedule an `event_notify_*` job by
  hand.
- New recurring maintenance jobs are registered in `SchedulerService`.
- Give catch-up semantics where relevant (see `core/cron.py` for backup math).

### Add a cloud backup provider

1. Add a router modelled on an existing OAuth provider (or the WebDAV path for
   manual credentials).
2. Add `*_CLIENT_ID`/`*_CLIENT_SECRET` to `Settings` and `.env.example`.
3. Store tokens through `security.encrypt()` in `backup_config`.
4. Add the provider to the backup service and the egress report.

### Add a frontend view

1. Create `src/components/<area>/<View>.vue`.
2. Add the route in `src/router.ts` (lazy import).
3. Add `ViewType`, the sidebar entry and the `VIEW_NAMES` list in `main.ts`
   together — they must stay in lockstep.
4. Add the API module/store if needed.
5. Add a Vitest or Playwright test.

### Add a Tauri command

1. Implement `#[tauri::command]` in `desktop/src-tauri/src/main.rs`.
2. Register it in `tauri::generate_handler![...]`.
3. Call it with `invoke` from the webview behind an `isTauri` check.
4. Grant only the capabilities it needs.

### Change the version / cut a release

Use `make bump V=x.y.z` (never hand-edit one source), update `CHANGELOG.md`, then
follow [RELEASE_PROCESS.md](RELEASE_PROCESS.md).

---

## 11. Debugging & troubleshooting

| Symptom | Where to look |
|---|---|
| Backend errors / request tracing | uvicorn stderr (dev), correlation id in each access line |
| Desktop lifecycle / sidecar problems | `{desktop data dir}/lifelogr-desktop.log` and `.log.1` |
| Subsystem status | `GET /health` — DB, FTS, scheduler, Ollama, integrity, backup, disk |
| Slow or stuck UI actions | Job progress (`GET /api/v1/jobs/{id}`), network panel |
| Renderer crash / blank panel | Console; client errors are POSTed to `/api/v1/system/client-errors` |
| DB inspection | `sqlite3 {DATA_DIR}/lifelogr.db` (read-only while the app runs) |
| Sync issues | `ALLOW_DEVICE_SYNC`, `/sync/*` envelope errors, `docs/plans/sync-protocol.md` |
| Version/doc gate failures | `make check-version`, `make docs-check` |

Practical notes:

- The backend binds loopback; from another machine use SSH port-forwarding, and
  set `API_TOKEN` if you deliberately bind beyond loopback.
- WAL mode means `lifelogr.db-wal` may hold recent writes; copy the trio together
  if you snapshot the file manually.
- In production mode the OpenAPI docs (`/docs`) are disabled.
- If the desktop app seems to ignore an upgrade, the old process is likely still
  running (`lifelogr --stop` for the web app, or quit from the app menu).

---

## 12. Build, packaging & release

### Local build

```bash
# Desktop .deb + AppImage (needs libpipewire-0.3-dev for snip)
cd desktop && make build

# Web .deb (backend serves the SPA)
bash scripts/build-web-deb.sh

# Plain production SPA
cd frontend && npm run build
```

`desktop/Makefile` sequences: frontend build → PyInstaller sidecar at
`src-tauri/lifelogr-backend-x86_64-unknown-linux-gnu` → `cargo tauri build`.
The sidecar must be at that exact path or a stale binary gets bundled.

### Docker

```bash
docker build -t lifelogr .
docker compose up -d --build
```

The image is a `node:22-slim` frontend stage plus a **Debian `python:3.11-slim`**
runtime (not Alpine: the wheels are manylinux-only). Keep the compose port bound
to `127.0.0.1`; the container binds `0.0.0.0` internally only.

### CI

- `ci.yml` — merge gate: backend (ruff, mypy, pytest + coverage), frontend
  (lint, typecheck, vitest, build), Playwright e2e, version parity + docs-check,
  Rust `cargo check`, web-deb script checks/build, `docker build`.
- `build.yml` — release: reuses `ci.yml`, builds Linux packages, writes
  `checksums.txt` (detached GPG signature when configured), then install-smoke
  tests the packaged sidecar via `scripts/sidecar-health-smoke.sh`.

### Release checklist (summary)

1. `make bump V=x.y.z`.
2. Update `CHANGELOG.md` (date the Unreleased section) and any docs version
   strings.
3. `make check && make check-version && make docs-check`.
4. Commit, tag `vX.Y.Z`, push. CI builds and publishes.

Full checklist: [RELEASE_PROCESS.md](RELEASE_PROCESS.md).

### The seven version sources

`frontend/package.json` (source of truth for gates), `backend/pyproject.toml`,
`backend/app/core/config.py` (`APP_VERSION`), `desktop/src-tauri/Cargo.toml`,
`desktop/src-tauri/tauri.conf.json`, `mobile/src-tauri/Cargo.toml`, and
`mobile/src-tauri/tauri.conf.json` (the Android APK's `versionName`/`versionCode`).

---

## 13. Security model for contributors

The app assumes a **single trusted local user** and defends the HTTP surface
against other local pages/processes, not against the OS user themselves.

- **Secrets:** `SECRET_KEY` is the root AES key for encrypted credentials and
  (optionally) attachments. Packaged launchers generate and persist it; bare
  server runs must set it in production (`validate_production` refuses the
  default). A lost key means unrecoverable encrypted data — hence the recovery
  kit.
- **Encryption:** per-item AES-256-GCM with scrypt-derived keys and per-item
  salt; encrypted bodies are never mirrored to draft storage or indexed in FTS.
- **No ambient auth:** the loopback API is unauthenticated by default. Guards:
  Host check (DNS rebinding), CSRF origin check, strict origin + throttle on
  destructive endpoints, optional `API_TOKEN`.
- **SSRF:** any outbound URL fetch reuses `web_clip_service` guards.
- **Path safety:** user-supplied backup/media paths are confined to allowlisted
  roots (`core/paths.py`, `BACKUP_ALLOWED_ROOTS`, `MEDIA_IMPORT_ALLOWED_ROOTS`).
- **Upload safety:** size caps at every ingest point, including decompression-bomb
  protection for zip archives.
- **Egress:** cloud AI, cloud backup, weather and online map tiles are opt-in and
  reported in Settings → Privacy.

Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

---

## 14. Documentation map

| Document | Audience | Update when |
|---|---|---|
| `README.md` | Everyone | User-facing features, install, screenshots |
| `docs/manual/USER_MANUAL.md` | End users | Any user-visible behaviour/UI/settings change |
| `docs/manual/API_REFERENCE.md` | API consumers | Endpoints, schemas, limits, cursor formats |
| `docs/manual/DEPLOYMENT.md` | Operators | Docker, systemd, CI/CD, environment |
| `docs/ARCHITECTURE.md` | Developers | Module design, data flows, conventions |
| `docs/DEVELOPER_HANDBOOK.md` | Developers | Setup, recipes, workflows (this file) |
| `docs/RELEASE_PROCESS.md` | Maintainers | Release checklist |
| `docs/SECURITY.md` | Everyone | Security policy/contact |
| `docs/design/` | Developers | Design notes for cross-cutting features |
| `docs/plans/` | Maintainers | Roadmaps, PRDs, protocol specs |
| `CHANGELOG.md` | Everyone (ships in app) | Every user-visible change |

Documentation gates: `make docs-check` (version strings) and `make check-version`.
When behaviour changes, update the user manual + API reference + CHANGELOG in the
same PR.

---

## 15. Glossary

| Term | Meaning |
|---|---|
| **Entry** | A date-bound journal entry (mood, tags, media, optional encryption). |
| **Note** | A rich document inside a folder tree, with tabbed pages and `#tags` in text. |
| **Event** | A calendar item (optionally recurring) with an optional notification time. |
| **Task** | A tree node with a Kanban stage (`todo`/`in_progress`/`done`). |
| **Soft delete / trash** | Reversible delete; purged after the retention window. |
| **Purge** | Permanent deletion (explicit or by the retention sweep). |
| **Enrichment** | Background AI analysis after save (summary, sentiment, prompts, tags). |
| **Egress** | Data leaving the device; surfaced in the Privacy report. |
| **Sidecar** | The PyInstaller backend binary launched by the Tauri shell. |
| **Managed run** | Packaged desktop/web launch that owns its data dir and secret key. |
| **Keyset cursor** | `"<updated_at>|<key>"` sync paging token. |
| **Tombstone** | A sync record telling a device an item was deleted. |
