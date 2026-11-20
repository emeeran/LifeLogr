//! Sync outbox + tombstone enqueueing.
//!
//! Every local mutation records a pending sync op at write time — the
//! local-first guarantee (PRD §2.3.1): writes never wait on the network, and
//! the sync engine (P4) drains this queue. Shape follows the sync contract in
//! `docs/plans/sync-protocol.md` (field-group granularity comes with P4;
//! until then payloads are whole-row JSON).

use rusqlite::{params, Connection, OptionalExtension};

pub fn enqueue_op(
    conn: &Connection,
    entity: &str,
    op: &str,
    local_id: i64,
    payload: &serde_json::Value,
    base_updated_at: Option<&str>,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO sync_outbox (entity, op, local_id, payload, base_updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            entity,
            op,
            local_id,
            payload.to_string(),
            base_updated_at
        ],
    )?;
    Ok(())
}

/// Record a hard-delete event for rows with no desktop soft-delete
/// (media/voice_recordings/tags/entry_tags/note_tags/note_media).
pub fn enqueue_tombstone(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    uuid: Option<&str>,
    remote_id: Option<i64>,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT OR REPLACE INTO tombstones (entity, local_id, uuid, remote_id)
         VALUES (?1, ?2, ?3, ?4)",
        params![entity, local_id, uuid, remote_id],
    )?;
    Ok(())
}

/// The entry's `updated_at` as of the last successful read — the
/// `base_updated_at` a push carries so the desktop can do field-group LWW.
pub fn base_updated_at(conn: &Connection, entity: &str, local_id: i64) -> Option<String> {
    let table = match entity {
        "entries" | "notes" | "note_folders" | "reminders" => entity,
        _ => return None,
    };
    // table names come from the match above — no injection surface.
    let sql = format!("SELECT updated_at FROM {table} WHERE id = ?1");
    conn.query_row(&sql, params![local_id], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
}
