-- LifeLogr mobile store — canonical schema (single source of truth).
--
-- Mirrors the desktop ORM models (backend/app/models/) column-for-column,
-- with three mobile-only additions:
--   * uuid            — mobile-generated identity, the sync join key (D1)
--   * remote_id       — desktop row id once synced (NULL until first pull)
--   * field_groups    — JSON of per-field-group updated_at stamps for LWW (P4)
--
-- Timestamps are TEXT in desktop SQLite format ('YYYY-MM-DD HH:MM:SS') so
-- sync cursors are string-comparable against desktop `updated_at` values.
-- Booleans are 0/1 integers, as SQLAlchemy stores them on SQLite.
--
-- Entity coverage (Phase A, docs/plans/2026-12-04-android-plan.md): the
-- journal+notes core, Calendar events + tasks, and the desktop-computed
-- enrichment mirrors (entry_events/entry_prompts/entry_sentiments) — the
-- same set as backend `_SYNC_TABLES` (services/sync_service.py). Keep this
-- file and that registry in lockstep: CI drift-checks them against each
-- other.
--
-- Included via include_str! from mobile/src-tauri/src/store/schema.rs.
-- Migration policy mirrors the desktop: add-only changes, driven by a
-- user_version counter (store/migrations.rs).

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Journal
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS entries (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT UNIQUE,
    remote_id           INTEGER UNIQUE,
    entry_date          TEXT NOT NULL,             -- 'YYYY-MM-DD'
    title               TEXT,
    body                TEXT NOT NULL,
    summary             TEXT,
    mood                TEXT,
    is_deleted          INTEGER NOT NULL DEFAULT 0,
    deleted_at          TEXT,
    is_encrypted        INTEGER NOT NULL DEFAULT 0,
    encrypted_at        TEXT,
    encryption_salt     TEXT,                      -- base64, 'v2:' prefix = scrypt
    latitude            REAL,
    longitude           REAL,
    location_name       TEXT,
    external_source     TEXT,
    external_id         TEXT,
    external_updated_at TEXT,
    sync_hash           TEXT,
    template_id         INTEGER REFERENCES templates(id) ON DELETE SET NULL,
    -- Denormalized word count (desktop parity: stats SUMs it instead of
    -- loading bodies; NULL marks pre-column rows until a write heals them).
    word_count          INTEGER,
    created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    field_groups        TEXT                       -- JSON {content,meta,tags,flags}
);
CREATE INDEX IF NOT EXISTS ix_entries_deleted_date ON entries(is_deleted, entry_date);
CREATE INDEX IF NOT EXISTS ix_entries_deleted_mood ON entries(is_deleted, mood);
CREATE UNIQUE INDEX IF NOT EXISTS ix_entries_external
    ON entries(external_source, external_id) WHERE external_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Templates (read-mostly mirror; created from desktop via sync)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS templates (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid            TEXT UNIQUE,
    remote_id       INTEGER UNIQUE,
    name            TEXT NOT NULL,
    body            TEXT NOT NULL,
    is_builtin      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- Tags (shared by entries and notes)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tags (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid        TEXT UNIQUE,
    remote_id   INTEGER UNIQUE,
    name        TEXT NOT NULL UNIQUE,
    parent_id   INTEGER REFERENCES tags(id) ON DELETE SET NULL,
    is_tracker  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS entry_tags (
    entry_id       INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    tag_id         INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    tracking_value TEXT,
    uuid           TEXT UNIQUE,
    remote_id      TEXT UNIQUE,                    -- 'entry_id:tag_id' on desktop
    -- Pull-cursor column (desktop parity — the keyset walks
    -- (updated_at, entry_id, tag_id)); junction rows are insert/delete
    -- only, so the onupdate half stays inert.
    updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX IF NOT EXISTS ix_entry_tags_tag_id ON entry_tags(tag_id);
CREATE INDEX IF NOT EXISTS ix_entry_tags_updated ON entry_tags(updated_at, entry_id, tag_id);

-- ---------------------------------------------------------------------------
-- Notes (hierarchical, tabbed pages, tags-in-text convention)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS note_folders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid        TEXT UNIQUE,
    remote_id   INTEGER UNIQUE,
    name        TEXT NOT NULL,
    parent_id   INTEGER REFERENCES note_folders(id) ON DELETE SET NULL,
    color       TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    is_deleted  INTEGER NOT NULL DEFAULT 0,
    deleted_at  TEXT,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    field_groups TEXT
);
CREATE INDEX IF NOT EXISTS ix_note_folders_deleted ON note_folders(is_deleted);

CREATE TABLE IF NOT EXISTS notes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid            TEXT UNIQUE,
    remote_id       INTEGER UNIQUE,
    folder_id       INTEGER REFERENCES note_folders(id) ON DELETE SET NULL,
    parent_note_id  INTEGER REFERENCES notes(id) ON DELETE SET NULL,
    title           TEXT,
    body            TEXT NOT NULL,
    is_pinned       INTEGER NOT NULL DEFAULT 0,
    color           TEXT,
    is_encrypted    INTEGER NOT NULL DEFAULT 0,
    encrypted_at    TEXT,
    encryption_salt TEXT,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    is_deleted      INTEGER NOT NULL DEFAULT 0,
    deleted_at      TEXT,
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    field_groups    TEXT
);
CREATE INDEX IF NOT EXISTS ix_notes_folder_pinned_updated
    ON notes(is_deleted, folder_id, is_pinned, updated_at);
CREATE INDEX IF NOT EXISTS ix_notes_deleted_updated ON notes(is_deleted, updated_at);

CREATE TABLE IF NOT EXISTS note_tags (
    note_id     INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    uuid        TEXT UNIQUE,
    -- Pull-cursor column. On the desktop this exists only via the boot
    -- migration (the ORM mapping cannot declare it — raw-pull table); the
    -- phone store mirrors the table, not the ORM mapping.
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS ix_note_tags_tag_id ON note_tags(tag_id);
CREATE INDEX IF NOT EXISTS ix_note_tags_updated ON note_tags(updated_at, note_id, tag_id);

CREATE TABLE IF NOT EXISTS note_pages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid       TEXT UNIQUE,
    remote_id  INTEGER UNIQUE,
    note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    title      TEXT,
    body       TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    color      TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_note_pages_note_order ON note_pages(note_id, sort_order);

CREATE TABLE IF NOT EXISTS note_media (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid         TEXT UNIQUE,
    remote_id    INTEGER UNIQUE,
    note_id      INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    filename     TEXT NOT NULL,
    media_type   TEXT NOT NULL,
    file_size    INTEGER NOT NULL CHECK (file_size <= 26214400),
    storage_path TEXT NOT NULL,
    caption      TEXT,
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Pull-cursor column (desktop parity — the keyset walks (updated_at, id)).
    updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_note_media_note_id ON note_media(note_id);
CREATE INDEX IF NOT EXISTS ix_note_media_updated ON note_media(updated_at, id);

-- ---------------------------------------------------------------------------
-- Media + voice recordings (entry-scoped, desktop layout parity)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS media (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid         TEXT UNIQUE,
    remote_id    INTEGER UNIQUE,
    entry_id     INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    filename     TEXT NOT NULL,
    media_type   TEXT NOT NULL,
    file_size    INTEGER NOT NULL CHECK (file_size <= 26214400),
    storage_path TEXT NOT NULL,                    -- relative: media/images/<uuid>.<ext>
    caption      TEXT,
    is_inline    INTEGER NOT NULL DEFAULT 0,
    thumb_state  TEXT NOT NULL DEFAULT 'none',     -- none|ready|pending|absent
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Pull-cursor column (desktop parity — the keyset walks (updated_at, id)).
    updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_media_entry_id ON media(entry_id);
CREATE INDEX IF NOT EXISTS ix_media_updated ON media(updated_at, id);

CREATE TABLE IF NOT EXISTS voice_recordings (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid             TEXT UNIQUE,
    remote_id        INTEGER UNIQUE,
    entry_id         INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    media_id         INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    duration_seconds REAL NOT NULL,
    audio_format     TEXT NOT NULL,
    -- Legacy columns kept for desktop parity; inert on mobile (see the
    -- desktop model's comment — add-only migrations can't drop them).
    transcription    TEXT,
    is_transcribed   INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Pull-cursor column (desktop parity — the keyset walks (updated_at, id)).
    updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_voice_recordings_entry_id ON voice_recordings(entry_id);
CREATE INDEX IF NOT EXISTS ix_voice_recordings_media_id ON voice_recordings(media_id);

-- ---------------------------------------------------------------------------
-- Calendar events + tasks (Phase A sync coverage; desktop models:
-- models/event.py, models/task.py). Both are soft-delete trash entities like
-- entries/notes — tombstones only fire on the desktop's purge paths.
-- Phone-side write paths (push field groups) land with the mobile Phase F
-- engine; these tables are pull/bootstrap-ready now.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid        TEXT UNIQUE,
    remote_id   INTEGER UNIQUE,
    title       TEXT NOT NULL,
    description TEXT,
    start_at    TEXT NOT NULL,
    end_at      TEXT,
    all_day     INTEGER NOT NULL DEFAULT 0,
    color       TEXT,
    -- None = one-shot; else daily|weekly|monthly|yearly. interval steps the
    -- unit; weekdays ('0'..'6', 0=Mon, comma-separated) weekly only; until
    -- (inclusive) ends the series. Expansion mirrors EventService.
    recurrence  TEXT,
    interval    INTEGER NOT NULL DEFAULT 1,
    weekdays    TEXT,
    until       TEXT,
    notify_at   TEXT,
    notified_at TEXT,
    is_deleted  INTEGER NOT NULL DEFAULT 0,
    deleted_at  TEXT,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    field_groups TEXT
);
CREATE INDEX IF NOT EXISTS ix_events_window ON events(start_at, until);
CREATE INDEX IF NOT EXISTS ix_events_deleted ON events(is_deleted);
CREATE INDEX IF NOT EXISTS ix_events_updated ON events(updated_at, id);

CREATE TABLE IF NOT EXISTS tasks (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid              TEXT UNIQUE,
    remote_id         INTEGER UNIQUE,
    title             TEXT NOT NULL,
    notes             TEXT,
    status            TEXT NOT NULL DEFAULT 'todo',   -- todo|in_progress|done
    priority          TEXT NOT NULL DEFAULT 'normal', -- low|normal|high|highest
    start_date        TEXT,
    due_date          TEXT,
    completed_at      TEXT,    -- service-managed on status transitions
    progress          INTEGER, -- Kanban %, NULL = untracked
    parent_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    position          REAL NOT NULL DEFAULT 0.0,
    linked_entity_type TEXT,   -- 'entry'|'note' (no FK; purge paths clear it)
    linked_entity_id  INTEGER,
    is_deleted        INTEGER NOT NULL DEFAULT 0,
    deleted_at        TEXT,
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    field_groups      TEXT
);
CREATE INDEX IF NOT EXISTS ix_tasks_parent ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS ix_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS ix_tasks_deleted ON tasks(is_deleted);
CREATE INDEX IF NOT EXISTS ix_tasks_due ON tasks(due_date);
CREATE INDEX IF NOT EXISTS ix_tasks_updated ON tasks(updated_at, id);

-- ---------------------------------------------------------------------------
-- Desktop-computed enrichment mirrors (read-only on the phone): Diarium
-- per-entry events (weather etc.), AI reflection prompts, sentiment pills.
-- Hard-delete only on the desktop (CASCADE on entry purge) — their deletes
-- arrive as sync tombstones.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS entry_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid       TEXT UNIQUE,
    remote_id  INTEGER UNIQUE,
    entry_id   INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,             -- 'weather' | 'unknown:<n>'
    content    TEXT NOT NULL,
    label      TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_entry_events_entry_id ON entry_events(entry_id);
CREATE INDEX IF NOT EXISTS ix_entry_events_updated ON entry_events(updated_at, id);

CREATE TABLE IF NOT EXISTS entry_prompts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid        TEXT UNIQUE,
    remote_id   INTEGER UNIQUE,
    entry_id    INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    prompt_text TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_entry_prompts_entry_id ON entry_prompts(entry_id);
CREATE INDEX IF NOT EXISTS ix_entry_prompts_updated ON entry_prompts(updated_at, id);

CREATE TABLE IF NOT EXISTS entry_sentiments (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid             TEXT UNIQUE,
    remote_id        INTEGER UNIQUE,
    entry_id         INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    primary_emotion  TEXT NOT NULL,
    secondary_emotion TEXT,
    intensity        INTEGER NOT NULL,   -- 1-10
    valence          REAL NOT NULL,      -- -1.0 to 1.0
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_entry_sentiments_updated ON entry_sentiments(updated_at, id);

-- ---------------------------------------------------------------------------
-- FTS5 shadows — same contract as backend/app/core/fts.py: only live
-- (is_deleted = 0) plaintext (is_encrypted = 0) rows are indexed. The two
-- builds need OPPOSITE update strategies: the desktop's pysqlite3 throws
-- "SQL logic error" on the FTS5 'delete' command (hence delete-by-rowid in
-- core/fts.py), while the phone's newer bundled SQLite returns
-- SQLITE_CORRUPT on delete-by-rowid for a row whose content ALREADY
-- changed (external-content tables consult the content row for delete
-- tokens). The phone therefore uses the 'delete' command with the OLD
-- values, which is the contract-correct external-content sync anyway.
-- Soft-delete/restore triggers keep delete-by-rowid: their updates never
-- touch title/body, so the tokens still match.
-- ---------------------------------------------------------------------------

CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
    title, body, content='entries', content_rowid='id',
    tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    title, body, content='notes', content_rowid='id',
    tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS fts_entry_ai AFTER INSERT ON entries
WHEN NEW.is_deleted = 0 AND NEW.is_encrypted = 0
BEGIN
    INSERT INTO entries_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_au AFTER UPDATE ON entries
WHEN NEW.is_deleted = 0 AND OLD.is_deleted = 0
   AND NEW.is_encrypted = 0 AND OLD.is_encrypted = 0
BEGIN
    INSERT INTO entries_fts(entries_fts, rowid, title, body)
    VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body);
    INSERT INTO entries_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_ad AFTER DELETE ON entries
BEGIN
    DELETE FROM entries_fts WHERE rowid = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_soft_del AFTER UPDATE ON entries
WHEN NEW.is_deleted = 1 AND OLD.is_deleted = 0
BEGIN
    DELETE FROM entries_fts WHERE rowid = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_restore AFTER UPDATE ON entries
WHEN NEW.is_deleted = 0 AND OLD.is_deleted = 1 AND NEW.is_encrypted = 0
BEGIN
    INSERT INTO entries_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_encrypt AFTER UPDATE ON entries
WHEN NEW.is_encrypted = 1 AND OLD.is_encrypted = 0
BEGIN
    -- The 'delete' command with OLD values: delete-by-rowid on a row whose
    -- content ALREADY changed (the encrypt UPDATE rewrote body) is this
    -- build's SQLITE_CORRUPT case.
    INSERT INTO entries_fts(entries_fts, rowid, title, body)
    VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_decrypt AFTER UPDATE ON entries
WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0
BEGIN
    -- No delete-by-rowid here: the encrypt trigger already removed the row,
    -- and delete-by-rowid on a MISSING (or content-changed) row is exactly
    -- the SQLITE_CORRUPT case this build's SQLite rejects. The insert alone
    -- restores the index; an encrypt→decrypt round trip is the only path
    -- here and it starts un-indexed by construction.
    INSERT INTO entries_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_note_ai AFTER INSERT ON notes
WHEN NEW.is_deleted = 0 AND NEW.is_encrypted = 0
BEGIN
    INSERT INTO notes_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_note_au AFTER UPDATE ON notes
WHEN NEW.is_deleted = 0 AND OLD.is_deleted = 0
   AND NEW.is_encrypted = 0 AND OLD.is_encrypted = 0
BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, body)
    VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body);
    INSERT INTO notes_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_note_ad AFTER DELETE ON notes
BEGIN
    DELETE FROM notes_fts WHERE rowid = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_note_soft_del AFTER UPDATE ON notes
WHEN NEW.is_deleted = 1 AND OLD.is_deleted = 0
BEGIN
    DELETE FROM notes_fts WHERE rowid = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_note_restore AFTER UPDATE ON notes
WHEN NEW.is_deleted = 0 AND OLD.is_deleted = 1 AND NEW.is_encrypted = 0
BEGIN
    INSERT INTO notes_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_note_encrypt AFTER UPDATE ON notes
WHEN NEW.is_encrypted = 1 AND OLD.is_encrypted = 0
BEGIN
    -- Same 'delete'-with-OLD-values rule as fts_entry_encrypt.
    INSERT INTO notes_fts(notes_fts, rowid, title, body)
    VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body);
END;

CREATE TRIGGER IF NOT EXISTS fts_note_decrypt AFTER UPDATE ON notes
WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0
BEGIN
    -- Same rule as fts_entry_decrypt: the encrypt trigger already removed
    -- the row; the insert alone restores the index.
    INSERT INTO notes_fts(rowid, title, body)
    VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body);
END;

-- ---------------------------------------------------------------------------
-- Sync bookkeeping (P4) — created up front so P1 writes are already
-- sync-ready: every mutation enqueues an outbox op, hard deletes of
-- attachment-like rows enqueue tombstones.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS sync_state (
    entity       TEXT PRIMARY KEY,
    cursor       TEXT NOT NULL DEFAULT '',
    last_sync_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_outbox (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    entity          TEXT NOT NULL,                 -- entries|tags|entry_tags|notes|...
    op              TEXT NOT NULL,                 -- create|update|delete
    local_id        INTEGER,
    payload         TEXT,                          -- JSON, field-group granularity
    base_updated_at TEXT,
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    attempts        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_sync_outbox_created ON sync_outbox(created_at);

-- Media transfer bookkeeping (Phase E): the pull manifest's file list, the
-- pull status and the on-device path. App-local — never synced.
CREATE TABLE IF NOT EXISTS media_files (
    uuid         TEXT PRIMARY KEY,
    size         INTEGER NOT NULL,
    storage_path TEXT NOT NULL,             -- desktop-relative layout: <type>/<uuid>.<ext>
    media_type   TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'missing',  -- missing|ready
    local_path   TEXT,
    updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Hard-delete events for rows with no soft delete on the desktop (media,
-- voice_recordings, tags, entry_tags, note_tags, note_media) plus the
-- Phase A additions: events/tasks (purge paths — their soft delete travels
-- as is_deleted rows, like entries) and entry_events/entry_prompts/
-- entry_sentiments (CASCADE deletes on entry purge).
CREATE TABLE IF NOT EXISTS tombstones (
    entity     TEXT NOT NULL,
    local_id   INTEGER NOT NULL,
    uuid       TEXT,
    remote_id  INTEGER,
    deleted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    purged     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (entity, local_id)
);

CREATE TABLE IF NOT EXISTS merge_markers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    entity      TEXT NOT NULL,
    local_id    INTEGER NOT NULL,
    field_group TEXT NOT NULL,
    winner      TEXT NOT NULL,                     -- JSON of winning group value
    loser       TEXT NOT NULL,                     -- JSON of losing group value
    resolved    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sync_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    direction TEXT NOT NULL,                       -- pull|push|bootstrap
    entity    TEXT,
    count     INTEGER NOT NULL DEFAULT 0,
    detail    TEXT,
    at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- App-local state (never synced)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS drafts (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    title      TEXT,
    body       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
