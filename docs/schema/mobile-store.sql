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
    PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX IF NOT EXISTS ix_entry_tags_tag_id ON entry_tags(tag_id);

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
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    uuid    TEXT UNIQUE,
    PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS ix_note_tags_tag_id ON note_tags(tag_id);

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
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_note_media_note_id ON note_media(note_id);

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
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_media_entry_id ON media(entry_id);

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
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_voice_recordings_entry_id ON voice_recordings(entry_id);
CREATE INDEX IF NOT EXISTS ix_voice_recordings_media_id ON voice_recordings(media_id);

-- ---------------------------------------------------------------------------
-- Reminders (desktop model parity: time-of-day + days_of_week, D6)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS reminders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid          TEXT UNIQUE,
    remote_id     INTEGER UNIQUE,
    title         TEXT NOT NULL,
    message       TEXT,
    reminder_time TEXT NOT NULL,                   -- 'HH:MM:SS'
    days_of_week  TEXT NOT NULL DEFAULT '1,2,3,4,5',
    is_active     INTEGER NOT NULL DEFAULT 1,
    last_fired_at TEXT,
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------------------------------------------------------------------------
-- FTS5 shadows — same contract as backend/app/core/fts.py: only live
-- (is_deleted = 0) plaintext (is_encrypted = 0) rows are indexed; UPDATE does
-- delete-by-rowid + INSERT rather than the FTS5 'delete' command (the bundled
-- SQLite build throws "SQL logic error" on it).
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
    DELETE FROM entries_fts WHERE rowid = NEW.id;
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
    DELETE FROM entries_fts WHERE rowid = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_entry_decrypt AFTER UPDATE ON entries
WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0
BEGIN
    DELETE FROM entries_fts WHERE rowid = NEW.id;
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
    DELETE FROM notes_fts WHERE rowid = NEW.id;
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
    DELETE FROM notes_fts WHERE rowid = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS fts_note_decrypt AFTER UPDATE ON notes
WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0
BEGIN
    DELETE FROM notes_fts WHERE rowid = NEW.id;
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

-- Hard-delete events for rows with no soft delete on the desktop
-- (media, voice_recordings, tags, entry_tags, note_tags, note_media).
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
