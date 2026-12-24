# LifeSuvadi Sync Protocol (v1 draft)

Status: v1 implemented desktop-side (PBKDF2-fallback pairing, as approved) ·
2026-11-20 · PRD M2 contract (`docs/plans/PRD-mobile.md` §7.5–7.6). Phase A
(2026-12-04) extended the pull set to Calendar events, tasks and the
enrichment mirrors, and implemented `POST /sync/media/push` (phone →
desktop media with arrival OCR) — see `docs/plans/2026-12-04-android-plan.md`.

One phone paired to one desktop (PRD N5). Transport: LAN (or Tailscale) HTTP
to a second desktop listener bound to the LAN IP, gated behind a Settings
toggle ("Allow device sync", default **off**). Every session-scoped request is
end-to-end encrypted — TLS is defense-in-depth, not the privacy boundary
(FR-24). Any future relay inherits this envelope unchanged.

## 1. Trust chain

```
pairing secret (QR / 6-digit code, user-typed, never stored plaintext)
   │ SPAKE2 (pyspake2 on desktop ↔ spake2 crate on phone)
   ▼
pairing verifier (desktop stores; the secret itself is kept on the phone)
   │ HKDF-SHA256(ikm=pairing secret, salt=client‖server nonce, info="lifelogr-sync-session-v1")
   ▼
session key → AES-256-GCM envelope for every request/response body
```

* **Pairing**: SPAKE2 over the QR payload / short code so the secret never
  crosses the wire (FR-23). Desktop rate-limits pairing attempts (5/hour).
  The pairing window's server state stores a verifier of the
  **desktop-generated** code, so a LAN caller that starts its own window
  cannot self-pair with a code of its choosing — the displayed code is the
  only one `pair_confirm` accepts. The code is returned to loopback
  callers only (the desktop settings UI).
  If the Rust↔Python SPAKE2 interop vectors fail, the approved fallback is a
  PBKDF2-HMAC-SHA256 (600k) stretch of the 6-digit code with the same
  rate-limit — weaker than a PAKE, acceptable only on a trusted LAN.
* **Session open** (FR-28 revocation): client proves knowledge of the secret
  via HMAC proof; desktop checks `sync_devices.revoked_at IS NULL` before
  issuing a session. Revocation invalidates immediately (no grace).
* **Media key** (D2): `GET /sync/secret/media` returns the desktop
  `SECRET_KEY` inside the envelope, so per-item media encryption
  (`media_crypto.py` LLM1 codec) works identically on both devices. A revoked
  phone retains this key — app lock + sandbox are the post-revocation
  controls; rotation is future work.

### Envelope

Every session-scoped body (both directions):

```json
{"v": 1, "nonce": "<b64 12B>", "ct": "<b64 AES-256-GCM ciphertext>"}
```

AAD binds `device_id || monotonic counter`; the desktop rejects any counter
not strictly greater than the last seen (replay protection). Shared test
vectors live with the pytest suite and the Rust `sync/` module.

## 2. Identity (D1)

Desktop tables gain an add-only `uuid` migration (backfilled at migration
time); the mobile store carries `uuid` + `remote_id` on every synced entity.
The **uuid is the join key**; integer ids never cross the wire.

## 3. Endpoints (`/api/v1/sync/*`)

| Method + path | Enveloped | Purpose |
|---|---|---|
| `POST /sync/pair/init` | no | `{device_name, pake_msg1_b64}` → `{pairing_id, pake_msg2_b64}` |
| `POST /sync/pair/confirm` | no | `{pairing_id, pake_msg3_b64}` → `{device_id, kdf_confirmation}` |
| `POST /sync/session/open` | no | HMAC proof + nonces → `{session_id, expires_at, server_counter}` |
| `GET /sync/secret/media` | yes | → `{secret_key}` (D2) |
| `GET /sync/changes?cursor=<ts>&entities=…` | yes | delta pull (below) |
| `POST /sync/push` | yes | outbox drain (below) |
| `POST /sync/media/pull` | yes | `{uuid, offset, length}` → chunk + sha256 (1 MiB, resumable) |
| `POST /sync/media/push` | yes | `{uuid, meta, offset, chunk_b64, chunk_sha256}` — `meta` (first chunk) names the parent by `entry_uuid` or `note_uuid` |
| `POST /sync/media/manifest` | yes | `{after_id?, limit?}` → `{items, next_after_id}` — id-keyed pages of `{uuid, storage_path, size, media_type}`; the phone pages until `next_after_id` is null |
| `GET /sync/bootstrap/manifest` | yes | first-sync counts per entity (D9) |
| `GET /sync/bootstrap/{entity}?offset=&limit=` | yes | paginated logical dump |

All non-pairing routes **reject any request without a valid open-session
envelope** — the LAN listener serves nothing else.

### Changes (pull)

```json
{
  "cursor": "<server_now — becomes the phone's next pull cursor>",
  "changes": {
    "entries": [], "tags": [], "entry_tags": [], "note_folders": [],
    "notes": [], "note_pages": [], "note_tags": [], "note_media": [],
    "media": [], "voice_recordings": [], "templates": [],
    "events": [], "tasks": [],
    "entry_events": [], "entry_prompts": [], "entry_sentiments": []
  },
  "tombstones": [{ "entity": "media", "uuid": "…", "deleted_at": "…" }],
  "media_manifest": [{ "uuid": "…", "size": 12345, "sha256": "…", "has_thumb": true }]
}
```

* Cursor = `"<stored updated_at text>|<tiebreaker key[,key…]>"` per entity
  (keyset pagination: pages are ordered by `(updated_at, tiebreaker)` and the
  next page resumes strictly after the last returned row — a plain
  `MAX(updated_at)` cursor provably strands rows whose `updated_at` falls
  between a page's max and the next pull). Junction tables with no single `id`
  column use their natural key as the tiebreaker. Monotonically bumped **only
  after a fully-applied pull** (kill-mid-pull re-pulls the same window;
  application is idempotent by uuid). Bare-timestamp cursors from v1 parse
  leniently as a zero key: the boundary timestamp group is re-pulled once and
  LWW-skipped, never silently skipped.
* Rows include soft-deleted ones (`is_deleted` + `deleted_at`) — trash is the
  tombstone source for entries/notes/folders (FR-21).
* Hard-deleted attachments (media, voice_recordings, tags, entry_tags,
  note_tags, note_media — desktop has no soft delete for these) surface via
  `sync_tombstones`, a table populated by SQL triggers on those deletes plus
  explicit writes in the purge endpoints.

### Push

```json
{
  "changes": [{
    "entity": "entries", "op": "update", "uuid": "…",
    "base_updated_at": "2026-11-20T10:00:00",
    "field_group": "content",          // content|meta|tags|flags
    "edited_at": "2026-11-20 10:05:00", // when the phone made the edit (UTC)
    "data": { "body": "…", "mood": "…" }
  }]
}
```

→ `{"results": [{"uuid": "…", "status": "applied|superseded|conflict|duplicate", "id_map": {…}, "updated_at": "YYYY-MM-DD HH:MM:SS", "merged": true}]}`

`updated_at` (on `applied`) is the desktop row's stamp after the op. The
phone adopts it as the row's `updated_at` and as the `base_updated_at` of
any op for the same row queued behind it; otherwise the phone's next edit
carries its own (older, or skewed) local clock as the base and comes back
as a false conflict. Older desktops omit it; phones then keep their local
stamp. A pull that returns a row no newer than a pending op's base is the
phone's own last-pushed version and must not overwrite the pending edit.

Conflict policy (PRD §5.2):
* Field groups: `content` (body/mood/summary), `meta` (title/entry_date),
  `tags`, `flags` (pin/active).
* Only-desktop-changed → apply push. Only-phone-changed → nothing (pull
  already covered it).
* The desktop keeps a change stamp per field group (`sync_{content,meta,
  flags}_at` on entries/notes, desktop-only, never pulled), set by an ORM
  flush hook on every write (bulk writers stamp by hand). A group the phone
  wins is stamped with the op's `edited_at`, so a retry after a lost answer
  is judged against the phone's own edit, not taken for a newer desktop
  edit. Every write (the hook, and each bulk UPDATE by hand) moves
  `updated_at` and the changed groups' stamps to `max(now, previous
  updated_at + 1s)`, so no save lands at or behind a pull cursor or a
  phone's conflict base, even after a re-stamp ahead of wall time. If the row changed since the op's base:
  * the desktop didn't touch the op's group since the base → the op
    applies;
  * both sides changed the group → **the most recent edit wins**: the op's
    `edited_at` against the group's stamp (second precision, UTC; a tie
    goes to the desktop). Recency relies on both clocks being roughly
    right.
  * Op applied → the result carries `"merged": true`: the desktop row may
    also hold the desktop's edits to other groups, so the phone rolls the
    row's `updated_at` back to the op's base and the next pull re-applies
    the merged row. While later ops for the row are still queued, the
    request rides on the last one's payload (`repull_base`) and runs when
    it drains.
  * Desktop wins → `"status": "superseded"`: the desktop keeps its version;
    the phone drops the op, logs `push-superseded` and re-pulls the same
    way.
  * Either way the desktop re-stamps the row at least one second past its
    previous stamp, and the phone rewinds the entity's pull cursor to the
    op's base when it rolls the row back, so the next pull serves the row.
  * A lock/unlock is two ops, always queued body first, then the
    `is_encrypted` flag. The body is decided by recency against the later of
    the content and flags stamps; the flag follows the body: it applies only
    if the row's body has the matching shape (ciphertext when locking). The
    halves can't split, whatever their edit times or batches. The phone
    also never splits one row's consecutive ops across two pushes (a full
    batch grows to take them), and the desktop applies each push in one
    transaction, so both halves commit together.
* The push takes the database write lock before snapshotting the batch's
  rows, so a desktop save can't slip in between comparison and apply.
* Older phones send no `edited_at`: the desktop wins the group and answers
  `conflict`; the phone keeps its version as a merge marker
  (`merge_markers`), resolvable in Sync activity (FR-22). A phone talking to
  an older desktop gets `conflict` the same way.
* `create` with an existing uuid (a retried create whose answer was lost)
  is applied as an update with the op's base, plus `id_map`. The phone gives
  such a create, and every op queued behind it, its local pre-pull stamp as
  the base once a pull shows the row exists, so a desktop edit made in
  between raises a conflict instead of being overwritten.

### Media transfer (FR-20)

Thumbnail-first: pull fetches thumbs eagerly (tiny, batched), full blobs
lazily on first `media://file/{id}` read on the phone. Chunks are 1 MiB,
each with sha256; resume state lives in the phone's `sync_state`. Phone-side
retention default: keep full media for the last 90 days (PRD §9).

### Bootstrap (D9)

First sync is a **logical JSON dump** (paginated per entity), not the
`backup/export` tar — the mobile schema is not byte-compatible and uuids must
be assigned during import. The phone applies each entity in one transaction,
then records the cursor.

## 4. Desktop-side requirements

* `backend/app/models/sync.py`: `sync_devices`, `sync_tombstones`.
* Add-only migration in `core/database.py:_migrate_schema`: `uuid` columns
  (+ backfill) on entries, tags, entry_tags, note_folders, notes, note_pages,
  note_tags, note_media, media, voice_recordings, templates; plus the
  Phase A additions (2026-12): events, tasks, entry_events, entry_prompts,
  entry_sentiments — Calendar & Tasks parity and the desktop-computed
  enrichment rows the phone displays read-only;
  `created_at`/`updated_at` on every sync-able table (schema v7 added
  `updated_at` + keyset indexes to media, voice_recordings, note_media,
  entry_tags, note_tags and tags — the cursor needs them).
* SQL triggers on hard-delete paths → `sync_tombstones`; purge endpoints
  write tombstones explicitly (media-loss-incident rule: files unlink only
  after commit).
* `routers/sync.py` + `services/sync_service.py`; LAN listener started only
  when the toggle is on, bound to the LAN interface, serving only `/sync/*`.
* Settings → **Sync** (desktop): "Allow device sync" toggle (persisted across
  restarts), pairing code, and the paired-device list with revoke (FR-28).
  `SyncTab.vue` reads listener state from `GET /settings` (`device_sync`) and
  calls `PUT /settings/device-sync` to toggle it. Pairing uses
  `POST /sync/pair/init` from the desktop (loopback ⇒ the 6-digit `code` is
  returned only here); a phone that was told just the code resolves
  `pairing_id`/`salt` via `GET /sync/pair/pending` (never returns the code).
  QR pairing replaces the typed address/code once the phone shell ships.

## 5. Phone-side engine (Rust, D10)

`mobile/src-tauri/src/sync/` owns sessions, pull→apply (per-entity
transaction), outbox drain, media transfer with resume, retry/backoff. Local
writes never wait on the network — the outbox guarantees it (PRD §2.3.1).
Triggers: app start, manual "Sync now", foreground transitions. Emits Tauri
events `sync://progress` / `sync://conflict` for the Sync activity screen.

## 6. Test matrix (M2 exit, PRD §10)

* SPAKE2 (or fallback) interop vectors, envelope codec vectors, replay
  rejection, revocation invalidation.
* Cursor correctness; idempotent re-pull after kill-mid-pull.
* Push conflict matrix: every entity type, edits on both sides
  simultaneously → merge marker visible, zero silent loss.
* Media chunk resume mid-transfer; sha256 mismatch retries.
* Kill-and-resume sync of a 500-entry / 1 GB-media journal: zero loss,
  zero duplication.
