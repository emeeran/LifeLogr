//! Store bootstrap: connection pragmas + migrations.
//!
//! The canonical DDL lives in `docs/schema/mobile-store.sql` (the shared
//! artifact the PRD's risk table calls for) and is compiled in here. Schema
//! versioning mirrors the desktop's add-only migration convention
//! (`backend/app/core/database.py:_migrate_schema`): never alter an existing
//! column, only add tables/columns/indexes in new versions.

use std::path::Path;

use rusqlite::{params, Connection};

/// The canonical schema, applied when opening a fresh store.
pub const BASE_SCHEMA_SQL: &str = include_str!("../../../../docs/schema/mobile-store.sql");

/// Bump when adding migrations; every version ≤ CURRENT must have a step.
pub const CURRENT_SCHEMA_VERSION: i32 = 1;

pub fn open(path: &Path) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(path)?;
    // Pragma parity with the desktop (`backend/app/core/database.py`):
    // WAL for concurrent readers, NORMAL is crash-safe under WAL,
    // FKs enforced (desktop has an event listener doing the same).
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn open_in_memory() -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_in_memory()?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<(), rusqlite::Error> {
    let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute_batch(BASE_SCHEMA_SQL)?;
    }
    // Future versions append here:
    // if version < 2 { conn.execute_batch("ALTER TABLE ... ;")?; }
    conn.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION)?;
    Ok(())
}

/// FTS5 availability probe — the P0 spike's compile-option check. The bundled
/// SQLite in rusqlite ships with FTS5 enabled, but the PRD (§9) makes the
/// desktop's frozen-build history the reason to verify, not assume.
pub fn fts5_available(conn: &Connection) -> Result<bool, rusqlite::Error> {
    let on: i64 = conn.query_row(
        "SELECT sqlite_compileoption_used('ENABLE_FTS5')",
        [],
        |r| r.get(0),
    )?;
    Ok(on == 1)
}

/// Fresh-store smoke check used by tests and the system integrity command:
/// the FTS5 shadow indexes actually match entries against their content.
pub fn fts_smoke_query(conn: &Connection) -> Result<Vec<i64>, rusqlite::Error> {
    let mut stmt = conn.prepare("SELECT rowid FROM entries_fts WHERE entries_fts MATCH ?1")?;
    let rows = stmt.query_map(params!["smoke"], |r| r.get::<_, i64>(0))?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::entries;
    use crate::store::fts;
    use crate::store::types::EntryCreate;

    fn mem() -> Connection {
        open_in_memory().expect("in-memory store")
    }

    fn entry(conn: &Connection, date: &str, title: &str, body: &str) -> i64 {
        entries::create(
            conn,
            &EntryCreate {
                entry_date: date.to_string(),
                title: Some(title.to_string()),
                body: body.to_string(),
                mood: None,
                tag_ids: vec![],
                latitude: None,
                longitude: None,
                template_id: None,
            },
        )
        .expect("create entry")
        .id
    }

    #[test]
    fn fts5_is_available_in_bundled_sqlite() {
        let conn = mem();
        assert!(fts5_available(&conn).expect("compileoption probe"));
    }

    #[test]
    fn create_and_get_entry_roundtrip() {
        let conn = mem();
        let id = entry(&conn, "2026-11-20", "Rainy day", "Wrote under a grey sky");
        let got = entries::get(&conn, id).expect("get");
        assert_eq!(got.title.as_deref(), Some("Rainy day"));
        assert_eq!(got.entry_date, "2026-11-20");
        assert!(!got.is_deleted);
        // ISO boundary conversion (desktop API parity).
        assert!(got.created_at.contains('T'));
    }

    #[test]
    fn fts_finds_then_soft_delete_hides() {
        let conn = mem();
        let id = entry(&conn, "2026-11-20", "Chai recipe", "cardamom and ginger steeped");
        let found = entries::search(&conn, "cardamom", 0, 10).expect("search");
        assert_eq!(found.total, 1);
        assert_eq!(found.items[0].id, id);
        entries::soft_delete(&conn, id).expect("soft delete");
        let found = entries::search(&conn, "cardamom", 0, 10).expect("search after delete");
        assert_eq!(found.total, 0, "soft-deleted rows must leave the FTS index");
        // Restore brings it back (the restore trigger re-indexes).
        entries::restore(&conn, id).expect("restore");
        assert_eq!(entries::search(&conn, "cardamom", 0, 10).expect("s").total, 1);
    }

    #[test]
    fn fts_query_sanitization_rejects_operators() {
        assert_eq!(fts::sanitize_fts_query("a OR b"), "\"a\" \"OR\" \"b\"");
        assert_eq!(fts::sanitize_fts_query("say \"hi\""), "\"say\" \"\"\"hi\"\"\"");
        assert_eq!(fts::sanitize_fts_query("   "), "");
    }

    #[test]
    fn outbox_records_every_mutation() {
        let conn = mem();
        let id = entry(&conn, "2026-11-20", "t", "b");
        entries::soft_delete(&conn, id).expect("delete");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM sync_outbox WHERE entity = 'entries'", [], |r| {
                r.get(0)
            })
            .expect("count");
        assert_eq!(count, 2, "create + soft delete enqueue outbox ops");
    }

    #[test]
    fn purge_removes_row_and_is_tombstoned() {
        let dir = tempfile::tempdir().expect("tmpdir");
        let conn = mem();
        let id = entry(&conn, "2026-11-20", "gone", "soon");
        entries::soft_delete(&conn, id).expect("soft delete");
        entries::purge(&conn, dir.path(), id).expect("purge");
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM entries", [], |r| r.get(0))
            .expect("count");
        assert_eq!(n, 0);
        let t: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tombstones WHERE entity = 'entries' AND purged = 1",
                [],
                |r| r.get(0),
            )
            .expect("tombstone");
        assert_eq!(t, 1);
    }

    #[test]
    fn update_patch_keeps_null_fields() {
        let conn = mem();
        let id = entry(&conn, "2026-11-20", "kept title", "original body");
        entries::update(
            &conn,
            id,
            &crate::store::types::EntryUpdate {
                title: None,
                body: Some("new body".into()),
                mood: None,
                tag_ids: None,
                latitude: None,
                longitude: None,
            },
        )
        .expect("update");
        let got = entries::get(&conn, id).expect("get");
        assert_eq!(got.title.as_deref(), Some("kept title"));
        assert_eq!(got.body, "new body");
    }

    #[test]
    fn merge_same_day_bodies_and_trashes_rest() {
        let conn = mem();
        let a = entry(&conn, "2026-11-20", "first", "alpha");
        let b = entry(&conn, "2026-11-20", "second", "beta");
        let merged = entries::merge(&conn, &[a, b]).expect("merge");
        assert_eq!(merged.id, a, "earliest survives");
        assert!(merged.body.contains("alpha") && merged.body.contains("beta"));
        assert!(!merged.is_deleted);
        let b_after = entries::get(&conn, b).expect("get b");
        assert!(b_after.is_deleted, "merged-away entry goes to trash");
    }

    #[test]
    fn merge_rejects_cross_date() {
        let conn = mem();
        let a = entry(&conn, "2026-11-20", "a", "x");
        let b = entry(&conn, "2026-11-21", "b", "y");
        assert!(entries::merge(&conn, &[a, b]).is_err());
    }
}
