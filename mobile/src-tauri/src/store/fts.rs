//! FTS5 helpers shared across store modules — the mobile counterpart of
//! `backend/app/core/fts.py` (query sanitization + index maintenance).

use rusqlite::Connection;

/// Port of `sanitize_fts_query` from `backend/app/core/fts.py`: whitespace
/// split, each token double-quoted (inner quotes doubled), so free-form user
/// input can never inject FTS5 operator syntax. Empty input → `""`, which
/// FTS5 treats as match-nothing.
pub fn sanitize_fts_query(query: &str) -> String {
    query
        .split_whitespace()
        .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Full rebuild of both shadow indexes (desktop `fts_populate_sql` parity):
/// repopulates from live plaintext rows. Used after bulk imports (sync
/// bootstrap) and by the integrity command.
pub fn rebuild_all(conn: &Connection) -> Result<(), rusqlite::Error> {
    for fts in ["entries_fts", "notes_fts"] {
        conn.execute(&format!("INSERT INTO {fts}({fts}) VALUES('rebuild')"), [])?;
    }
    Ok(())
}
