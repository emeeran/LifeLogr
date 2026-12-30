//! The on-device store: one connection, desktop-mirrored pragmas, and the
//! add-only `user_version` migration policy.
//!
//! SQLite access is synchronous behind a `Mutex` — the right trade for a
//! single-user phone app: every command is a fast indexed query, and the
//! Tauri shell can move slow paths (bulk sync apply, OCR-adjacent work) to
//! a blocking task later without changing this type.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::error::WireError;
use crate::schema::{SCHEMA_SQL, SCHEMA_VERSION};

/// The mobile store. `Send + Sync` by construction (`Mutex<Connection>`),
/// so it can live in `tauri::State`.
pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    /// Open (and migrate) the store at `path`. `":memory:"` is supported and
    /// used by the tests — every command runs against it exactly as the
    /// shell will run against the app's private database.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, WireError> {
        let conn = Connection::open(path).map_err(WireError::from)?;
        Self::init(conn)
    }

    /// An in-memory store with the production schema applied.
    pub fn open_in_memory() -> Result<Self, WireError> {
        let conn = Connection::open_in_memory().map_err(WireError::from)?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, WireError> {
        // The desktop's pragma contract (core/database.py connect listener):
        // WAL + NORMAL + FK enforcement + a busy timeout. WAL is a no-op on
        // :memory: but harmless, and matters the moment this opens a file.
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(WireError::from)?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(WireError::from)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(WireError::from)?;
        conn.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(WireError::from)?;
        migrate(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Lock the connection for a command body. Commands that need a
    /// transaction call `conn.transaction()` on the guard.
    pub fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn
            .lock()
            .expect("store connection poisoned by a panicking command")
    }

    /// Run a command body with the connection, mapping rusqlite errors to
    /// wire errors — the one-liner the shell's typed wrappers call.
    pub fn with<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, WireError>,
    ) -> Result<T, WireError> {
        f(&self.conn())
    }
}

/// Add-only migrations, driven by `PRAGMA user_version` — the mobile mirror
/// of the desktop's inline `_migrate_schema` (never Alembic; AGENTS.md).
///
/// v1 is the base schema: the whole `mobile-store.sql` batch (idempotent).
/// Later steps append to the `match` arms below.
fn migrate(conn: &Connection) -> Result<(), WireError> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(WireError::from)?;
    if version < 1 {
        // The schema SQL opens with its own `PRAGMA foreign_keys = ON;`,
        // which `execute_batch` applies — no trigger/DDL ordering hazards
        // because every statement is IF NOT EXISTS.
        conn.execute_batch(SCHEMA_SQL).map_err(|e| {
            WireError::internal(format!(
                "schema apply failed (FTS5 missing from the bundled SQLite?): {e}"
            ))
        })?;
        conn.pragma_update(None, "user_version", 1)
            .map_err(WireError::from)?;
    }
    if version < 2 {
        // v2 (Phase E): media transfer bookkeeping — the pull manifest's
        // file list, pull status and on-device paths.
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS media_files (\
                 uuid        TEXT PRIMARY KEY,\
                 size        INTEGER NOT NULL,\
                 storage_path TEXT NOT NULL,\
                 media_type  TEXT NOT NULL,\
                 status      TEXT NOT NULL DEFAULT 'missing',\
                 local_path  TEXT,\
                 updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\
             );",
        )
        .map_err(WireError::from)?;
        conn.pragma_update(None, "user_version", 2)
            .map_err(WireError::from)?;
    }
    if version < 3 {
        // v3 (H5): the FTS decrypt triggers no longer delete-by-rowid —
        // the encrypt trigger already removed the row, and deleting a
        // missing row is the SQLITE_CORRUPT case this SQLite rejects.
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS fts_entry_decrypt; \
             CREATE TRIGGER fts_entry_decrypt AFTER UPDATE ON entries \
             WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0 \
             BEGIN \
                 INSERT INTO entries_fts(rowid, title, body) \
                 VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body); \
             END; \
             DROP TRIGGER IF EXISTS fts_note_decrypt; \
             CREATE TRIGGER fts_note_decrypt AFTER UPDATE ON notes \
             WHEN NEW.is_encrypted = 0 AND OLD.is_encrypted = 1 AND NEW.is_deleted = 0 \
             BEGIN \
                 INSERT INTO notes_fts(rowid, title, body) \
                 VALUES (NEW.id, COALESCE(NEW.title, ''), NEW.body); \
             END;",
        )
        .map_err(WireError::from)?;
        conn.pragma_update(None, "user_version", 3)
            .map_err(WireError::from)?;
    }
    if version < 4 {
        // v4 (H5 round 2): the encrypt triggers de-index with the FTS
        // 'delete' command + OLD values — delete-by-rowid consults the
        // already-changed content row and corrupts.
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS fts_entry_encrypt; \
             CREATE TRIGGER fts_entry_encrypt AFTER UPDATE ON entries \
             WHEN NEW.is_encrypted = 1 AND OLD.is_encrypted = 0 \
             BEGIN \
                 INSERT INTO entries_fts(entries_fts, rowid, title, body) \
                 VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body); \
             END; \
             DROP TRIGGER IF EXISTS fts_note_encrypt; \
             CREATE TRIGGER fts_note_encrypt AFTER UPDATE ON notes \
             WHEN NEW.is_encrypted = 1 AND OLD.is_encrypted = 0 \
             BEGIN \
                 INSERT INTO notes_fts(notes_fts, rowid, title, body) \
                 VALUES ('delete', OLD.id, COALESCE(OLD.title, ''), OLD.body); \
             END;",
        )
        .map_err(WireError::from)?;
        conn.pragma_update(None, "user_version", 4)
            .map_err(WireError::from)?;
    }
    if version < 5 {
        // v5: Calendar events + Tasks were removed from LifeSuvadi. Drop the
        // sync bookkeeping that still names them — queued pushes the
        // desktop now rejects (they would park forever), unresolvable
        // conflict markers, stale tombstones and pull cursors. Add-only
        // policy: the orphaned `events`/`tasks` tables themselves stay on
        // stores created by earlier builds (nothing reads them any more).
        conn.execute_batch(
            "DELETE FROM sync_outbox WHERE entity IN ('events', 'tasks'); \
             DELETE FROM merge_markers WHERE entity IN ('events', 'tasks'); \
             DELETE FROM tombstones WHERE entity IN ('events', 'tasks'); \
             DELETE FROM sync_state WHERE entity IN ('events', 'tasks');",
        )
        .map_err(WireError::from)?;
        conn.pragma_update(None, "user_version", 5)
            .map_err(WireError::from)?;
    }
    let applied: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(WireError::from)?;
    if applied != SCHEMA_VERSION {
        return Err(WireError::internal(format!(
            "schema version mismatch after migrate: {applied} != {SCHEMA_VERSION}"
        )));
    }
    seed_builtin_templates(conn)?;
    Ok(())
}

/// Seed the desktop's four built-in templates — the mirror of the desktop's
/// every-boot `_seed_builtin_templates`.
///
/// Deliberately OUTSIDE the `user_version` gate: a store created by an
/// earlier build (which had no seed) already carries `user_version = 1`,
/// and an in-place app upgrade must still gain the built-ins — the gate
/// would skip it forever (PR #32 review). Idempotent via the builtin count,
/// and transactional so a crash mid-seed cannot leave a partial set the
/// count check would then treat as complete.
fn seed_builtin_templates(conn: &Connection) -> Result<(), WireError> {
    let seeded: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM templates WHERE is_builtin = 1",
            [],
            |r| r.get(0),
        )
        .map_err(WireError::from)?;
    if seeded > 0 {
        return Ok(());
    }
    // `&Connection` transaction (migrate runs at open, before any command
    // touches the store — the guard is not yet shared).
    let tx = conn.unchecked_transaction().map_err(WireError::from)?;
    for (name, body) in [
        (
            "Daily Reflection",
            "## How I'm feeling\n\n\n## What I did today\n\n\n## Grateful for\n\n",
        ),
        (
            "Gratitude Journal",
            "## Three things I'm grateful for\n\n1. \n2. \n3. \n\n## Why\n\n",
        ),
        (
            "Travel Log",
            "## Location\n\n\n## Highlights\n\n\n## Photos & Memories\n\n",
        ),
        (
            "Weekly Review",
            "## Wins this week\n\n\n## Challenges\n\n\n## Goals for next week\n\n",
        ),
    ] {
        tx.execute(
            "INSERT INTO templates (uuid, name, body, is_builtin) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, 1)",
            rusqlite::params![name, body],
        )
        .map_err(WireError::from)?;
    }
    tx.commit().map_err(WireError::from)?;
    Ok(())
}
