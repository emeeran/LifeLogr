# LifeLogr — Architecture & Developer Guide

> A living, code-level companion to the [User Manual](manual/USER_MANUAL.md) and
> [API Reference](manual/API_REFERENCE.md). This document explains **how LifeLogr is
> built and how to work in it**, not how to use it. For setup, step-by-step recipes,
> and debugging workflows, see the [Developer Handbook](DEVELOPER_HANDBOOK.md).
>
> *Version 0.22.1 · last updated 2026-12-06*

---

## Table of Contents

1. [Design Principles](#1-design-principles)
2. [System Architecture](#2-system-architecture)
3. [Repository Layout](#3-repository-layout)
4. [Backend Deep-Dive](#4-backend-deep-dive)
5. [Frontend Deep-Dive](#5-frontend-deep-dive)
6. [Desktop (Tauri) Deep-Dive](#6-desktop-tauri-deep-dive)
7. [Data-Flow Walkthroughs](#7-data-flow-walkthroughs)
8. [Configuration, Secrets & Data Locations](#8-configuration-secrets--data-locations)
9. [Build, Release & CI Pipeline](#9-build-release--ci-pipeline)
10. [Testing Strategy](#10-testing-strategy)
11. [Extending LifeLogr (How-To)](#11-extending-lifelogr-how-to)
12. [Conventions & Gotchas](#12-conventions--gotchas)
13. [Common Development Tasks](#13-common-development-tasks)

---

## 1. Design Principles

LifeLogr is a **single-user, local-first journaling app for Linux**. Every architectural
decision flows from a small set of principles:

| Principle | What it means in practice |
|---|---|
| **Local-first** | The database, media, and AI all live on-device. The app is fully functional offline. |
| **Single-user, loopback-only** | The backend binds to `127.0.0.1` only. There is **no auth** — the trust boundary is the loopback interface, not a login system. (See ADR-002.) |
| **Privacy by default, cloud opt-in** | Nothing leaves the device unless the user explicitly enables a cloud AI provider or cloud backup. A live egress report makes this auditable. |
| **Self-healing on boot** | The packaged app must repair itself (schema, FTS index, scheduler jobs, backup config) without external tooling — so schema migrations are **inline and idempotent**, not Alembic. |
| **Two ships from one codebase** | A native **Tauri desktop** build and a **browser-served web** build share one backend and one frontend. The only real divergence is the screen-snippet (desktop-only) and how the backend is launched. |

---

## 2. System Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                         LifeLogr (one user)                          │
│                                                                      │
│   ┌────────────────────┐        HTTP (127.0.0.1 only)               │
│   │  Frontend (Vue 3)  │ ───────────────────────────────┐            │
│   │  Vite · Pinia · TS │                                ▼            │
│   └─────────▲──────────┘                 ┌────────────────────────┐  │
│             │ webview / browser tab       │  Backend (FastAPI)     │  │
│   ┌─────────┴──────────┐                 │  async · SQLAlchemy 2  │  │
│   │  Tauri shell (Rust)│ sidecar spawn   │  SQLite WAL + FTS5     │  │
│   │  + screen snip     │ ──────────────▶ │  + embeddings          │  │
│   └────────────────────┘                 └───────────┬────────────┘  │
│                                                        │              │
│                          ┌────────────────────────────┼──────────┐   │
│                          ▼                            ▼          ▼   │
│                   <data-dir>/lifelogr.db        Ollama     Tesseract │
│                   <data-dir>/media/             (AI)       (OCR)     │
│                   <data-dir>/.secret_key        :11434     local     │
└──────────────────────────────────────────────────────────────────────┘
                                 │ (opt-in only)
              ┌──────────────────┼───────────────────────────┐
              ▼                               ▼               ▼
   Cloud AI (OpenAI-compat)        Cloud backup (OAuth)    Web-clip URL
   OpenAI / Groq / OpenRouter      Google Drive / OneDrive  (SSRF-hardened
   / Kimi / Gemini / Custom        / Dropbox / Box / WebDAV   fetch)
```

### Three runtimes, one codebase

| Runtime | Frontend served by | Backend launched by | Default data dir |
|---|---|---|---|
| **Desktop (Tauri)** | Tauri webview loads `frontend/dist` | Tauri spawns the PyInstaller sidecar `lifelogr-backend` (port **18765**) | `~/.local/share/com.lifelogr.desktop/` |
| **Web (`.deb`)** | Backend serves `frontend/dist` as static files | On-demand launcher picks a free port (prefers **18765** for OAuth), runs `uvicorn` as the desktop user | `~/.local/share/lifelogr/` |
| **Dev (from source)** | Vite dev server on `:5173` (proxies `/api` to backend) | `uv run uvicorn app.main:app --reload --port 8000` | `~/.local/share/lifelogr/` |

The frontend auto-detects which runtime it's in via `__TAURI_INTERNALS__`
(`frontend/src/api/client.ts`): in Tauri it talks to `http://127.0.0.1:18765`; in
dev/web it uses relative URLs (served/proxied by the same origin).

---

## 3. Repository Layout

```
lifelogr/                    # repo root (github.com/emeeran/LifeLogr)
├── backend/                 # FastAPI + SQLAlchemy + SQLite
│   ├── app/
│   │   ├── main.py          # App factory, lifespan, middleware, router mount
│   │   ├── core/            # config.py · database.py · security.py · cron.py (+ fts, jobs, …)
│   │   ├── routers/         # one file per REST resource (+ _oauth_helpers.py, _params.py)
│   │   ├── models/          # SQLAlchemy ORM models
│   │   ├── schemas/         # Pydantic v2 request/response schemas
│   │   └── services/        # business logic (+ importers/ subpackage)
│   ├── tests/{unit,integration}/
│   ├── .env.example         # documented env defaults
│   └── pyproject.toml       # deps, ruff, mypy(strict), pytest, coverage gate
├── frontend/                # Vue 3 SPA
│   ├── src/
│   │   ├── api/             # shared fetch client + one module per domain
│   │   ├── stores/          # Pinia stores
│   │   ├── composables/     # reusable logic (incl. aiToolRegistry)
│   │   ├── components/      # feature-grouped SFCs (no views/ dir)
│   │   ├── utils/           # externalLink.ts, settings.ts, …
│   │   ├── router.ts · main.ts · App.vue · version.ts
│   ├── tests/               # Playwright e2e (*.spec.ts)
│   └── vitest.config.ts · playwright.config.ts
├── desktop/                 # Tauri v2 shell
│   ├── src-tauri/           # Cargo.toml · tauri.conf.json · src/main.rs
│   ├── scripts/pyinstaller.spec   # bundles the Python backend → lifelogr-backend
│   └── Makefile             # build-frontend / build-backend / build-sidecar / build
├── scripts/                 # build-web-deb.sh · check_version.py · …
├── docs/                    # this file + design ADRs + manual/ + plans/
├── Makefile                 # top-level dev targets
├── Dockerfile · docker-compose.yml   # optional containerized deployment
└── .github/workflows/       # ci.yml (gate) · build.yml (release artifacts)
```

---

## 4. Backend Deep-Dive

### 4.1 Bootstrap, lifespan & middleware (`app/main.py`)

The app is built via a FastAPI factory with an `async` **lifespan** context manager. On
**startup** it runs, in order:

1. Load persisted runtime settings (model picks, feature toggles).
2. `init_db()` — open the engine, run inline migrations, build FTS5, rewrite
   AI-provider rows that name retired models (`apply_deprecated_model_fixups`).
3. Boot preflight: `PRAGMA quick_check` on the DB file (escalating to a full
   `integrity_check` only on failure), then rotating snapshot rotation — see §4.3.
4. Data-integrity checks (**warn-only** — never block boot). The broad battery
   (DB structure, FTS, encryption-key canary, pool, data dir) is **deferred to a
   ~60 s post-boot one-shot job**; it runs inline only as a fallback when the
   scheduler couldn't start. Findings surface via `GET /system/integrity` and
   **Settings → Data → Maintenance**.
5. Start the backup scheduler; schedule the **event-notification catch-up**
   sweep ~30 s after boot.
6. Verify backup-system health (self-heals a missing `auto_backup` job).

On **shutdown** it stops the scheduler, cancels pending enrichment and weather
tasks, disposes the DB engine, and closes the Ollama HTTP client — all under a
shared 2 s deadline so teardown can't hang.

**Middleware stack** (registered top-down):

| Middleware | Behaviour | Reference |
|---|---|---|
| **CORS** | Allows `settings.CORS_ORIGINS` (dev only). | `main.py` |
| **Request logging** | Tags each request with a UUID; logs elapsed time; skips noisy `/health` + static paths. | `main.py` |
| **Rate limiting** | In-memory token bucket, `60/min` default; **skipped unless `APP_ENV=production`** so the desktop app doesn't self-throttle its background enrichment. | `main.py` |
| **Origin/CSRF guard** | Rejects **mutating** requests whose `Origin` isn't loopback. | `main.py` |

**The `pysqlite3` swap** (top of `main.py`): in **frozen/PyInstaller** builds the stdlib
`sqlite3` is replaced by `pysqlite3` (a statically-linked modern SQLite). This fixes a
qualified-column bug in FTS5 (`entries.title`) that previously forced the packaged app
to **skip FTS entirely**. The swap only triggers when `sys.frozen` is set.

All routers mount under `/api/v1`; a catch-all serves the built SPA from
`frontend/dist/` when present (`index.html` no-cache, hashed assets immutable).

### 4.2 Configuration (`app/core/config.py`)

A Pydantic `BaseSettings` instance loaded from env / `.env`. Highlights:

| Setting | Default | Notes |
|---|---|---|
| `APP_VERSION` | `0.22.1` | Keep in sync via `make bump`. API source of truth. |
| `APP_ENV` | `development` | `production` enables rate limiting + disables `/docs`. |
| `SECRET_KEY` | `change-me-before-production` | AES key for encrypted credentials. **Must** be set for non-launcher runs. |
| `DATA_DIR` | platform default (`~/.local/share/lifelogr` on Linux) | Overridable — see §8. |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` / `OLLAMA_EMBED_MODEL` | `:11434` / `llama3.2:3b` / `nomic-embed-text` | Local AI defaults. |
| `RATE_LIMIT` | `60/minute` | Production only. |
| `MAX_MEDIA_SIZE_BYTES` | 25 MiB | Per-file upload cap. |
| `MAX_IMPORT_SIZE_BYTES` | 2 GiB | Backup-import cap. |

**`DATA_DIR` resolution** (highest → lowest priority):

1. `LIFELOGR_DATA_DIR` env var (then `DATA_DIR`).
2. The **storage-override file** `$XDG_CONFIG_HOME/lifelogr/data-location.json`
   (`{"data_dir": "/abs/path"}`) — written by **Settings → Data → Storage location**.
   It lives *outside* `DATA_DIR` on purpose, so it survives a relocation.
3. Platform default.

### 4.3 Database (`app/core/database.py`)

- **Engine/session:** `create_async_engine` (`aiosqlite`); `expire_on_commit=False`;
  `pool_size` defaults to 5 (`DB_POOL_SIZE`) with `max_overflow` 10.
- **Pragmas** (set via a `connect` event listener): `journal_mode=WAL`,
  `synchronous=NORMAL`, `foreign_keys=ON`, `busy_timeout=10000`,
  `auto_vacuum=INCREMENTAL`, 4 MiB cache, temp tables in memory.

#### Boot safety & integrity (proportionate checks)

- The boot preflight runs a **`PRAGMA quick_check`** on the DB file, escalating
  to a full `integrity_check` only if the quick check flags corruption
  (`_preflight_db_file_sync`). A full check is also run **weekly** by an
  APScheduler job (`full_integrity_check`, Sundays 04:00, registered via
  `SchedulerService.register_weekly_integrity_check`); either path recovers
  through `_recover_from_snapshot_sync` + `reinit_engine`.
- Before opening, a **rotating snapshot** `lifelogr.db.boot-bak-*` is taken:
  the 2 most recent snapshots are kept plus the newest per earlier ISO week
  (`-wal`/`-shm` sidecars excluded), and the copy is skipped entirely when the
  DB's size + page-count fingerprint is unchanged since the last snapshot
  (`_rotate_boot_snapshots` / `_db_fingerprint_sync`).
- If `PRAGMA integrity_check` fails at boot, the newest good snapshot is
  restored and the corrupt file is quarantined (`_CORRUPT_PREFIX`).

#### Inline migrations (no Alembic)

Schema evolution is **idempotent and inline** — `_migrate_schema()` runs on every boot:

- `_COLUMN_MIGRATIONS` — `(table, column, ALTER TABLE … ADD COLUMN …)` tuples; each is
  checked against `PRAGMA table_info` and skipped if present.
- `_INDEX_MIGRATIONS` — `(index_name, CREATE INDEX IF NOT EXISTS …)` tuples.
- Later boot hooks backfill data the new columns need: **schema v7** adds `updated_at`
  (plus `(updated_at, key)` keyset indexes) to every synced table for device sync, and
  `entries.word_count` is computed once for rows still `NULL` so stats no longer load
  every body.

> **To add a column or index:** append a tuple to the relevant list in
> `database.py`. Do **not** reintroduce Alembic — it was removed to stop drift between
> two competing systems, and the embedded/desktop mode needs self-healing without
> external tooling.

#### Full-text search (FTS5)

- Two virtual tables: `entries_fts` (non-encrypted, non-deleted entry titles +
  bodies) and `notes_fts` (note sections), installed from the generic trigger
  contract in `core/fts.py`.
- Triggers keep each index in sync, including soft-delete/restore and
  encrypt/decrypt (ciphertext is never indexed): entries use
  `fts_entry_ai/au/ad`, `fts_entry_soft_del`, `fts_entry_restore`,
  `fts_entry_encrypt`, `fts_entry_decrypt`; notes use the `fts_note_*` set.
- The **UPDATE** trigger uses `DELETE`+`INSERT` rather than the FTS5 `delete` command
  (a `pysqlite3` workaround).
- `_FTS_REBUILD_VERSION` forces a one-time rebuild to heal historical drift;
  `_FTS_TRIGGER_VERSION` gates trigger recreation; bump either when a trigger
  change requires re-indexing.

### 4.4 Security & encryption (two distinct mechanisms)

**(A) App-level credential encryption — `app/core/security.py`**

Used for OAuth tokens, backup credentials, and AI API keys. Key derived from
`SECRET_KEY`:

- **v2 (current):** HKDF-SHA256, base64 payload prefixed `0x02`.
- **v1 (legacy):** null-padded `SECRET_KEY`, no prefix — still readable for
  backward-compat; `POST /backup/config/migrate-credentials` upgrades v1 → v2 lazily on
  write.
- Cipher: **AES-256-GCM**, random 12-byte nonce per call.

> ⚠️ `SECRET_KEY` is the root key for *all* encrypted credentials. Losing it (deleting
> `.secret_key`) makes stored cloud tokens/backup creds undecryptable. The packaged
> launcher generates and persists it automatically; bare `python -m app.main` does **not**.

**(B) User-passphrase entry/note encryption — `app/services/encryption_service.py`**

The "Encrypt this entry" feature. Key is derived from the **user's passphrase** with a
**memory-hard `scrypt`** KDF (N=2¹⁵, r=8, p=1 ≈ 32 MiB, ~0.1–0.3 s), with a per-item
random salt; cipher is **AES-256-GCM**; payload prefixed `v2:`. (Legacy v1 entries are
still readable.) The scrypt KDF was introduced specifically to make brute-force of
short passphrases expensive.

**(C) Media encryption at rest — `app/services/media_crypto.py` + `media_migration.py`**

Behind `ENCRYPT_MEDIA` (default off): uploads attached to an encrypted entry/note are
stored as **chunked AES-256-GCM** blobs (28-byte header, 1 MiB chunks, random nonce
prefix, storage path bound as AAD — `LLM1` magic, no schema change). Serving
(`/file`, `/thumb`, OCR) decrypts on the fly; `/file` honours `Range` by decrypting
only the chunks the range overlaps, and `/thumb` keeps an encrypted `.webp.llm1`
cache. Auth failure → **409**, file untouched. Existing media migrates via the
Maintenance action (`POST /settings/encrypt-media`, dry run first, resumable).
Share exports omit encrypted entries' attachments; the native archive keeps them as
ciphertext (design §9). Design + rollout: `docs/design/media-encryption.md`;
user summary: `docs/SECURITY.md`.

**(D) Recovery kit — `app/services/recovery_kit.py`**

Because losing `SECRET_KEY` loses credentials *and* encrypted attachments, it can be
wrapped for recovery: scrypt(passphrase | 24-char base32 recovery code) → KEK →
AES-GCM over `SECRET_KEY` into `lifelogr-recovery.json`
(`POST /settings/recovery-kit/export`). Import unwraps, **probe-decrypts** one stored
credential and one encrypted media chunk, refuses a key that cannot read the data,
requires `confirm_replace` before replacing a live key, then persists
`.secret_key` (managed runs only) and re-derives the in-process key caches
(`security.rekey`). UI: Settings → Data → Security.

### 4.5 AI provider abstraction (`app/services/ai_provider_service.py`)

All cloud presets speak the **OpenAI chat-completions API**, so one adapter serves them
all. `PROVIDER_PRESETS` defines: **OpenAI, Groq, OpenRouter, Kimi (Moonshot), Google
Gemini**, the local **`ollama`** preset, and **Custom**.

**Resolution on each AI call:**

1. Look up the DB row with `is_active=True` (cached in `_active_cache`).
2. If found and its preset isn't `ollama`, route to that cloud endpoint.
3. **Otherwise fall back to local Ollama.**

This means **Ollama is always the floor** — if a cloud provider is unreachable or none
is active, AI still works locally. API keys are encrypted via `security.encrypt()` and
never returned by the API.

**Two families of tools:**

- **Named endpoints** (`/ai/grammar-check`, `/ai/rewrite`, `/ai/change-voice`, …) —
  bespoke prompt + response shape each.
- **Generic registry** `POST /ai/tool/{tool_id}` — prompt builders live in
  `app/services/ai_tool_registry.py`; result returned as plain text. Tools:
  `rewrite`, `summarize`, `expand`, `shorten`, `title`, `translate`.

### 4.6 Background enrichment (`app/services/enrichment_service.py`)

After an entry is saved, the service fires `asyncio.create_task(...)` (tracked in
`_pending_tasks` so shutdown can cancel it). The pipeline, guarded by per-feature
toggles:

1. **Embeddings** (if enabled) → stored for semantic search.
2. `asyncio.gather` of **sentiment** → `entry_sentiment`, **summary** →
   `entries.summary`, **reflection prompts** → `entry_prompts`.
3. **Tag suggestions** surfaced as pills.

**Graceful degradation:** if AI is unavailable, enrichment returns silently — saving
the entry never fails because of AI.

**Privacy re-check at write time:** immediately before every enrichment write the
service re-reads the entry's encryption/deleted flags. A job queued while the entry was
plaintext therefore can never attach a summary, sentiment or prompts to it after it has
been encrypted or deleted.

### 4.7 Cloud OAuth providers (`app/routers/_oauth_helpers.py`)

The four provider routers (`google_drive.py`, `onedrive.py`, `dropbox.py`, `box.py`)
share one flow via `_oauth_helpers.py`:

1. `GET /backup/{provider}/auth-url` — builds the consent URL with a CSRF `state`
   token (`OAuthStateStore`).
2. Browser signs in at the provider; it redirects to the **loopback callback**
   `http://127.0.0.1:18765/api/v1/backup/{provider}/callback` (the web launcher
   prefers 18765 *so this round-trip completes locally*).
3. `exchange_authorization_code()` swaps the code for tokens.
4. `upsert_backup_config()` **encrypts** the credentials and upserts the
   `backup_config` row. Tokens auto-refresh on use.

**WebDAV / Synology NAS** skip OAuth — credentials are entered manually and stored via
`POST /backup/config` (`provider: "webdav"`; Synology is stored as `webdav`).

### 4.8 Scheduler & event notifications (`app/services/scheduler_service.py`, `event_service.py`)

The scheduler is a global **APScheduler `AsyncIOScheduler`**, created lazily and
started in the lifespan. It owns the backup jobs, the daily maintenance jobs
(vacuum 03:00, trash purge 03:10, staging sweep 03:20) and the weekly full
integrity check — plus one **`DateTrigger` job per event** with a pending
`notify_at` (job id `event_notify_{id}`), which fires a desktop notification via
`services/desktop_notify.py` and stamps `notified_at`.

- **Event CRUD goes through `EventService`** — every mutating route in
  `routers/events.py` re-arms the jobs by calling
  `SchedulerService.sync_event_jobs()` after the write (warn-only: a scheduler
  hiccup must never fail a request that already succeeded). `sync_event_jobs`
  reconciles the scheduler with the DB — adds jobs for events with a pending
  `notify_at`, removes jobs whose event was deleted, already notified, or had
  `notify_at` cleared. It also runs at boot. Never schedule an
  `event_notify_*` job by hand.
- **Catch-up on boot:** `SchedulerService.schedule_event_catchup` runs ~30 s
  after startup (scheduled from `main.py` as the `event_notify_catchup` job).
  For each pending past `notify_at` it fires the notification if it was missed
  by ≤ **24 h**; anything older is silently stamped delivered (a week-old
  missed pop-up is noise, and stamping keeps the sweep idempotent).
- **Backup cron math** (catch-up "did the scheduled time pass while offline?")
  lives in `core/cron.py` — `last_scheduled_occurrence()` walks a 5-field cron
  expression back in time, is isolated from the scheduler, and is unit-tested
  (`tests/unit/test_cron.py`). Events need none of it: a `DateTrigger` fires
  once at a known instant, so catch-up is a simple timestamp comparison.

### 4.9 Device sync — delta pull (`app/services/sync_service.py`, `routers/sync.py`)

The desktop side of the mobile-sync protocol (design: `docs/plans/sync-protocol.md`).
Traffic is enveloped: a 6-digit pairing code derives the session key
(PBKDF2-HMAC-SHA256, 600k iterations), every session body is sealed with AES-256-GCM
using `device_id:counter` as AAD, and the LAN listener serves nothing but `/sync/*`
behind the `X-Sync-Session` header.

- **Entities** (`_SYNC_TABLES`): `entries`, `tags`, `entry_tags`, `note_folders`,
  `notes`, `note_pages`, `note_tags`, `note_media`, `media`, `voice_recordings`,
  `templates`.
- **Pull** (`POST /sync/changes`) is **keyset-paginated**: the cursor is
  `"<updated_at>|<key[,key…]>"`, ordered lexicographically by `(updated_at, id)` —
  the composite junctions use their `(parent, tag)` pair because they have no `id`.
  Pages are 50 rows; deletes travel as **tombstones** (capped at 500, with their own
  `tombstone_cursor`). Bare-timestamp v1 cursors still parse and re-pull the boundary
  timestamp group rather than skipping rows.
- **Bootstrap** (`POST /sync/bootstrap/manifest` → `/bootstrap/{entity}` with
  `offset`/`limit`) pages a full snapshot (max 500 rows per request) for a fresh device.
- **Schema v7** added the `updated_at` columns and `(updated_at, key)` indexes the
  cursor needs to `media`, `voice_recordings`, `note_media`, `entry_tags`, `note_tags`
  and `tags`; insert triggers stamp the junction rows so a later pull sees them.

### 4.10 Other service-layer conventions

- **Soft delete + media cleanup:** entries/notes set `is_deleted`; deleting also removes
  the associated media files from disk (`entry_service.py`).
- **Trash retention is uniform:** the daily sweep (`03:10`) purges **entries, notes,
  events and tasks** past `TRASH_RETENTION_DAYS` (default 30). Soft delete stays lossless
  until purge; any purge path unlinks media only **after** the DB commit succeeds.
- **Body-size limits:** `max_length=1_000_000` on `EntryCreate.body`; 25 MiB media cap.
  Note imports are size-capped too (oversized files and zip decompression bombs are
  rejected with `413`), read-aloud text is capped at 50,000 characters per request, and
  ICS imports at 1 MB; large imports are spooled to disk rather than read into memory.
- **SSRF hardening** (`web_clip_service.py`): `_ip_is_internal()` blocks
  private/loopback/link-local; a DNS-rebinding guard resolves the host and re-checks;
  an `httpx` event hook re-validates **every redirect hop**.
- **Importers** (`services/importers/`): each external format (Diarium `.diary` SQLite,
  JSON, Markdown ZIP, CSV) is a separate parser; export builders mirror them
  (`export_service.py`, `notes_export_service.py`).
- **Async-ORM gotcha:** `refresh()` does **not** reload `selectin`-loaded relationships,
  and assigning a many-to-many collection raises `MissingGreenlet`. The read paths use
  `selectin` batching (≈6 queries, not N+1); M2M writes go through explicit join-table
  inserts after a `_reload`.

### 4.11 Data management (jobs, import/export, backup)

- **Job registry** (`core/jobs.py`, `routers/jobs.py`): long operations
  (imports, exports, backup/restore) run as background jobs with a
  `ProgressReporter` callback protocol (`phase, done, total`); services accept
  it with a no-op default so existing callers stay byte-compatible. The
  frontend polls `GET /api/v1/jobs/{id}` via `useJobProgress` and renders
  `OperationProgress.vue` (determinate/indeterminate + error state).
- **Data tab** (`SettingsView.vue`): Import / Export / Backup & Restore /
  Maintenance / Storage panels; integrity lives solely in
  `GET/POST /system/integrity` (+ `rebuild-search-index`); export/import URL
  builders are consolidated in `api/data.ts`.
- **Native archive** (`export_service.build_archive`, v2): `lifelogr.json`
  carries entries (with events) + notes (folders/pages/tags, encrypted
  placeholder bodies) and every media file under `media/`; the importer
  restores notes after entries and rewrites body media URLs to the new ids.
  v1 archives (no `notes` key) import unchanged.
- **`.diary` writer** (`_build_diarium_database_sync`): schema-identical to a
  real Diarium backup — tracker tags as `Tags.Type=2` with verbatim
  `EntryTags.TrackingValue`, `user_version=4`, same-day entries get
  second-offset distinct ticks. `tests/helpers/diarium_diary.py` builds
  synthetic `.diary` fixtures and `validate_diary` checks a file against the
  reverse-engineered Diarium 3.3.x backup format.
- **Diarium pulls are idempotent** (`POST /entries/import/file`, `mode=merge`
  is the default): an imported row keeps the source's identity
  (`entries.external_source` / `external_id` = Diarium `DiaryEntryId`) plus
  `sync_hash`, the text fingerprint at the last pull — Diarium has no
  `LastModified` column, so this is the only way to tell "edited here" from
  "unchanged". Attachments are matched by a sha256 content multiset, so a
  partially lost entry is repaired and a re-import adds no duplicates. A pull
  updates text only when the local copy is provably untouched; otherwise it
  keeps the local text and reports a `conflict`. `mode=append` preserves the
  old always-insert behaviour. Covered by
  `tests/integration/test_import_diarium_merge.py`.
- **Day One writer** (`_build_dayone_zip_sync`): `Journal.json` + one
  `photos/<md5>.<ext>` member per attachment — the only import format Diarium
  supports that carries media. Entries are stamped at noon UTC (LifeLogr stores
  a date, so noon cannot roll into an adjacent day on timezone conversion), and
  `scope=new` selects rows with no source identity on days Diarium does not
  already have. Encrypted entries are skipped and counted in the metadata.
- **Notes tree drag & drop is resolved in a pure module**
  (`composables/useNotesTreeDrag.ts`). The rail is virtualized, so drop targets are
  identified by the row's `TreeItem` model, never a DOM index; and because
  `note_service.update_folder` ignores a cyclic re-parent *silently*, the client
  rejects a move into a notebook's own descendant and says why.
- **Renderer failures are visible.** `main.ts` installs a Vue error handler plus
  `error`/`unhandledrejection` listeners, and routed views sit inside
  `ErrorBoundary` (message, Reload, Copy). Reports go to
  `POST /api/v1/system/client-errors`: message/stack/component/view only, URL
  query stripped, deduplicated and rate-limited (20/min) — never entry text.
  Previews render `img` from `/media/{id}/thumb` (unless a body size is encoded)
  with `loading="lazy" decoding="async"`; full-size decodes were the main driver
  of WebKitWebProcess memory growth.
- **Close is guarded, not blocked.** `RunEvent::ExitRequested` calls
  `api.prevent_exit()` and hands off to a worker thread: it polls
  `/api/v1/system/shutdown-state` (in-progress backups + import/restore jobs),
  emits `shutdown-pending` so the UI can show "Finishing backup…", then hides
  the window, SIGTERMs the PID that owns the backend port (never a name match),
  waits 2.5 s, SIGKILLs, and exits. The backend's own teardown steps share a 2 s
  deadline (`main.py` lifespan).
- **Wayland capture goes through the portal.** GNOME implements
  `org.freedesktop.portal.Screenshot` (v2) but not `zwlr_screencopy`, so xcap
  only runs on X11. Order: non-interactive portal → interactive portal (GNOME's
  region UI) → `gnome-screenshot` → error naming each failed path. Gated by
  `--features snip-wayland` (default), separate from `snip`/xcap.
- **Backups carry an integrity manifest.** `add_backup_members` hashes every
  member while writing it (a `_HashingReader` wrapped around tarfile's single
  read — no second pass) and appends `manifest.json` last: format, app version,
  per-file size + sha256. `verify_archive` streams members from the tar (nothing
  extracted) and reports `{valid, legacy, errors, missing}`. Both restore paths
  verify **before** extraction/swap, so corruption cannot replace good data;
  archives predating manifests restore with a warning. `POST /backup/verify`
  exposes the same check to the UI.
- **Backup completeness** (`test_backup_roundtrip.py`): entries, tags,
  tracker readings, events, entry media, notes, note pages and note
  attachments survive the real `.tar.gz` export → wipe → restore path
  byte-identically, with FTS serving the restored text.

---

## 5. Frontend Deep-Dive

### 5.1 Bootstrap & routing

`main.ts` creates the Vue app, installs **Pinia** + **Vue Router**, runs a one-time
`migrateLegacyKeys()` (localStorage key rename), and mounts. `App.vue` composes the
`AppShell` layout, a `SystemHealthBanner`, the splash screen, and
`installExternalLinkInterceptor()`.

Routes (`router.ts`): `/` → `/calendar` (mobile runtimes land on `/timeline`); plus
`/timeline`, `/notes`, `/tasks`, `/media`, `/stats`, `/trash`, `/settings`. The old
`/reminders` route redirects to `/tasks`. There is intentionally **no `views/` directory** — screens are
assembled from components under `components/<feature>/`.

### 5.2 API layer (`src/api/`)

A single `request()` wrapper in `client.ts` handles fetch, JSON, FormData, and error
propagation. **Backend origin discovery:**

- **Tauri** (detected via `__TAURI_INTERNALS__`): `http://127.0.0.1:18765`.
- **Dev/Web:** relative URLs — Vite proxies `/api` to the backend in dev; in the web
  build the backend serves the SPA directly.

A readiness poller retries the backend (30 × 500 ms) before the app makes real calls.
Domain modules (`entries.ts`, `notes.ts`, `events.ts`, `tasks.ts`, `ai.ts`, `search.ts`, `settings.ts`,
`system.ts`, `media.ts`, `tts.ts`, `tags.ts`, `backup.ts`, `data.ts`,
`encryption.ts`, `context.ts`, `jobs.ts`, `recordings.ts`, `templates.ts`) each export a
typed API object; export/import URL builders live in `data.ts`.

### 5.3 State — Pinia stores (`src/stores/`)

| Store | Responsibility |
|---|---|
| `entries` | Calendar entries, current entry, CRUD |
| `notes` | Notes list, folders, current note, pagination |
| `ui` | Active view, sidebar, editor state, drawer panel, **zen mode** |
| `tts` | Shared audio player + loading/playing state |
| `search` | Results, history, search mode |
| `tags` | Tag tree, CRUD |
| `backup` | Backup configs, snapshots, last result |
| `systemHealth` | Integrity report, issue counts, banner |
| `events` | Calendar events, occurrence window, CRUD |
| `tasks` | Task tree, reorder, Kanban stages, CRUD |
| `templates` | Template list, CRUD |
| `toast` | Toast notifications |

### 5.4 Composables (`src/composables/`)

The editor is built from small composables: `useRichTextEditor`, `useEditorHistory`
(undo/redo), `useAutoSave`, `useDraftRecovery` (debounced in-memory mirror + restore/
discard prompt for an unclean exit; encrypted bodies are never mirrored), `useFindReplace`,
`useAttachments`, `useRecordings`, `useMarkdownPreview`, plus utilities (`useCalendar`,
`useDragDrop`, `useFormat`, `usePagination`, `useUpdateChecker`).

**Unsaved edits are guarded everywhere.** Entry, note, event and task editors warn before
navigating away, and the search palette, calendar and timeline all raise the same
"discard changes?" prompt before switching the open item. Editors also install a
`beforeunload` guard for a browser tab/window close.

**The AI-tool registry** (`aiToolRegistry.ts`) is the single source of truth for the
editor's AI actions. Each entry is `{ id, label, icon, endpoint, resultField, param? }`.
The **AI drawer**, the **right-click context menu**, and `useAiTools.ts` all iterate
this array — adding a tool is a one-line registry entry (front) + a prompt builder
(back), not new UI boilerplate. `useAiTools` handles selection, parameters
(tone/voice/language), and the result actions (`replace` / `insert` / `copy`).

### 5.5 Component organization (`src/components/`)

Feature-grouped folders: `layout/` (AppShell, Sidebar, PanelSplitter, SplashScreen),
`calendar/` (CalendarGrid, EventEditor), `entry/` (EntryDetail, EntryEditor, AiDrawerPanel, AttachmentsPanel),
`notes/` (NotesView, NoteEditor, SnipOverlay, WebClipModal), `tasks/` (TasksView, TaskEditor),
`timeline/`, `media/`, `search/`
(SearchPalette), `settings/` (SettingsView + `tabs/` + `panels/` + `dialogs/`),
`editor/`, `entry/`, `recordings/`, `stats/`, `trash/`,
`templates/`, `scribble/`, `common/`.

### 5.6 Version injection & external links

- **`version.ts`:** `APP_VERSION` is read from `import.meta.env.VITE_APP_VERSION`
  (injected at build time from `Cargo.toml`), so the **About** tab always matches the
  installed bundle without a backend round-trip.
- **External links** (`utils/externalLink.ts`): `openExternal()` uses the Tauri shell
  plugin in the desktop app and `window.open()` otherwise; a global **capture-phase**
  click handler intercepts `http(s):/mailto:/tel:` links and routes them through it, so
  they open in the system browser rather than navigating the app webview.

### 5.7 Code-splitting

`AppShell` async-loads heavy panels (`AiDrawerPanel`, `AttachmentsPanel`,
`WhatsNewDialog`) via `defineAsyncComponent`. In Tauri this is nearly free (local disk)
and kept the entry chunk small at startup.

---

## 6. Desktop (Tauri) Deep-Dive

### 6.1 Layout & Cargo features (`desktop/src-tauri/`)

Single binary entry point `src/main.rs` (no `lib.rs`). `Cargo.toml` declares:

```toml
default = ["snip", "snip-wayland"] # screen capture ON by default (xcap + ashpd portals)
devtools    = ["tauri/devtools"]   # webview inspector — intentionally NOT in default
snip        = ["dep:xcap"]         # needs libpipewire-0.3-dev to build on Linux
snip-wayland = ["dep:ashpd", "dep:url"] # Wayland portal capture
```

> `devtools` is excluded from `default` deliberately, so the webview inspector **never
> ships in a release build** of the app. The original README's
> `default = ["devtools","snip"]` was a documentation error — corrected.

`tauri.conf.json` points the webview at `../../frontend/dist` (dev URL `:5173`), and
declares the backend as an **external binary** `lifelogr-backend`.

### 6.2 The backend sidecar

`desktop/scripts/pyinstaller.spec` freezes the FastAPI app + all deps (Pillow,
pytesseract, edge-tts, sounddevice/soundfile, pysqlite3-binary) into a single
`lifelogr-backend` binary, excluding heavy unused packages (torch, scipy,
matplotlib). Pillow is dieted: only the image format plugins LifeLogr accepts
survive (PNG/JPEG/WebP/BMP/TIFF/GIF/MPO), and `ImageCms`/`ImageFont` are
dropped so freetype/littlecms leave the bundle. NumPy stays bundled — the
recording denoise path needs it.

Tauri's `main.rs` manages the sidecar lifecycle:

- **Port:** `backend_port()` reads `DIARI_PORT`, else **18765**.
- **Reclaim:** on startup it frees a port squatted by a stale backend via a
  graceful-degrade chain — `fuser` → `pkill` → `lsof` PID + signals — with a
  clear give-up message when none of the tools is available (`reclaim_strategy`,
  unit-tested; `psmisc` is a deb *Recommends*, not a hard dependency).
- **Wait for health:** polls `GET /health` until ready before loading the webview.
- **Graceful shutdown:** `SIGTERM` → fallback `SIGKILL`.

### 6.3 Tauri commands / IPC

| Command | Purpose |
|---|---|
| `check_deps` | Detect Ollama, GStreamer, Tesseract. |
| `run_setup` | First-run system-setup script (Linux, via `pkexec`). |
| `capture_screen` | Screen snip — **feature-gated on `snip`**. |

**Screen-snippet flow:** the global hotkey **`Ctrl+Shift+S`** (`Cmd+Shift+S` on macOS)
emits a `snip-requested` event; `capture_screen` waits ~500 ms for the compositor, grabs
the primary monitor via **`xcap`**, and returns a PNG the frontend crops and uploads.
Built without `snip`, the command returns a friendly error (web-clip image capture and
the text fallback still work).

### 6.4 Build outputs

`desktop/Makefile`: `build-frontend` (VITE_APP_VERSION injection) → `build-backend`
(PyInstaller) → `build-sidecar` (copy to the target-triple path) → `build` (Tauri
bundle). Outputs: **AppImage + deb** (Linux only — the Windows/macOS targets
were removed in 0.16.0). Deb `Depends` pull `tesseract-ocr`, gstreamer
plugins, `libportaudio2`; `psmisc` is a `Recommends`.

> The **web build** (`scripts/build-web-deb.sh`) is the *no-Tauri* path: it ships the
> backend source + built SPA + a bundled `uv`, **builds the venv at install time**,
> generates the `SECRET_KEY`, and installs an on-demand launcher that picks a free port
> (preferring 18765) and runs `uvicorn` as the desktop user.

---

## 7. Data-Flow Walkthroughs

### 7.1 Write & enrich an entry

```
Editor  ──PATCH /entries/{id}──▶  entries.py  ─▶  entry_service.update()
   │                                   │                │
   │                                   │           (DB write + FTS triggers)
   │                                   │                │
   │                                   └─▶ enrichment_service.fire(entry_id)
   │                                                     │ asyncio.create_task
   │                                                     ▼
   │                              [embeddings · sentiment · summary · prompts · tags]
   │                                                     │ (AI: cloud-if-active, else Ollama)
   ◀── 200 EntryResponse ────────────────────────────────┘
   (later: store re-fetch shows AI summary/tags pills)
```

### 7.2 Hybrid search

```
SearchPalette ──GET /search?q=…&mode=hybrid──▶ search_service
                                                     │
                            ┌────────────────────────┴───────────────────────┐
                            ▼                                                 ▼
                   FTS5 BM25 keyword results                          embedding cosine
                                                                     (nomic-embed-text,
                                                                      or cloud if active)
                            └─────────────────► Reciprocal Rank Fusion ◄──────┘
                                                     ▼
                                        unified ranked items (entries + notes)
```

### 7.3 Connect a cloud backup provider (OAuth)

```
Settings → Data → Backup & Restore ──GET /backup/google-drive/auth-url──▶ backend (builds URL + state)
      │
      └─ browser opens provider consent ──▶ provider redirects to
                 http://127.0.0.1:18765/api/v1/backup/google-drive/callback?code=…&state=…
                                                      │
                          exchange_authorization_code()│  upsert_backup_config()
                                                      ▼
                              encrypted credentials in backup_config  ◀── success page
```

### 7.4 Screen snip → OCR (desktop)

```
Ctrl+Shift+S ──▶ Tauri emits "snip-requested" ──▶ frontend hides app, invokes capture_screen
                                                          │ (xcap PNG)
                                                          ▼
                          crop overlay ──▶ upload image ──▶ POST /notes/{id}/media
                                                          │
                                                          ▼
                              POST /notes/{id}/media/{media_id}/ocr  (Tesseract, local)
                                                          ▼
                          recognized text inserted as collapsible 📷 OCR block (FTS-indexed)
```

> The same embed→OCR path runs when you **upload an image** to a journal entry or note
> (paperclip / drag-and-drop, both builds): the image is inserted inline in the body and
> OCR'd automatically — not only via the desktop screen-snip. Both OCR endpoints take a
> `?lang=` query param (`eng` | `tam`, see Settings → Appearance); `services/ocr_service.py`
> whitelists the code and maps a missing language pack to a clear HTTP 500.

---

## 8. Configuration, Secrets & Data Locations

### Environment variables (`backend/.env.example`)

| Variable | Purpose |
|---|---|
| `APP_ENV` | `production` enables rate limiting + hides `/docs`. |
| `SECRET_KEY` | Root AES key for encrypted credentials. **Required for non-launcher runs.** |
| `CORS_ORIGINS` | Allowed origins (dev). |
| `DATA_DIR` / `LIFELOGR_DATA_DIR` | Override the data directory. |
| `DATABASE_URL` | Auto-derived from `DATA_DIR` if unset. |
| `RATE_LIMIT` | Production rate limit (default `60/minute`). |
| `MAX_MEDIA_SIZE_BYTES` | 25 MiB default. |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` / `OLLAMA_EMBED_MODEL` / `OLLAMA_TIMEOUT_SECONDS` | Local AI. |
| `AI_ENABLE_*` | Per-feature enrichment toggles. |
| `GOOGLE_CLIENT_ID/SECRET`, `ONEDRIVE_*`, `DROPBOX_*`, `BOX_*` | OAuth app credentials for cloud backup. In the packaged desktop app (no project checkout beside the backend), set them in `DATA_DIR/.env` — dev uses `backend/.env`. |
| `DIARI_PORT` | Tauri sidecar backend port (default 18765). |
| `VITE_BACKEND_PORT` | Dev: Vite proxy target. |
| `VITE_APP_VERSION` | Build-time version injected into the SPA. |

### `.secret_key` lifecycle

- **Packaged launches** (desktop sidecar / web `.deb`): if `<data-dir>/.secret_key`
  doesn't exist, generate `secrets.token_hex(32)`, persist it mode `0600`, and use it.
- **Bare `python -m app.main`:** uses the (insecure) default unless `SECRET_KEY` is set
  — production validation rejects the default.

### Per-build data directories

| Build | Default data dir |
|---|---|
| Desktop (Tauri) | `~/.local/share/com.lifelogr.desktop/` |
| Web / dev | `~/.local/share/lifelogr/` |

Contents: `lifelogr.db`, `.secret_key` (never delete), `media/`, `tts/`, `backups/`,
`server.log` (web only). Relocate via **Settings → Data → Storage location** — it writes
the override file and moves the directory (carrying `.secret_key`).

---

## 9. Build, Release & CI Pipeline

### Top-level `Makefile`

| Target | Purpose |
|---|---|
| `setup` | `uv sync` (backend) + `npm install` (frontend). |
| `run` | `uv run uvicorn app.main:app --reload` (dev server). |
| `test` | Backend `pytest`. |
| `lint` | `ruff check` + `mypy` (strict). |
| `bump V=x.y.z` | Bump version in **all seven** sources (see below). |
| `check-version` | Fail if the seven versions drift. |
| `clean` | Remove caches. |

### Versioning (7 sources, kept in sync)

`make bump V=x.y.z` updates:

1. `backend/pyproject.toml`
2. `backend/app/core/config.py` (`APP_VERSION`)
3. `desktop/src-tauri/Cargo.toml`
4. `desktop/src-tauri/tauri.conf.json`
5. `frontend/package.json`
6. `mobile/src-tauri/Cargo.toml`
7. `mobile/src-tauri/tauri.conf.json` (drives the Android APK's `versionName`/`versionCode`)

`scripts/check_version.py` enforces parity in CI. `VITE_APP_VERSION` is derived from
`Cargo.toml` and passed to the frontend build (`desktop/Makefile`,
`scripts/build-web-deb.sh`), so the in-app About version always matches the bundle.

### Desktop build (`desktop/Makefile`)

`install` (Rust + Node + Python deps) → `build-frontend` → `build-backend`
(PyInstaller) → `build-sidecar` → `build` (Tauri bundle). `setup` installs Linux system
deps (WebKit + PipeWire). Build without the snip feature on machines lacking
`libpipewire-0.3-dev`: `cargo tauri build --no-default-features`.

### Web build (`scripts/build-web-deb.sh`)

Builds the SPA (with `VITE_APP_VERSION`) → stages backend source + locked
`requirements.txt` + bundled `uv` → assembles `/opt/lifelogr/` → generates the `DEBIAN/`
control scripts. At **install time** `lifelogr-setup` creates the venv with the target
Python; the launcher generates the `SECRET_KEY`, records pid+port for single-instance
enforcement, and prefers port 18765.

### CI (`.github/workflows/`)

**`ci.yml`** — the merge gate (all required on `main`):

| Job | Checks |
|---|---|
| `backend` | ruff, **mypy strict**, pytest with **coverage gate `fail_under = 78`**. |
| `frontend` | `vue-tsc` typecheck, eslint, **vitest** unit tests, production build. |
| `e2e-settings` | Playwright e2e (settings / entries / recordings). |
| `version-parity` | `check_version.py` across the 7 sources **and** `make docs-check`. |
| `rust-shell` | `cargo check` on the Tauri shell (catches Rust breaks early). |
| `web-deb` | `bash -n` + `shellcheck` on the packaging scripts. |
| `web-deb-build` | Manual dispatch only: builds the web `.deb` and validates its metadata. |
| `docker-build` | `docker build` (no push) so the optional image can't silently rot. |

Rust builds are cached via `Swatinem/rust-cache@v2` (keyed on `desktop/src-tauri`).

**`build.yml`** — release artifacts (gated by `ci.yml` via a reusable `tests` job):
Linux AppImage + deb, plus `checksums.txt` of sha256 sums. If a GPG signing key is
configured, a detached signature is uploaded too (otherwise the job notices and
publishes checksums unsigned). A tag can't produce installers unless the full CI gate
is green. An **`install-smoke`** job then installs the built `.deb` and runs the
AppImage, smoke-testing the *packaged* sidecar via `scripts/sidecar-health-smoke.sh`
(`/health` contract, SIGTERM→SIGKILL shutdown, no orphaned process or listener).

> `origin/main` is protected; direct push is rejected. Work on a `feature/`/`fix/` branch
> and open a PR — the backend + frontend CI gates must pass to merge.

The step-by-step release checklist (bump, lockfiles, changelog dating, tagging)
and the list of known-open audit items live in
[RELEASE_PROCESS.md](RELEASE_PROCESS.md).

### Docker (optional server deployment)

`Dockerfile` is a two-stage build — `node:22-slim` compiles the SPA, then a
**`python:3.11-slim`** (Debian, **not** Alpine) runtime runs `uvicorn` with one worker.
Debian is deliberate: `pysqlite3-binary` and the numpy/pillow/soundfile wheels are
manylinux-only, so a musl base has nothing to install. Dependencies come from a pinned
`uv` + `uv export --frozen --extra all` (the same lockfile the `.deb` path uses), and
the repo-root `CHANGELOG.md` is copied into the frontend stage because the About/What's
New components import it with `?raw`. `docker-compose.yml` binds
`127.0.0.1:8000:8000` (loopback-only), bind-mounts `./data` to the image's single volume
`/app/backend/data` (DB, media and TTS cache all live under it), optionally reads
`backend/.env` (`required: false`), sets `APP_ENV=production`, and uses
`restart: unless-stopped` with a `python`-based `/health` check (the slim image ships
neither wget nor curl). *Inside the container the server binds `0.0.0.0` so the port
forward works — keep the compose loopback binding.*

---

## 10. Testing Strategy

| Layer | Tooling | Location |
|---|---|---|
| Backend unit | `pytest`, `pytest-asyncio` (`asyncio_mode=auto`) | `backend/tests/unit/` |
| Backend integration | `pytest` + `httpx` | `backend/tests/integration/` |
| Coverage gate | `coverage`, `fail_under = 78` | `backend/pyproject.toml` |
| Backend types/lint | **mypy strict**, **ruff** (`line-length=100`, `py311`) | `backend/pyproject.toml` |
| Frontend unit | **vitest** (`happy-dom`, `src/**/*.test.ts`) | `frontend/src/**/*.test.ts` |
| Frontend types | `vue-tsc -b` | `frontend/package.json` |
| E2E | **Playwright** (baseURL `127.0.0.1:5173`) | `frontend/tests/*.spec.ts` |

The backend suite covers the high-risk surfaces called out in the changelog: backup
restore path-traversal, FTS restore/encrypt triggers, OAuth token-refresh contracts,
the import parsers/export builders, cloud-restore orchestration, and the cron-occurrence
math. A security review is recommended before merging any new networked endpoint.

---

## 11. Extending LifeLogr (How-To)

### Add a database column or index

1. Add the column to the SQLAlchemy model in `app/models/<thing>.py`.
2. Append `(table, column, "ALTER TABLE … ADD COLUMN …")` to `_COLUMN_MIGRATIONS`
   (or an entry to `_INDEX_MIGRATIONS`) in `app/core/database.py`.
3. If the change needs a full re-index of FTS, bump `_FTS_REBUILD_VERSION`.
4. **Do not** add an Alembic migration.

### Add an AI tool

- **Registry tool** (plain-text result): add a prompt builder to
  `app/services/ai_tool_registry.py`, then a one-line entry `{ id, label, icon,
  endpoint: "/ai/tool/<id>", resultField }` to `frontend/src/composables/aiToolRegistry.ts`.
- **Bespoke tool** (custom response shape): add a route in `routers/ai.py`, a method in
  `services/ollama_service.py` / `ai_provider_service.py`, and a schema in `schemas/ai.py`.

### Add a cloud backup provider (OAuth)

1. Subclass / mirror the flow in `routers/_oauth_helpers.py` (auth-url + callback).
2. Add the provider's token URL, scopes, and refresh logic.
3. Register it in the frontend backup panel
   (`components/settings/panels/BackupRestorePanel.vue`, `providerFields`).
4. Tokens persist encrypted via `security.encrypt()` in `backup_config`.

### Add or change a scheduled job / event notification

**Always** go through `EventService` (CRUD) — the event routes re-arm the
notification jobs via `SchedulerService.sync_event_jobs()` after every write.
Never schedule an `event_notify_*` APScheduler job by hand. For new cron-style
jobs (backup schedules, maintenance sweeps) reuse `core/cron.py`'s occurrence
math (and unit-test it in `tests/unit/test_cron.py`).

### Add a new REST resource

`models/<thing>.py` (ORM) → `schemas/<thing>.py` (Pydantic v2) →
`services/<thing>_service.py` (logic) → `routers/<thing>.py` (mount under `/api/v1` in
`main.py`). Follow the soft-delete + media-cleanup + selectin-loading patterns used by
`entry_service.py`.

---

## 12. Conventions & Gotchas

- **No Alembic** — inline `_migrate_schema` is the only migration path. (`AGENTS.md`)
- **Async ORM:** `refresh()` won't reload `selectin` relationships; M2M assignment raises
  `MissingGreenlet` — reload + explicit join-table writes instead.
- **Reminders are gone** — Calendar **events** (with `notify_at`) and the
  **Tasks** tree replaced them. Event notifications are armed only via
  `SchedulerService.sync_event_jobs()` (EventService CRUD); never schedule
  APScheduler jobs manually.
- **No silent `except: pass`** — always `logger.warning(...)` with context.
- **Soft delete must clean up media files.**
- **SSRF:** every outbound URL fetch must reuse the `web_clip_service` guards
  (internal-IP block + DNS-rebinding + per-redirect-hop re-check).
- **Body limits:** `EntryCreate.body` ≤ 1,000,000 chars; media ≤ 25 MiB.
- **PATCH absent-vs-`null`:** an omitted field is left untouched; an explicit `null`
  *clears* a nullable field (entry title/mood/coordinates, task parent or entity link,
  event recurrence). Non-nullable fields apply only when sent non-null.
- **Version parity:** bump all seven sources together with `make bump`, never by hand.
- **Commits:** conventional-commit prefixes (`feat:`, `fix:`, `test:`, `docs:`, …);
  **no** AI co-author trailers; never commit on `main`.
- **Packaging:** the desktop build excludes `devtools` from release; `snip` needs
  `libpipewire-0.3-dev` to compile.

---

## 13. Common Development Tasks

```bash
# ── First-time setup ──
make setup                       # backend uv sync + frontend npm install

# ── Run locally (two terminals) ──
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd frontend && npm run dev        # → http://localhost:5173 (proxies /api → :8000)

# ── Quality gates ──
make test                         # backend pytest
make lint                         # ruff + mypy (strict)
cd frontend && npm run test       # vitest
cd frontend && npx playwright test   # e2e (needs backend + vite running)

# ── Build packages ──
cd desktop && make build          # → AppImage + deb
./scripts/build-web-deb.sh        # → dist/lifelogr-web_<ver>_amd64.deb

# ── Release a new version ──
make bump V=0.7.2 && make check-version   # bump + verify parity
git checkout -b release/0.7.2             # main is protected — branch first

# ── Inspect runtime ──
sqlite3 ~/.local/share/com.lifelogr.desktop/lifelogr.db ".tables"   # desktop data
curl http://127.0.0.1:18765/api/v1/system/egress-report              # privacy audit
```

For usage (not internals), see the **[User Manual](manual/USER_MANUAL.md)**; for the
HTTP contract, the **[API Reference](manual/API_REFERENCE.md)**; for packaging and
deployment details, the **[Deployment Guide](manual/DEPLOYMENT.md)**.
