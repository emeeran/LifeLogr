//! Push: the outbox drain — phone mutations → desktop, field-group LWW with
//! merge markers (protocol §3 Push).
//!
//! Local writes never wait on the network: every mutation enqueues a
//! `sync_outbox` op (inside the same transaction), and the drain ships them
//! on the next run. Results settle as:
//! * `applied` / `duplicate` → adopt the returned desktop id (`id_map`),
//!   dequeue;
//! * `conflict` (both sides changed the same group; desktop won) →
//!   merge-marker row preserving the phone's version, dequeue — resolvable
//!   in Sync activity, never silent loss;
//! * `missing` (desktop row gone) / `rejected` (unsupported) → dequeue with
//!   a log line.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::Engine;
use crate::error::WireError;
use crate::store::Store;

/// Outbox batch per request — the desktop's push is one transaction; 50 ops
/// keeps the envelope and the conflict-resolution granularity small.
const BATCH: i64 = 50;
/// A "rejected" op (unsupported entity — an older desktop) parks after this
/// many attempts instead of retrying every run; it stays queued so a
/// desktop update can pick it up.
const REJECT_PARK_ATTEMPTS: i64 = 5;

/// Enqueue one outbox op (called inside the mutating command's own
/// transaction — a crash between mutation and enqueue is impossible).
///
/// `payload` carries the wire shape: `{field_group, uuid, data}` where
/// `data` holds ONLY the touched group's fields.
#[allow(clippy::too_many_arguments)]
pub fn enqueue_outbox(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    op: &str,
    field_group: &str,
    base_updated_at: Option<&str>,
    data: &Value,
) -> Result<(), WireError> {
    let uuid: Option<String> = conn
        .query_row(
            &format!("SELECT uuid FROM {entity} WHERE id = ?1"),
            [local_id],
            |r| r.get(0),
        )
        .ok();
    let payload = json!({
        "field_group": field_group,
        "uuid": uuid,
        "data": data,
    });
    conn.execute(
        "INSERT INTO sync_outbox (entity, op, local_id, payload, base_updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![entity, op, local_id, payload.to_string(), base_updated_at],
    )
    .map_err(WireError::from)?;
    Ok(())
}

/// Ship every queued op to the desktop. Returns the number of ops applied.
pub(crate) fn drain(store: &Store, engine: &mut Engine) -> Result<u64, WireError> {
    let mut pushed = 0u64;
    loop {
        // Read the batch (and drop the store lock before network I/O).
        let rows: Vec<(i64, String, String, i64, String, Option<String>)> = {
            let conn = store.conn();
            let mut stmt = conn
                .prepare(
                    "SELECT id, entity, op, local_id, payload, base_updated_at \
                     FROM sync_outbox WHERE attempts < ?1 ORDER BY id LIMIT ?2",
                )
                .map_err(WireError::from)?;
            let mapped = stmt
                .query_map(rusqlite::params![REJECT_PARK_ATTEMPTS, BATCH], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                })
                .map_err(WireError::from)?;
            mapped.filter_map(Result::ok).collect()
        };
        if rows.is_empty() {
            break;
        }
        let changes: Vec<Value> = rows
            .iter()
            .map(|(_, entity, op, _, payload, base)| {
                let p: Value = serde_json::from_str(payload).unwrap_or_else(|_| json!({}));
                json!({
                    "entity": entity,
                    "op": op,
                    "uuid": p.get("uuid").cloned().unwrap_or(Value::Null),
                    "field_group": p.get("field_group").cloned().unwrap_or(Value::Null),
                    "base_updated_at": base,
                    "data": p.get("data").cloned().unwrap_or(json!({})),
                })
            })
            .collect();
        let resp = engine.call("push", &json!({ "changes": changes }))?;
        let results = resp
            .get("results")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        {
            let conn = store.conn();
            for ((outbox_id, entity, _op, local_id, payload, base), result) in
                rows.iter().zip(results.iter())
            {
                let status = result
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("rejected");
                let uuid = serde_json::from_str::<Value>(payload)
                    .ok()
                    .and_then(|p| p.get("uuid").and_then(Value::as_str).map(str::to_string));
                match status {
                    "applied" | "duplicate" => {
                        adopt_id_map(&conn, entity, *local_id, result)?;
                        dequeue(&conn, *outbox_id)?;
                        pushed += 1;
                    }
                    "conflict" => {
                        // Desktop won the group; the phone's version is
                        // preserved in the marker (protocol §3, FR-22).
                        mark_conflict(&conn, entity, *local_id, payload, base.as_deref())?;
                        dequeue(&conn, *outbox_id)?;
                    }
                    "missing" => {
                        // The desktop row is gone — permanent for this op.
                        let _ = uuid;
                        conn.execute(
                            "INSERT INTO sync_log (direction, entity, count, detail) \
                             VALUES ('push-drop', ?1, 1, ?2)",
                            rusqlite::params![entity, format!("op dropped: {status}")],
                        )
                        .map_err(WireError::from)?;
                        dequeue(&conn, *outbox_id)?;
                    }
                    _ => {
                        // "rejected" — the DESKTOP VERSION doesn't support
                        // this entity (an older build without events/tasks
                        // push). The op PARKS: attempts++ and stays queued,
                        // so a desktop update picks it up instead of the
                        // phone silently dropping a queued write forever.
                        conn.execute(
                            "UPDATE sync_outbox SET attempts = attempts + 1 WHERE id = ?1",
                            [outbox_id],
                        )
                        .map_err(WireError::from)?;
                        conn.execute(
                            "INSERT INTO sync_log (direction, entity, count, detail) \
                             VALUES ('push-parked', ?1, 1, ?2)",
                            rusqlite::params![
                                entity,
                                format!("op parked (unsupported on this desktop): {status}")
                            ],
                        )
                        .map_err(WireError::from)?;
                    }
                }
            }
        }
        if rows.len() < BATCH as usize {
            break;
        }
    }
    Ok(pushed)
}

fn dequeue(conn: &Connection, outbox_id: i64) -> Result<(), WireError> {
    conn.execute("DELETE FROM sync_outbox WHERE id = ?1", [outbox_id])
        .map_err(WireError::from)?;
    Ok(())
}

fn adopt_id_map(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    result: &Value,
) -> Result<(), WireError> {
    if let Some(id) = result.pointer("/id_map/id").and_then(Value::as_i64) {
        conn.execute(
            &format!("UPDATE {entity} SET remote_id = ?1 WHERE id = ?2"),
            rusqlite::params![id, local_id],
        )
        .map_err(WireError::from)?;
    }
    Ok(())
}

fn mark_conflict(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    payload: &str,
    base_updated_at: Option<&str>,
) -> Result<(), WireError> {
    let p: Value = serde_json::from_str(payload).unwrap_or_else(|_| json!({}));
    let group = p.get("field_group").and_then(Value::as_str).unwrap_or("");
    let data = p.get("data").cloned().unwrap_or(json!({}));
    conn.execute(
        "INSERT INTO merge_markers (entity, local_id, field_group, winner, loser) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![
            entity,
            local_id,
            group,
            // The base timestamp lets keep-local revert the local row's
            // updated_at so the NEXT pull applies the desktop's winner.
            json!({ "source": "desktop", "base": base_updated_at }).to_string(),
            data.to_string(),
        ],
    )
    .map_err(WireError::from)?;
    Ok(())
}
