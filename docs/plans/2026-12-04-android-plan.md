# LifeLogr Android build plan

**Status:** Active · 2026-12-04 · Owner: Meeran
**Relation to prior docs:** keeps the architecture and FR numbering of
`docs/plans/PRD-mobile.md` and `docs/design/sync-protocol.md`; re-scopes the
PRD's v1 non-goals (N1–N4) into a ranked **parity track** so the Android app
retains as much of the desktop feature surface as the platform allows.
**Phase A is complete** (see §5 — this plan and the sync coverage landed
together).

---

Android is not a greenfield project for LifeLogr — **roughly the first 20% of
the work was already in the repo** before this plan: the PRD, the sync
protocol, a *live* desktop sync backend, the SPA's mobile transport layer,
and the on-device store schema. What was missing was the `mobile/` Tauri v2 +
Rust project itself, the events/tasks sync coverage, and all Android platform
integration.

This plan executes the remaining work in **seven phases to a sideloadable
beta** (est. 19–28 weeks part-time), then a ranked parity track that closes
the rest. The retention strategy is: **anything that cannot run on the phone
runs on the paired desktop over the end-to-end-encrypted sync channel** (AI,
OCR, embeddings) instead of being cut. The honest exceptions —
screen-snipping, bulk import/export, audio denoise — are inherently desktop
and are retained there.

**Decisions:** all five §10 recommendations were accepted on 2026-12-04 —
AI routes through the encrypted desktop proxy, Tesseract4Android OCR
(`eng`+`tam`), a sixth Calendar tab, GitHub-Releases-first distribution,
and desktop-computed embeddings before any on-device model. Everything
else is decided in this document.

---

## 1. What already exists — do not rebuild it

Verified at v0.21.2 (2026-12-04):

| Piece | Where | State |
|---|---|---|
| Mobile PRD | `docs/plans/PRD-mobile.md` | Complete: Option D architecture, FR/N numbering, M0–M6 milestones |
| Sync protocol contract | `docs/design/sync-protocol.md` | v1 implemented desktop-side (PBKDF2-fallback pairing) |
| Desktop sync backend | `backend/app/routers/sync.py` — pairing, session, `secret/media`, `changes`, `push`, media manifest/pull/push, bootstrap, devices, revoke | **Live** (keyset-cursor pull fixed in 0.21.x) |
| Sync entities + envelope crypto | `backend/app/services/sync_service.py` (`_SYNC_TABLES`; AES-256-GCM envelope, PBKDF2-HMAC-SHA256 600k pairing) | Live — Phase A extended the entity set (§5) |
| LAN listener | `backend/app/services/sync_listener.py` (uvicorn on the LAN IP, `/sync/*` only) | Live, toggle-gated (`PUT /settings/device-sync`) |
| Desktop pairing UI | Settings → Data → **Devices** panel | **Live** (Phase A) |
| SPA mobile transport | `frontend/src/api/mobile/router.ts` — ~45 REST paths mapped to Tauri `invoke()` commands; pinned by `router.test.ts` | Written and tested; the Rust commands don't exist yet |
| Capability gates | `frontend/src/utils/runtime.ts` (`caps`, `VITE_APP_PLATFORM`) + mobile branches in `api/client.ts` | Live |
| Mobile UI shell | `frontend/src/components/layout/mobile/` — `MobileShell` (tab bar + FAB + sheets), `MobileTabBar` (Journal · Notes · Search · Tasks · Settings), `MobileSheetHost`, `SyncDebug` | Live |
| On-device store schema | `docs/schema/mobile-store.sql` — canonical, column-for-column mirror of the desktop models + sync bookkeeping (outbox, tombstones, merge markers) + FTS5 trigger contract | Refreshed (Phase A): events/tasks/enrichment tables in, stale `reminders` out |

**Still missing:** the events/tasks/notes/media routes on the mobile router
and their commands (pull is ready, most phone-side commands are not — Phase
C); the Android toolchain leg — `tauri android init`, first APK on a real
device, camera/mic proof (Phase B4); no Android CI/release pipeline; every
PRD v1 non-goal (AI, OCR, TTS, backup, export) unscheduled — that is Phase H.
The `mobile/` workspace itself now exists (Phase B): the pure Rust core
(store + 17 commands, host-tested) and the typed Tauri shell.

## 2. Scope strategy — how "as much feature as possible" is honored

- **Non-goals become phases.** PRD N1–N4 (no AI, no OCR, no TTS, no
  cloud-backup management in v1) were launch-scope cuts. Under this plan they
  are Phase H items with concrete Android designs, sequenced by user value.
- **Retain through the desktop, not by cutting.** AI runs on the desktop's
  Ollama behind new enveloped `/sync/ai` proxy endpoints; photos pushed from
  the phone get OCR'd on arrival (`POST /sync/media/push`, Phase A) and the
  text rides the response so the phone can embed it; embeddings are computed
  by the desktop and pulled like any other data. Nothing leaves the
  two-machine E2E boundary, so FR-29 (zero third-party egress) holds.
- **Write path is sacred.** Local writes never wait on the network (PRD
  §2.3.1); sync is background-only, visible in a Sync activity screen, never
  a blocking spinner.
- **Parity accounting.** Target: ~75% of the desktop surface by beta, ~90% at
  the end of Phase H. §4 has the full matrix; §11 lists what is honestly not
  retained.

## 3. Architecture — settled (Option D)

The PRD already chose Option D (mobile-native store + E2E-encrypted sync)
over a thin client (A), Chaquopy (B), and the Rust-core-everywhere rewrite
(C, explicitly deferred in PRD §5.3). This plan does not reopen that decision
— the in-tree groundwork (router contract, schema, protocol) is all
Option-D-shaped. Capacitor stays the documented fallback if Tauri v2 mobile
blocks us (PRD §12): the store adapter keeps a shell swap survivable.

```
┌─────────────────── Android phone ───────────────────┐        ┌────────── Desktop (today) ──────────┐
│ Tauri v2 shell                                      │        │ Tauri v2 shell                      │
│  └─ Vue SPA (shared codebase, mobile profile)       │        │  └─ Vue SPA (existing)              │
│     │ invoke() — no HTTP server                     │        └─────────────────────────────────────┘
│     ▼                                               │  pull + push                         │
│  Rust core: commands = api/mobile/router.ts         │  ◄──── E2E envelope ─────────────────► │
│     ▼                                               │  (AES-256-GCM, key from pairing)      │
│  SQLite store (docs/schema/mobile-store.sql)        │        │ FastAPI backend 127.0.0.1:18765     │
│    WAL · FTS5 · AES-256-GCM · outbox                │        │  └─ Sync listener /api/v1/sync/*     │
│  Android platform: alarms · photo picker ·          │        │     (LAN / Tailscale only)           │
│    biometric · mic (foreground service)             │        │  Ollama · Tesseract · Edge TTS      │
└─────────────────────────────────────────────────────┘        └─────────────────────────────────────┘
```

Key properties:

- **One SPA, three runtimes** (`web` / `desktop` / `mobile` in
  `utils/runtime.ts`). Mobile is not a fork: same routes, same Pinia stores;
  the transport swaps HTTP for `invoke()`.
- **The route table is the contract.** `api/mobile/router.ts` maps REST
  shapes to command names and 404s anything mobile doesn't serve — that 404
  is the capability gate. The Rust command surface must implement exactly
  this table (see §8 testing).
- **One schema source.** `docs/schema/mobile-store.sql` is `include_str!`-ed
  into `mobile/src-tauri/src/store/schema.rs`; migration policy mirrors the
  desktop's inline add-only `_migrate_schema` (a `user_version` counter, per
  PRD §12 schema-drift mitigation).
- **Rust owns storage, crypto, sync, notifications.** Crates: `rusqlite`
  (bundled SQLite, FTS5 — verify `SQLITE_ENABLE_FTS5` in the bundled build is
  spike exit B2), `aes-gcm` + `scrypt` + `hkdf` + `sha2` (same parameters as
  the Python side), `spake2` optional / PBKDF2 pairing first, `tokio` +
  `reqwest` for the sync client, `image` for thumbnails.
- **Desktop stays the source of truth** for v1 (PRD N5: one phone ↔ one
  desktop). The phone is a full peer for reads/writes, and a second class of
  citizen only for schema authority.

## 4. Feature parity matrix

Phase letters: A desktop sync completion · B spike · C on-device core · D
media/capture · E sync · F calendar/tasks/notifications · G beta · H parity
track. "Out" = not retained on Android (see §11).

| Domain | Desktop feature | On Android | Phase |
|---|---|---|---|
| **Journal** | Entry CRUD, calendar + timeline, mood, templates, pin | Full: `entries_*` commands (14 routes already mapped) | C |
| | Markdown editor, autosave, undo/redo, draft recovery | SPA editor + mobile keyboard toolbar; `drafts_get/save` | C |
| | Body limit 1,000,000 chars; PATCH null-clears semantics | Port both into the command layer | C |
| | Merge same-day entries, on-this-day, stats dashboard | `entries_merge`, `entries_on_this_day`, `entries_stats` | C |
| | Geotags (lat/lng/location_name) | Store parity **plus new**: attach GPS on capture (opt-in, off by default) | C/D |
| | Scribble pad | Works as-is (localStorage) — requires WebView data persistence enabled in the shell | C |
| **Media** | Photo/video attachments + inline embed | Android Photo Picker (no permission) + capture intents → `media_upload` bytes via `files.ts` | D |
| | Voice memos | In-app recorder: foreground service (mic type) + MediaRecorder AAC → `recordings_upload` | D |
| | Video notes | Same path as entry media | D |
| | `/thumb` + lazy full media (OOM discipline) | Rust-generated WebP thumbs + `media://` streaming; thumbnails by default | D |
| | 25 MiB per-file cap | CHECK constraint already in `mobile-store.sql` | D |
| | Recording denoise (numpy) | **Out** — desktop post-processing only | — |
| **Notes** | Folders, tabbed pages, tags-in-text, `#` autocomplete | Full read **and** write (PRD had edit at P1; promoted) | C |
| | Tree move with acyclic guard | "Move to…" sheet + long-press drag; client-side cycle rejection | C |
| | Web clipper (SSRF-hardened fetch) | Share-sheet URL/text capture (G); full readability fetch in Rust (H) | G/H |
| | Screen snip (`Ctrl+Shift+S`) | **Out** — inherently desktop | — |
| **Search** | Hybrid FTS + semantic, unified palette | FTS5 mirrors with the same trigger contract; `search_all` | C |
| | Semantic vector search | Desktop-computed embeddings pulled to the phone (labeled "via desktop"); on-device ONNX MiniLM later | H4 |
| **Calendar** | Events CRUD, recurrence, colours, agenda | Port `EventService.expand_occurrences` to Rust; **sync: Phase A (done)** | F |
| | Event notifications + 24h catch-up | AlarmManager exact + WorkManager fallback + boot re-arm | F |
| | ICS import/export | Import via SAF file picker; export via share intent | F/G |
| **Tasks** | Tree, Kanban, fractional reorder, priority/progress/due | Port `TaskService` semantics; **sync: Phase A (done)** | F |
| | Polymorphic links to entries/notes | Resolve through synced `remote_id` mapping | F |
| **Tags** | Tag tree CRUD, chip editor, tracker tags | Full (`tags_*` + junction sync) | C/E |
| **Trash** | Soft delete, restore, purge, 30-day sweep | Full parity; sweep via daily WorkManager job | C/G |
| **Encryption** | Per-item AES-256-GCM (scrypt N=2¹⁵, `v2:` payload) | Read/decrypt parity from day one of sync; on-phone encrypt UI + recovery-kit adaptation | E / H5 |
| | Media encryption (LLM1 chunked codec) | Media key via `GET /sync/secret/media` (D2); decrypt-on-read | E |
| | App lock | Biometric + passcode (`applock_*` commands already routed) | G |
| **AI** | Tools (grammar, rewrite, summarize, translate, title, …) | Run on the desktop's Ollama through enveloped `/sync/ai` proxy endpoints — zero third-party egress | H2 |
| | Enrichment (summary, sentiment, prompts, tag pills) | Desktop-side on sync; **sync rows: Phase A (done)** | A/H2 |
| | Cloud AI provider (opt-in) | Opt-in on mobile later, with the egress-report warning pattern | H11 |
| **Read-aloud** | Edge TTS + voice/rate/pitch controls | Android TTS engine (offline) with the same controls; Edge TTS as network opt-in | H1 / H11 |
| **OCR** | Tesseract, `eng`/`tam`, auto-OCR on upload | **Desktop OCRs phone-pushed photos (Phase A, done)**; on-device Tesseract4Android `eng`+`tam` (§10) | A / H3 |
| **Backup** | Local + Drive/OneDrive/Dropbox/Box/WebDAV | Phone data reaches every desktop backup via sync; direct-from-phone cloud backup deferred | E |
| | Backup-to-folder | Rust `tar.gz` writer with the same verify-before-restore contract | H6 |
| **Import/Export** | Diarium/Day One/Daylio/MD/JSON/native in; MD/HTML/PDF/`.diary`/Obsidian out | **Desktop-only by design** (FR-35); single-item share (Markdown) + print-to-PDF | H7 |
| **Settings** | Appearance, data, privacy/egress report, devices | Appearance (C/G); storage meter + wipe-device + network-log (G); **devices panel: Phase A (done)** | A/C/E/G |
| | What's New from `CHANGELOG.md` | Bundled the same way | G |
| **New capabilities mobile adds** | — | Share-sheet capture target, camera capture, GPS attach, biometric lock, home-screen widget | G/H10 |

## 5. Workstreams

Durations assume one developer at ~10 h/week (the PRD's solo-owner model);
full-time roughly halves them. Sequencing: A → B → C is the critical path; D
runs parallel with E after C; F after E; G after E+F.

### Phase A — Desktop sync completion · **DONE (2026-12-04)** · 1–2 wks

- [x] **A1** `events`, `tasks`, `entry_events`, `entry_prompts`,
  `entry_sentiments` joined `_SYNC_TABLES`; uuid/updated_at columns + keyset
  indexes + backfills in `core/database.py` (schema v8); tombstone triggers
  for all five (events/tasks on the purge paths, enrichment tables on entry
  CASCADE). Tests: `tests/test_sync_new_entities.py` (pull paging, bootstrap
  counts, legacy-DB healing) + tombstone regressions in
  `tests/integration/test_sync_tombstone_triggers.py`.
- [x] **A2** Desktop **Settings → Data → Devices** panel: pairing code with
  a live 5-minute countdown + new-device polling, device list, revoke with
  confirmation, "Allow device sync" listener toggle
  (`frontend/src/api/sync.ts`, `DevicesPanel.vue`).
- [x] **A3** `docs/schema/mobile-store.sql` refreshed: stale `reminders`
  dropped; `events`/`tasks`/`entry_events`/`entry_prompts`/
  `entry_sentiments` added with the keyset indexes.
- [x] **A4** `docs/design/sync-protocol.md` entity list updated;
  `AGENTS.md` gained the registry-driven sync-entity conventions.
- [x] **A5** `POST /sync/media/push`: chunked, resumable, sha256-verified
  phone→desktop media through the ordinary `MediaService.upload` pipeline
  (validation, WebP conversion, per-entry encryption) + arrival OCR whose
  text rides the finalize response (`tests/test_sync_media_push.py`).

### Phase B — M0 spike · In progress (B2/B3 proven on host; B4 needs the toolchain + a phone) · 2–3 wks

Exit criteria = PRD M0: *a demo entry with a photo can be created, killed,
relaunched, and read on a real Android phone.* The core risks are retired on
the host — what remains is the Android toolchain + device leg (B4).

- [x] **B1** `mobile/` scaffolded: cargo workspace (`src-tauri/core` — the
  pure store+commands — plus the Tauri shell crate with one typed
  `#[tauri::command]` wrapper per router route), `route-manifest.json`,
  Makefile, README, `mobile/scripts/build-frontend.sh` stamping
  `VITE_APP_PLATFORM=mobile` (verified: the stamp provably changes the built
  bundle and vite's mobile target es2020/chrome90 applies). *Dev APK on a
  real device lands with B4.*
- [x] **B2** **FTS5 confirmed in rusqlite's bundled SQLite**: the canonical
  schema (virtual tables + the full trigger contract) applies, and the
  triggers keep the index in step through insert/soft-delete/restore —
  `mobile/src-tauri/core/tests/roundtrip.rs`. The §12 risk is retired. The
  core also caught and fixed a real drift: `mobile-store.sql` lacked the
  desktop's `entries.word_count` — plus a subtler one: the phone's bundled
  SQLite needs the FTS5 `'delete'`-command form in the UPDATE trigger
  (delete-by-rowid on a content-changed row returns SQLITE_CORRUPT), the
  exact opposite of the desktop's pysqlite3 constraint — the canonical
  schema now carries the phone's form, with the divergence documented.
- [x] **B3** **The SPA↔Rust contract round-trips**: 17 commands (the full
  entries surface + drafts + system integrity) return the desktop FastAPI
  response shapes verbatim — `EntryResponse`/`EntryListItem`/
  `TrashItemResponse`/`CalendarEntryResponse`/`JournalStatsResponse` — with
  PATCH null-vs-absent semantics, the 1M body cap, `{status, detail}` wire
  errors, and bm25-ranked FTS search with the sanitize rule. The route
  manifest is contract-tested in both directions (the vitest side lands
  with Phase C's route-table extension).
- [ ] **B4** Android toolchain + device: `tauri android init` + `tauri icon`
  (exact steps in mobile/README.md), first APK on a real phone,
  camera/photo-picker + mic proof (intents first), APK size and cold-start
  measured (PRD target: < 2 s cold start). The shell's typed wrappers
  compile only at this point — they forward to `core::dispatch` one-to-one,
  the code path the tests already exercise.
- [x] **B5** Decision checkpoint: **no blocker found** — FTS5, schema,
  migrations and the SPA↔Rust contract are verified on the host. The
  Capacitor fallback (PRD §12) stays unused; Tauri v2 remains the shell.
### Phase C — On-device core · Not started · 4–6 wks

PRD M1: the app is genuinely usable offline. No sync yet.

- [ ] **C1** Rust store layer: schema, migrations, WAL pragmas (mirror
  `core/database.py`: WAL, FK, busy_timeout), connection pool, transaction
  discipline.
- [ ] **C2** Command surface for: entries (CRUD/trash/restore/purge/merge/
  search/calendar/on-this-day/stats), tags (tree), templates, notes
  (folders/notes/pages CRUD + pin), drafts, `search_all` (FTS),
  `system_integrity`, events/tasks/notes/media routes added to
  `api/mobile/router.ts`. The route table is the checklist; every command
  returns the FastAPI response shape verbatim.
- [ ] **C3** Port the desktop service semantics that tests pin down: PATCH
  null-vs-absent, soft-delete/restore, trash sweep rules, note-folder cycle
  guard, hashtag extraction (`hashtag.py` → Rust) for tags-in-text.
- [ ] **C4** MobileShell screens against real data: timeline, entry editor
  (keyboard toolbar), notes, search palette, settings stub.
- [ ] **C5** Outbox discipline from day one: every mutation enqueues a
  `sync_outbox` op (schema already has it) so Phase E never retrofits.

### Phase D — Media & capture · Not started · 3–4 wks (parallel with E)

- [ ] **D1** `media://` streaming protocol + Rust thumbnailer (WebP) with
  the encrypted `.webp.llm1` cache pattern; `loading=lazy decoding=async`
  discipline (the desktop's OOM history applies double on mobile).
- [ ] **D2** Photo picker / camera / video capture intents →
  `media_upload`/`notes_media_upload`/`recordings_upload` (bytes path via
  `files.ts`); 25 MiB cap enforced client-side with a clear error.
  *2026-12-07: photos/files done — `media_upload` / `notes_media_upload`
  store on the phone (`media_files` status `upload`→`local`) and push via
  `/sync/media/push` (entry_uuid or note_uuid); bodies embed the portable
  `/api/v1/media/u/<uuid>/file`. `recordings_upload` still open.*
- [ ] **D3** Voice recording: foreground service
  (`foregroundServiceType="microphone"`), MediaRecorder AAC/m4a, survives
  screen lock.
- [ ] **D4** Storage layout mirroring the desktop
  (`media/<type>/<uuid>.<ext>`), file-unlink-only-after-commit rule.

### Phase E — Sync alpha · Engine shipped (2026-12-04) · 4–6 wks

PRD M2, against the already-live desktop endpoints. Exit: kill-and-resume
sync of a 500-entry / 1 GB-media journal with zero loss or duplication.

The engine lives in `mobile/src-tauri/core/src/sync/` (crypto / transport /
apply / push / media), exercised end to end against a fake desktop that
implements the real endpoint contract in `tests/sync_roundtrip.rs` — pairing,
bootstrap, keyset pull, outbox drain, conflicts, tombstones, E7 decryption,
with every crypto primitive pinned against Python-generated vectors.

- [x] **E1** Pairing: PBKDF2 600k path (matches
  `sync_service.derive_pairing_secret`), manual code (QR lands with the
  camera work in Phase D); session open with counter/replay protection;
  rate-limit respected (failed pairs surface the desktop's 401/429).
- [x] **E2** Bootstrap (manifest → per-entity pages, one transaction per
  entity), then keyset pull with the `<ts>|<key>` cursor; idempotent apply
  by uuid (LWW skip on re-delivery — tested).
- [x] **E3** Push: outbox drain with field-group LWW, merge markers written
  locally, `id_map` adoption for create-wins. Every entries/notes mutation
  enqueues its op inside the same transaction (C5, honored).
- [x] **E4** Media transfer (pull side): manifest reconcile + lazy file
  pull under a byte budget (`sync_media_sync_files`), size-verified, layout
  mirrored; phone→desktop media push rides Phase D's capture flows (the
  desktop endpoint is live). Encrypted desktop staging stays the Phase D
  follow-up noted below.
- [ ] **E5** Sync triggers: manual "Sync now" + pair-time sync shipped;
  app-start + foreground-transition triggers and WorkManager background
  drain land with the Kotlin notification work (Phase F shares the
  plumbing).
- [x] **E6** Sync activity UI + conflict resolution screen (merge markers):
  the Settings Sync panel (pair form, status card, activity log,
  keep-local/keep-phone markers, media budget). Tauri events
  `sync://progress` / `sync://conflict` are deferred with E5 — the panel
  refreshes per cycle today.
- [x] **E7** Encrypted-item read parity: `entries_decrypt` / `notes_decrypt`
  (scrypt v2 + legacy PBKDF2 KDFs, AES-GCM tokens — vector-pinned against
  the desktop's Python; persisted in place like the desktop).
  AES-GCM decrypt in Rust; LLM1 media decrypt via the pulled media key.

### Phase F — Calendar, tasks, notifications · Commands + push + Calendar tab shipped (2026-12-04) · 3–4 wks

The PRD's M3 said "reminders"; the product moved to events/tasks — this
phase is their mobile debut (pull coverage landed in Phase A).

- [x] **F1** `events_*` commands + recurrence expansion ported to
  Rust (daily/weekly/monthly/yearly, interval, weekdays, until) with the
  desktop's unit tests mirrored (`tests/events_recurrence.rs`), plus the
  **desktop-side push extension**: `_FIELD_GROUPS` for events/tasks with
  uuid-based FK resolution (`parent_uuid`, polymorphic
  `linked_entity_uuid`), service-managed `completed_at` on status pushes,
  and datetime coercion — phone-side edits (tasks + events, including
  drag-drop reorders) now reach the desktop. Every tasks/events mutation
  enqueues its outbox op inside the same transaction.
- [x] **F2** Calendar: the Journal tab IS the shared CalendarGrid view
  (the desktop's own pairing — Sidebar labels view 'calendar' "Journal")
  over the on-device entries/events commands; the timeline list view is
  desktop-only (`/timeline` redirects to `/calendar` on mobile). The
  brief sixth-tab form was folded back into the Journal tab at the
  owner's direction (2026-12-05).
- [x] **F3** Tasks tree + Kanban: shipped with Phase C's commands + this
  phase's push coverage (the Tasks tab has been live since Phase C).
- [x] **F4** Notifications: tauri-plugin-notification (AlarmManager-backed
  scheduling with allow-while-idle, POST_NOTIFICATIONS +
  SCHEDULE_EXACT_ALARM permissions), driven by `events_notify_plan` from
  the store — catch-up fires the 24 h grace window's missed reminders and
  stamps `notified_at` so they never re-fire; schedules re-arm on every
  app start (the store is the source of truth, the desktop's boot-re-arm
  contract at app level). A WorkManager background drain (without the app
  running) remains follow-up work.
- [x] **F5** Deep links: the `lifelogr://event/{uuid}` intent filter.
  ICS import via SAF remains follow-up (needs the Phase D file picker).

### Phase G — Beta hardening & sideload release · Core shipped (2026-12-04) · 2–3 wks

PRD M4. Exit: two weeks of daily-driver use by the owner, zero data loss,
crash-free sessions ≥ 99% (local logs only).

- [x] **G1** App lock: the passcode gate (scrypt-hashed verification token
  on-device; the LockGate covers the shell on launch). Biometric unlock
  and auto-lock-on-background timers are follow-ups.
- [ ] **G2** Share-sheet target (text + images → composer), app shortcuts.
- [x] **G3** Storage meter (the Security panel's media line) +
  wipe-this-device (erases the store + pairing, keeps the app lock; the
  desktop's copy restores via re-pair). The 90-day retention toggle rides
  the Phase D media work.
- [x] **G4** The network audit surface is the Sync panel's activity log —
  every pull/push/media request the engine makes is logged with entity and
  counts; the phone talks to exactly one host (the paired desktop).
- [x] **G5** Signed APK per phase (the keystore flow in mobile/README);
  the GitHub Releases upload rides the tag-triggered build.yml.
- [x] **G6** Docs: mobile README sections (sync engine, events/tasks push,
  conventions) + this plan's phase progress. The `docs/manual/` mobile
  section lands with the F4/G polish pass.

### Phase H — Parity track (post-beta, ranked) · H5 shipped (2026-12-04) · 1–3 wks each

| # | Feature | Approach |
|---|---|---|
| H1 | Read-aloud | Android TTS engine (offline): voice/rate/pitch controls, same player UI |
| H2 | AI assistant | Enveloped `/sync/ai` proxy endpoints on the desktop; the phone's AI drawer + `aiToolRegistry` hit the desktop's Ollama; enrichment flows back through sync (rows already synced, Phase A) — decided §10 |
| H3 | On-device OCR | Tesseract4Android `eng`+`tam` (decided §10 — engine + language parity with the desktop); OCR block insertion + FTS indexing parity |
| H4 | Semantic search | Desktop-computed embeddings pulled to the phone (hybrid RRF client-side, labeled "via desktop"); on-device ONNX Runtime Mobile + quantized MiniLM as the follow-up |
| H5 | On-phone encryption | **Shipped (2026-12-04):** entries/notes encrypt+decrypt+status + the free-text selection tools — the desktop's exact at-rest contract (scrypt v2 + AES-GCM tokens), wired through the SPA's existing encryption UI. Schema v3 fixed the FTS decrypt triggers (the encrypt trigger already removed the row; delete-by-rowid on a missing row is this build's SQLITE_CORRUPT case). Media LLM1 write path + the mobile recovery kit remain follow-ups. |
| H6 | Backup-to-folder | Rust tar.gz writer + `verify_archive`-style pre-restore validation, SAF destination |
| H7 | Single-item export | Share intent: Markdown text; print-to-PDF via Android print framework |
| H8 | Weather | Opt-in, desktop-side at sync time (keeps the phone zero-egress) |
| H9 | Voice transcription | whisper.cpp on-device for voice memos (PRD open question 3) |
| H10 | Widgets + lock-screen capture | Kotlin (Glance/RemoteViews) module in the Tauri project |
| H11 | Edge TTS + cloud AI | Network opt-ins with the egress-report warning pattern |
| H12 | Play Store | Internal testing → closed → production; data-safety form (no collection, no third-party SDKs) |

## 6. Android platform notes (the gotchas that shape the work)

- **Doze & exact alarms:** exact alarms need `SCHEDULE_EXACT_ALARM` (user
  grant) or the calendar-app `USE_EXACT_ALARM` declaration for Play;
  WorkManager is the inexact fallback. Re-arm everything from the store on
  `BOOT_COMPLETED` and on app start — never trust in-memory state.
- **Background sync:** WorkManager with `NetworkType.UNMETERED` (+ optional
  charging); expedited one-shot on foreground transitions. No sync foreground
  service — battery.
- **Voice capture:** the only foreground service (`microphone` type),
  started on record, stopped on finish, with the persistent notification
  Android requires.
- **Media picking:** the Android Photo Picker needs no storage permission;
  avoid `READ_EXTERNAL_STORAGE` entirely. Camera via intents before plugins.
- **WebView:** Android System WebView (Chromium) auto-updates — better engine
  consistency than the desktop's WebKitGTK. `MobileShell` already handles
  the `100dvh` fallback. Enable WebView data persistence (localStorage for
  the scribble pad). Keyboard resize behavior (`adjustResize`) needs shell
  config; test the editor toolbar over the IME.
- **LAN cleartext:** the sync envelope is the privacy boundary, so LAN HTTP
  is acceptable to the protocol — but Android blocks cleartext by default;
  add a network security config permitting cleartext, and document Tailscale
  (encrypted L3, no config conflict). Play-review point: the phone is a
  *client* to the user's own machine, no relay.
- **Key material:** device `SECRET_KEY` equivalent generated in the Android
  Keystore (StrongBox where available) for the v2 HKDF credential scheme;
  per-item passphrase encryption is keystore-independent (same as desktop)
  so ciphertext interoperates.
- **Storage:** app-private `filesDir` only; no `MANAGE_EXTERNAL_STORAGE`;
  SAF for any user-chosen folder. Thumbs in `cacheDir`.
- **SDK levels:** minSdk 26, targetSdk current-major. Photo picker and
  modern alarm APIs degrade gracefully below 33.
- **App size:** expect 35–60 MB APK (Tauri + Rust + bundled SQLite). ML
  weights (OCR/embeddings/transcription) are Phase H and opt-in downloads,
  never baked into the base APK.

## 7. Security & privacy model on Android

Same crypto, shared proof: scrypt (N=2¹⁵, r=8, p=1) + AES-256-GCM `v2:`
payloads, the LLM1 media codec, and the sync envelope all get **golden test
vectors shared between the pytest suite and the Rust crate** (the sync
protocol doc already mandates this; the pairing + envelope vectors live in
`tests/test_sync_service.py`).

- App lock + auto-lock; biometric via BiometricPrompt.
- FR-29 zero-egress default; the network log screen (G4) makes it auditable;
  Play data-safety: *collects nothing*.
- Media key caveat from the sync doc: a revoked phone retains the media key;
  app lock + sandbox are the post-revocation controls; rotation is future
  work.
- Data-at-rest: app sandbox + Keystore; Android device backups include app
  data only if the user opts in — document that, and recommend against it
  unless encrypted.

## 8. Testing strategy

- **Contract tests (the router is law):** `router.test.ts` already pins
  every REST path ↔ command name on the TS side; add a Rust-side test that
  walks the same route manifest (a JSON list both suites load) so a
  missing/renamed command fails CI on either side.
- **Schema drift check in CI:** compare `docs/schema/mobile-store.sql`
  table/column sets against the desktop ORM models — the PRD's "never a
  second source of truth" rule, mechanically enforced.
- **Crypto golden vectors:** pairing derivation, envelope seal/open (incl.
  replay rejection), scrypt `v2:` round-trip, LLM1 chunk decode — one
  fixture file, two test suites.
- **Sync adversarial matrix:** sync-protocol §6 verbatim (kill-mid-pull,
  conflict matrix per entity, chunk resume, 500-entry/1 GB soak).
- **Service-semantics ports:** trash rules, cycle guard, fractional reorder
  math, recurrence expansion, FTS trigger states — mirror the desktop's unit
  tests one-for-one in Rust.
- **UI:** existing vitest suites run unchanged; Playwright with a mobile
  viewport emulation for the shell; on-device smoke via ADB on a CI emulator
  (nightly, not per-PR).

## 9. Build, CI & release

```
mobile/
├── src-tauri/           # Rust: commands/ store/ sync/ crypto/ notify/
│   ├── Cargo.toml       # rusqlite(bundled, FTS5), aes-gcm, scrypt, tokio, reqwest
│   └── tauri.conf.json  # Android config, version (7th bump source)
├── scripts/build-frontend.sh   # VITE_APP_PLATFORM=mobile (referenced by runtime.ts)
├── Makefile             # build-frontend / build-apk / run
└── README.md
```

- **Versioning:** `make bump` + `scripts/check_version.py` grow from 5 to 7
  sources (add `mobile/src-tauri/Cargo.toml`, `mobile/src-tauri/tauri.conf.json`).
- **`ci.yml`:** new `mobile` job — `cargo fmt`/`clippy`/`test`, the
  route-manifest contract test, the schema-drift check; the `rust-shell` job
  extends to check the mobile crate.
- **`build.yml`:** new `android` job — JDK 17 + Android SDK/NDK,
  `aarch64-linux-android` target, `tauri android build` → signed APK
  (keystore in GitHub secrets, never committed), attached to the GitHub
  Release with checksums like the Linux artifacts. AAB only when Play (H12)
  starts.
- **Signing:** one keystore, backed up outside the repo; document key-loss
  recovery (new key = new signing identity; sideload users must reinstall).
- **Repo hygiene:** `mobile/` follows the existing AGENTS.md conventions
  (conventional commits, no AI co-author trailers, feature branches — `main`
  is protected).

## 10. Decisions — settled 2026-12-04 (all recommendations accepted)

The options and default columns stay as the audit trail; the accepted
recommendation in each row is the recorded decision.

| # | Decision | Options | Recommendation | Default if unanswered |
|---|---|---|---|---|
| 1 | **AI on Android** | (a) desktop-proxy over the encrypted sync channel (b) opt-in cloud provider (c) keep PRD N1 (none) | **(a)** — keeps the assistant without any third-party egress; the AI drawer and tool registry already exist in the SPA | (a) |
| 2 | **OCR engine** | (a) Tesseract4Android `eng`+`tam` (engine parity, heavier) (b) ML Kit (fast, light, no Tamil) (c) desktop-only OCR | **(a)** — Tamil parity matters (the desktop whitelists `tam`), and results stay consistent across devices | (a) |
| 3 | **Calendar surface** | (a) sixth bottom tab (Calendar) (b) agenda inside the Journal tab | **(a)** — the tab bar has room; a hidden calendar hurts event discovery | (a) |
| 4 | **Distribution** | (a) GitHub Releases APK → Play internal → production (b) Play-first | **(a)** — matches the existing release flow and PRD §6.2; no review gate for early betas | (a) |
| 5 | **Semantic search timing** | (a) desktop-computed embeddings synced at H4, on-device model later (b) on-device only (c) FTS-only | **(a)** — no model download, no phone CPU cost, privacy preserved; on-device is a later upgrade not a rewrite | (a) |

## 11. Honestly not retained on Android

- **Screen-snipping** — a desktop compositor capability; the mobile
  counterpart is camera capture → OCR.
- **Bulk importers/exporters** (Diarium, Day One, Daylio, MD/JSON/native
  archive in; MD/HTML/PDF/`.diary`/Obsidian out) — desktop-only by design
  (FR-35); the phone's data reaches those flows through sync. Single-item
  share/print lands at H7.
- **Recording denoise** — the numpy path is desktop post-processing.
- **Update checker** — hits github.com, forbidden by FR-29; updates arrive
  via sideload or Play.
- **Jobs polling UI** — long operations (import/backup) are desktop flows;
  the phone shows sync progress via events instead.
- **Multi-desktop / multi-phone topologies** — N5 holds through v1.
- **iOS** — separate effort (PRD M5); this plan is Android, but every choice
  here (Rust core, one SPA, E2E sync) is deliberately iOS-portable.

## 12. Risks

| Risk | L | I | Mitigation |
|---|---|---|---|
| Tauri v2 mobile immaturity (plugins, webview quirks) | M | H | Phase B gates everything; Capacitor fallback is cheap *because* of the store adapter (PRD §12); platform work prefers Android intents over plugins |
| Bundled SQLite lacks FTS5 in the rusqlite build | M | H | B2 is an explicit spike exit; worst case compile the amalgamation with `SQLITE_ENABLE_FTS5` ourselves |
| Sync loses/corrupts journal text | L | **Critical** | Field-group LWW + merge markers, never silent overwrites; the §6 adversarial matrix is an M2 exit criterion; golden vectors |
| Schema drift (desktop ORM vs mobile-store.sql) | M | H | Single SQL source + CI drift check (§8); migrations added in the same PR on both sides |
| Exact-alarm Play policy rejection | M | M | `USE_EXACT_ALARM` declaration for calendar-class apps; WorkManager fallback ships regardless; sideload distribution unaffected |
| Media bloat / OOM on low-end phones | M | M | Thumbnail-first, retention default, decode discipline; the desktop already fixed this class of bug once (`/thumb` rewrite) |
| Cleartext LAN flagged at Play review | L | M | Phone is a client, no relay, E2E payload crypto documented; Tailscale guidance |
| Keystore loss bricks encrypted credentials | M | M | Mobile recovery kit (H5); the desktop already has the probe-decrypt import pattern |
| Scope creep into the Rust-core rewrite mid-stream | M | H | PRD §5.3 defers it; `/sync/*` is the boundary — do not grow phone-side business logic beyond the store contract |

## 13. What "done" means

- **Beta (end of G):** the owner's daily capture works on a real phone —
  entry with photo and voice in ≤ 2 taps, offline search, trash, event
  notifications with the app killed, two weeks crash-free, and the
  production desktop journal (the `com.lifelogr.desktop` data dir)
  round-trips media byte-identically through sync.
- **Parity (end of H):** every row in §4 is either shipped, marked **Out**,
  or consciously parked with a phase number — nothing silently missing.
