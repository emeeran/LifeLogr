# LifeSuvadi — Architecture & Developer Guide

> A living, code-level companion to the [User Manual](manual/USER_MANUAL.md) and
> [API Reference](manual/API_REFERENCE.md). This document explains **how LifeSuvadi is
> built and how to work in it**, not how to use it. For setup, step-by-step recipes,
> and debugging workflows, see the [Developer Handbook](DEVELOPER_HANDBOOK.md).
>
> *Version 0.30.0 · last updated 2026-12-18*

---

## Table of Contents

1. [Design Principles](#1-design-principles)
2. [System Architecture](#2-system-architecture)
3. [Repository Layout](#3-repository-layout)
4. [Backend Deep-Dive](#4-backend-deep-dive)
5. [Frontend Deep-Dive](#5-frontend-deep-dive)
6. [Packaging (the web build)](#6-packaging-the-web-build)
7. [Data-Flow Walkthroughs](#7-data-flow-walkthroughs)
8. [Configuration, Secrets & Data Locations](#8-configuration-secrets--data-locations)
9. [Build, Release & CI Pipeline](#9-build-release--ci-pipeline)
10. [Testing Strategy](#10-testing-strategy)
11. [Extending LifeSuvadi (How-To)](#11-extending-lifelogr-how-to)
12. [Conventions & Gotchas](#12-conventions--gotchas)
13. [Common Development Tasks](#13-common-development-tasks)

---

## 1. Design Principles

LifeSuvadi is a **single-user, local-first journaling app for Linux**. Every architectural
decision flows from a small set of principles:

| Principle | What it means in practice |
|---|---|
| **Local-first** | The database, media, and AI all live on-device. The app is fully functional offline. |
| **Single-user, loopback-only** | The backend binds to `127.0.0.1` only. There is **no auth** — the trust boundary is the loopback interface, not a login system. (See ADR-002.) |
| **Privacy by default, cloud opt-in** | Nothing leaves the device unless the user explicitly enables a cloud AI provider or cloud backup. A live egress report makes this auditable. |
| **Self-healing on boot** | The packaged app must repair itself (schema, FTS index, scheduler jobs, backup config) without external tooling — so schema migrations are **inline and idempotent**, not Alembic. |
| **One codebase, browser-served** | The app ships as a **browser-served web** build (backend + SPA on `127.0.0.1`); the Android phone app (`mobile/`) reuses the same SPA against an on-device store. The Tauri desktop shell was removed. |

---

## 2. System Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                         LifeSuvadi (one user)                          │
│                                                                      │
│   ┌────────────────────┐        HTTP (127.0.0.1 only)               │
│   │  Frontend (React)  │ ───────────────────────────────┐            │
│   │ Vite · zustand · TS│                                ▼            │
│   └─────────▲──────────┘                 ┌────────────────────────┐  │
│             │ browser tab                 │  Backend (FastAPI)     │  │
│                                           │  async · SQLAlchemy 2  │  │
│                                           │  SQLite WAL + FTS5     │  │
│                                           │  + embeddings          │  │
│                                           └───────────┬────────────┘  │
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

### Two runtimes, one codebase

| Runtime | Frontend served by | Backend launched by | Default data dir |
|---|---|---|---|
| **Web (`.deb`)** | Backend serves `web/dist` as static files | On-demand launcher picks a free port (prefers **18765** for OAuth), runs `uvicorn` as the desktop user | `~/.local/share/lifelogr/` |
| **Dev (from source)** | Vite dev server on `:5173` (proxies `/api` to backend) | `uv run uvicorn app.main:app --reload --port 8000` | `~/.local/share/lifelogr/` |

The frontend uses relative URLs (served/proxied by the same origin). The Android
shell (`mobile/`) embeds a separate UI, the Vue app in `mobile/ui/`, which talks
to its on-device store via `invoke()` instead of HTTP.

---

## 3. Repository Layout

```
lifelogr/                    # repo root (github.com/emeeran/LifeSuvadi)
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
├── web/                     # React SPA (+ embed.go: embedded in the Go binary)
│   ├── src/
│   │   ├── api/             # shared fetch client + one module per domain
│   │   ├── stores/          # zustand stores
│   │   ├── composables/     # reusable hooks (incl. aiToolRegistry)
│   │   ├── components/      # feature-grouped .tsx + .css (no views/ dir)
│   │   ├── utils/           # externalLink.ts, settings.ts, …
│   │   ├── router.tsx · main.tsx · App.tsx · version.ts
│   ├── tests/               # Playwright e2e (*.spec.ts)
│   ├── vendor/groot/        # groot-go's UI kit (synced, read-only)
│   └── vitest.config.ts · playwright.config.ts
├── mobile/                  # Tauri Android app; its Vue 3 UI is mobile/ui/
├── scripts/                 # build-web-deb.sh · check_version.py · …
├── docs/                    # this file + design/ + schema/ + manual/ + plans/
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
5. Start the backup scheduler.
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

All routers mount under `/api/v1`; a catch-all serves the built SPA from
`web/dist/` when present (`index.html` no-cache, hashed assets immutable).

### 4.2 Configuration (`app/core/config.py`)

A Pydantic `BaseSettings` instance loaded from env / `.env`. Highlights:

| Setting | Default | Notes |
|---|---|---|
| `APP_VERSION` | `0.30.0` | Keep in sync via `make bump`. API source of truth. |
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
  `entries.word_count` is computed once for rows still `NULL` so the calendar's
  word-count goal never has to load every body.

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

### 4.8 Scheduler (`app/services/scheduler_service.py`)

The scheduler is a global **APScheduler `AsyncIOScheduler`**, created lazily and
started in the lifespan. It owns the backup jobs, the daily maintenance jobs
(vacuum 03:00, trash purge 03:10, staging sweep 03:20) and the weekly full
integrity check.

- **Backup cron math** (catch-up "did the scheduled time pass while offline?")
  lives in `core/cron.py` — `last_scheduled_occurrence()` walks a 5-field cron
  expression back in time, is isolated from the scheduler, and is unit-tested
  (`tests/unit/test_cron.py`).

### 4.9 Device sync — delta pull (`app/services/sync_service.py`, `routers/sync.py`)

The desktop side of the mobile-sync protocol (design: `docs/design/sync-protocol.md`).
Traffic is enveloped: a 6-digit pairing code derives the session key
(PBKDF2-HMAC-SHA256, 600k iterations), every session body is sealed with AES-256-GCM
using `device_id:counter` as AAD, and the LAN listener serves nothing but `/sync/*`
behind the `X-Sync-Session` header.

- **Entities** (`_SYNC_TABLES`): `entries`, `tags`, `entry_tags`, `note_folders`,
  `notes`, `note_pages`, `note_tags`, `note_media`, `media`, `voice_recordings`,
  `templates`, `entry_events`, `entry_prompts`, `entry_sentiments`.
- **Retired entities:** Calendar events and Tasks were removed from the app.
  Phones built before the removal still ask for `events`/`tasks`; the desktop
  answers their pull/bootstrap with an empty, already-caught-up page
  (`_RETIRED_ENTITIES`) so the sync loop stays healthy, and rejects their
  pushes per-op as "unsupported entity".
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
- **Trash retention is uniform:** the daily sweep (`03:10`) purges **entries and
  notes** past `TRASH_RETENTION_DAYS` (default 30). Soft delete stays lossless
  until purge; any purge path unlinks media only **after** the DB commit succeeds.
- **Body-size limits:** `max_length=1_000_000` on `EntryCreate.body`; 25 MiB media cap.
  Note imports are size-capped too (oversized files and zip decompression bombs are
  rejected with `413`); large imports are spooled to disk rather than read into memory.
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
  `OperationProgress.tsx` (determinate/indeterminate + error state).
- **Data tab** (`SettingsView.tsx`): Import / Export / Backup & Restore /
  Maintenance / Storage panels; integrity lives solely in
  `GET/POST /system/integrity` (+ `rebuild-search-index`); export/import URL
  builders are consolidated in `api/data.ts`.
- **Native archive** (`export_service.build_archive`, v2): `lifelogr.json`
  carries entries (with their weather events) + notes (folders/pages/tags, encrypted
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
  supports that carries media. Entries are stamped at noon UTC (LifeSuvadi stores
  a date, so noon cannot roll into an adjacent day on timezone conversion), and
  `scope=new` selects rows with no source identity on days Diarium does not
  already have. Encrypted entries are skipped and counted in the metadata.
- **Notes tree drag & drop is resolved in a pure module**
  (`composables/useNotesTreeDrag.ts`). The rail is virtualized, so drop targets are
  identified by the row's `TreeItem` model, never a DOM index; and because
  `note_service.update_folder` ignores a cyclic re-parent *silently*, the client
  rejects a move into a notebook's own descendant and says why.
- **Renderer failures are visible.** `main.tsx` installs React's `onUncaughtError` plus
  `error`/`unhandledrejection` listeners, and routed views sit inside
  `ErrorBoundary` (message, Reload, Copy). Reports go to
  `POST /api/v1/system/client-errors`: message/stack/component/view only, URL
  query stripped, deduplicated and rate-limited (20/min) — never entry text.
  Previews render `img` from `/media/{id}/thumb` (unless a body size is encoded)
  with `loading="lazy" decoding="async"`; full-size decodes were the main driver
  of WebKitWebProcess memory growth.
- **Backups carry an integrity manifest.** `add_backup_members` hashes every
  member while writing it (a `_HashingReader` wrapped around tarfile's single
  read — no second pass) and appends `manifest.json` last: format, app version,
  per-file size + sha256. `verify_archive` streams members from the tar (nothing
  extracted) and reports `{valid, legacy, errors, missing}`. Both restore paths
  verify **before** extraction/swap, so corruption cannot replace good data;
  archives predating manifests restore with a warning. `POST /backup/verify`
  exposes the same check to the UI.
- **Backup completeness** (`test_backup_roundtrip.py`): entries, tags,
  tracker readings, entry (weather) events, entry media, notes, note pages and note
  attachments survive the real `.tar.gz` export → wipe → restore path
  byte-identically, with FTS serving the restored text.

---

## 5. Frontend Deep-Dive

### 5.1 Bootstrap & routing

This section describes the web UI in `web/`; the phone's Vue UI (`mobile/ui/`) has
the same stores, composables and component folders.

`main.tsx` installs error reporting and mounts **react-router**. `App.tsx` composes the
`AppShell` layout, the toaster and confirm hosts, the splash screen, and
`installExternalLinkInterceptor()`.

Routes (`router.tsx`): `/` → `/calendar`; plus
`/timeline`, `/notes`, `/media`, `/trash`, `/settings`. There is intentionally **no `views/` directory** — screens are
assembled from components under `components/<feature>/`.

### 5.2 API layer (`src/api/`)

A single `request()` wrapper in `client.ts` handles fetch, JSON, FormData, and error
propagation. **Backend origin discovery:**

- **Dev/Web:** relative URLs — Vite proxies `/api` to the backend in dev; in the web
  build the backend serves the SPA directly.

A readiness poller retries the backend (30 × 500 ms) before the app makes real calls.
Domain modules (`entries.ts`, `notes.ts`, `ai.ts`, `search.ts`, `settings.ts`,
`system.ts`, `media.ts`, `tags.ts`, `backup.ts`, `data.ts`,
`encryption.ts`, `context.ts`, `jobs.ts`, `recordings.ts`, `templates.ts`) each export a
typed API object; export/import URL builders live in `data.ts`.

### 5.3 State — zustand stores (`src/stores/`)

| Store | Responsibility |
|---|---|
| `entries` | Calendar entries, current entry, CRUD |
| `notes` | Notes list, folders, current note, pagination |
| `ui` | Active view, sidebar, editor state, drawer panel, **zen mode** |
| `search` | Results, history, search mode |
| `tags` | Tag tree, CRUD |
| `backup` | Backup configs, snapshots, last result |
| `systemHealth` | Integrity report, issue counts, banner |
| `templates` | Template list, CRUD |
| `toast` | Toast notifications |

### 5.4 Composables (`src/composables/`)

The editor is built from small composables: `useRichTextEditor`, `useEditorHistory`
(undo/redo), `useAutoSave`, `useDraftRecovery` (debounced in-memory mirror + restore/
discard prompt for an unclean exit; encrypted bodies are never mirrored), `useFindReplace`,
`useAttachments`, `useRecordings`, `useMarkdownPreview`, plus utilities (`useCalendar`,
`useDragDrop`, `useFormat`, `usePagination`, `useUpdateChecker`).

**Unsaved edits are guarded everywhere.** Entry and note editors warn before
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
`calendar/` (CalendarGrid), `entry/` (EntryDetail, EntryEditor, AiDrawerPanel, AttachmentsPanel),
`notes/` (NotesView, NoteEditor, WebClipModal),
`timeline/`, `media/`, `search/`
(SearchPalette), `settings/` (SettingsView + `tabs/` + `panels/` + `dialogs/`),
`editor/`, `entry/`, `recordings/`, `trash/`,
`templates/`, `scribble/`, `common/`.

### 5.6 Version injection & external links

- **`version.ts`:** `APP_VERSION` is read from `import.meta.env.VITE_APP_VERSION`
  (injected at build time by `scripts/build-web-deb.sh`), so the **About** tab always matches the
  installed bundle without a backend round-trip.
- **External links** (`utils/externalLink.ts`): `openExternal()` uses `window.open()`; a global **capture-phase**
  click handler intercepts `http(s):/mailto:/tel:` links and routes them through it, so
  they open in the system browser rather than navigating the app webview.

### 5.7 Code-splitting

`AppShell` async-loads heavy panels (`AiDrawerPanel`, `AttachmentsPanel`,
`WhatsNewDialog`) via `React.lazy`. This keeps the entry chunk small at startup.

---

## 6. Packaging (the web build)

The Tauri desktop shell (Rust shell, PyInstaller backend sidecar,
global-shortcut screen snip) was removed; the app ships as a browser app.

> The **web build** (`scripts/build-web-deb.sh`) ships the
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

### 7.4 Image upload → OCR

```
upload image ──▶ POST /notes/{id}/media ──▶ POST /notes/{id}/media/{media_id}/ocr  (Tesseract, local)
                                                          ▼
                          recognized text inserted as collapsible 📷 OCR block (FTS-indexed)
```

> The embed→OCR path runs when you **upload an image** to a journal entry or note
> (paperclip / drag-and-drop): the image is inserted inline in the body and
> OCR'd automatically. Both OCR endpoints take a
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
| `GOOGLE_CLIENT_ID/SECRET`, `ONEDRIVE_*`, `DROPBOX_*`, `BOX_*` | OAuth app credentials for cloud backup. In the packaged app (no project checkout beside the backend), set them in `DATA_DIR/.env` — dev uses `backend/.env`. |
| `VITE_BACKEND_PORT` | Dev: Vite proxy target. |
| `VITE_APP_VERSION` | Build-time version injected into the SPA. |

### `.secret_key` lifecycle

- **Packaged launches** (web `.deb` / Docker): if `<data-dir>/.secret_key`
  doesn't exist, generate `secrets.token_hex(32)`, persist it mode `0600`, and use it.
- **Bare `python -m app.main`:** uses the (insecure) default unless `SECRET_KEY` is set
  — production validation rejects the default.

### Per-build data directories

| Build | Default data dir |
|---|---|
| Web / dev | `~/.local/share/lifelogr/` |

Contents: `lifelogr.db`, `.secret_key` (never delete), `media/`, `backups/`,
`server.log` (web only). Relocate via **Settings → Data → Storage location** — it writes
the override file and moves the directory (carrying `.secret_key`).

---

## 9. Build, Release & CI Pipeline

### Top-level `Makefile`

| Target | Purpose |
|---|---|
| `setup` | `uv sync` (backend), `pnpm install` (`web/`), `npm ci` (`mobile/ui/`). |
| `run` | `uv run uvicorn app.main:app --reload` (dev server). |
| `test` | Backend `pytest`. |
| `lint` | `ruff check` + `mypy` (strict). |
| `bump V=x.y.z` | Bump version in **all six** sources (see below). |
| `check-version` | Fail if the six versions drift. |
| `clean` | Remove caches. |

### Versioning (6 sources, kept in sync)

`make bump V=x.y.z` updates:

1. `backend/pyproject.toml`
2. `backend/app/core/config.py` (`APP_VERSION`)
3. `web/package.json`
4. `mobile/ui/package.json`
5. `mobile/src-tauri/Cargo.toml`
6. `mobile/src-tauri/tauri.conf.json` (drives the Android APK's `versionName`/`versionCode`)

`scripts/check_version.py` enforces parity in CI. `VITE_APP_VERSION` is derived from
`backend/pyproject.toml` and passed to the frontend build
(`scripts/build-web-deb.sh`), so the in-app About version always matches the bundle.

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
| `frontend` | `web/`: typecheck, eslint, **vitest** unit tests, production build. |
| `phone-ui` | `mobile/ui/`: eslint, vitest, `vue-tsc` + build in browser and mobile mode. |
| `e2e-settings` | Playwright e2e (settings / entries / recordings). |
| `version-parity` | `check_version.py` across the 6 sources **and** `make docs-check`. |
| `web-deb` | `bash -n` + `shellcheck` on the packaging script. |
| `web-deb-build` | Manual dispatch only: builds the web `.deb` and validates its metadata. |
| `docker-build` | `docker build` (no push) so the optional image can't silently rot. |

Rust builds (the `mobile-core` job) are cached via `Swatinem/rust-cache@v2`.

**`build.yml`** — release artifacts (gated by `ci.yml` via a reusable `tests` job):
the web `.deb` (built by `scripts/build-web-deb.sh`, package contents validated),
plus `checksums.txt` of sha256 sums. If a GPG signing key is
configured, a detached signature is uploaded too (otherwise the job notices and
publishes checksums unsigned). A tag can't produce installers unless the full CI gate
is green.

- **PATCH absent-vs-`null`:** an omitted field is left untouched; an explicit `null`
  *clears* a nullable field (e.g. entry title/mood/coordinates). Non-nullable fields
  apply only when sent non-null.
- **Version parity:** bump all six sources together with `make bump`, never by hand.
- **Commits:** conventional-commit prefixes (`feat:`, `fix:`, `test:`, `docs:`, …);
  **no** AI co-author trailers; never commit on `main`.

---

## 13. Common Development Tasks

```bash
# ── First-time setup ──
make setup                       # backend uv sync, web pnpm install, phone UI npm ci

# ── Run locally (two terminals) ──
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd web && pnpm dev           # → http://localhost:5173 (proxies /api → :8000)

# ── Quality gates ──
make test                         # backend pytest
make lint                         # ruff + mypy (strict)
cd web && pnpm test          # vitest
cd web && pnpm test:e2e      # e2e (needs the backend running)

# ── Build packages ──
./scripts/build-web-deb.sh        # → dist/lifelogr-web_<ver>_amd64.deb

# ── Release a new version ──
make bump V=0.7.2 && make check-version   # bump + verify parity
git checkout -b release/0.7.2             # main is protected — branch first

# ── Inspect runtime ──
sqlite3 ~/.local/share/lifelogr/lifelogr.db ".tables"   # app data
curl http://127.0.0.1:18765/api/v1/system/egress-report              # privacy audit
```

For usage (not internals), see the **[User Manual](manual/USER_MANUAL.md)**; for the
HTTP contract, the **[API Reference](manual/API_REFERENCE.md)**; for packaging and
deployment details, the **[Deployment Guide](manual/DEPLOYMENT.md)**.
