//! Draft write-through storage (PRD FR-31): a single-row table so an
//! unsent thought survives app kill. Complements the WebView's localStorage
//! draft recovery (useDraftRecovery) with a store-level copy.

use rusqlite::{params, Connection, OptionalExtension};

use super::types::*;
use crate::error::CommandError;

pub fn get(conn: &Connection) -> Result<Option<DraftResponse>, CommandError> {
    let draft = conn
        .query_row(
            "SELECT title, body, updated_at FROM drafts WHERE id = 1",
            [],
            |r| {
                Ok(DraftResponse {
                    title: r.get(0)?,
                    body: r.get(1)?,
                    updated_at: ts_to_iso(&r.get::<_, String>(2)?),
                })
            },
        )
        .optional()?;
    Ok(draft)
}

pub fn save(conn: &Connection, title: Option<&str>, body: &str) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO drafts (id, title, body, updated_at) VALUES (1, ?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET title = ?1, body = ?2, updated_at = ?3",
        params![title, body, now_ts()],
    )?;
    Ok(())
}

pub fn clear(conn: &Connection) -> Result<(), CommandError> {
    conn.execute("DELETE FROM drafts WHERE id = 1", [])?;
    Ok(())
}
