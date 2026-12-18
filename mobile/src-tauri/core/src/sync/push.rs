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
    // Every edit queued behind a still-pending op for the same row was made
    // on top of the phone's own pending version, so it shares that op's
    // base: the last desktop version the phone knew (NULL behind a pending
    // create — the desktop row doesn't exist yet, nothing can conflict).
    // The row's own updated_at is the phone's local edit clock, which the
    // desktop's pre-batch stamp can be newer than (clock skew, or a create
    // applied in the same batch) — that used to raise false conflicts.
    let pending_base: Option<Option<String>> = if op == "create" {
        None
    } else {
        conn.query_row(
            "SELECT base_updated_at FROM sync_outbox \
             WHERE entity = ?1 AND local_id = ?2 ORDER BY id LIMIT 1",
            rusqlite::params![entity, local_id],
            |r| r.get(0),
        )
        .ok()
    };
    let base_updated_at = match &pending_base {
        Some(inherited) => inherited.as_deref(),
        None => base_updated_at,
    };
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
///
/// Ops for `held` entities (their pull failed or was skipped this run) stay
/// queued for the next run.
pub(crate) fn drain(store: &Store, engine: &mut Engine, held: &[&str]) -> Result<u64, WireError> {
    let held_json = serde_json::to_string(held).unwrap_or_else(|_| "[]".to_string());
    let mut pushed = 0u64;
    loop {
        // Read the batch (and drop the store lock before network I/O).
        #[allow(clippy::type_complexity)]
        let mut rows: Vec<(i64, String, String, i64, String, Option<String>, String)> = {
            let conn = store.conn();
            let mut stmt = conn
                .prepare(
                    "SELECT id, entity, op, local_id, payload, base_updated_at, created_at \
                     FROM sync_outbox WHERE attempts < ?1 \
                     AND entity NOT IN (SELECT value FROM json_each(?3)) \
                     ORDER BY id LIMIT ?2",
                )
                .map_err(WireError::from)?;
            let mapped = stmt
                .query_map(
                    rusqlite::params![REJECT_PARK_ATTEMPTS, BATCH, held_json],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                        ))
                    },
                )
                .map_err(WireError::from)?;
            mapped.filter_map(Result::ok).collect()
        };
        if rows.is_empty() {
            break;
        }
        let full_batch = rows.len() >= BATCH as usize;
        if full_batch {
            // Never split one row's consecutive ops across two pushes: a
            // lock/unlock queues its body and its is_encrypted flag back to
            // back, and the desktop applies each push in one transaction, so
            // keeping them in the same push commits both halves together.
            let conn = store.conn();
            while let Some((_, entity, _, local_id, ..)) = rows.last().cloned() {
                let last_id = rows.last().map(|r| r.0).unwrap_or_default();
                let next = conn
                    .query_row(
                        "SELECT id, entity, op, local_id, payload, base_updated_at, created_at \
                         FROM sync_outbox WHERE id > ?1 AND attempts < ?2 \
                         ORDER BY id LIMIT 1",
                        rusqlite::params![last_id, REJECT_PARK_ATTEMPTS],
                        |r| {
                            Ok((
                                r.get(0)?,
                                r.get(1)?,
                                r.get(2)?,
                                r.get(3)?,
                                r.get(4)?,
                                r.get(5)?,
                                r.get(6)?,
                            ))
                        },
                    )
                    .ok();
                match next {
                    Some(row) if row.1 == entity && row.3 == local_id => rows.push(row),
                    _ => break,
                }
            }
        }
        let changes: Vec<Value> = rows
            .iter()
            .map(|(_, entity, op, _, payload, base, edited_at)| {
                let p: Value = serde_json::from_str(payload).unwrap_or_else(|_| json!({}));
                json!({
                    "entity": entity,
                    "op": op,
                    "uuid": p.get("uuid").cloned().unwrap_or(Value::Null),
                    "field_group": p.get("field_group").cloned().unwrap_or(Value::Null),
                    "base_updated_at": base,
                    // When the edit was made (UTC): on a conflict the
                    // desktop keeps whichever side edited most recently.
                    "edited_at": edited_at,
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
            for ((outbox_id, entity, _op, local_id, payload, base, _), result) in
                rows.iter().zip(results.iter())
            {
                let status = result
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("rejected");
                let parsed = serde_json::from_str::<Value>(payload).ok();
                let uuid = parsed
                    .as_ref()
                    .and_then(|p| p.get("uuid").and_then(Value::as_str).map(str::to_string));
                // A re-pull an earlier op for this row asked for while this
                // one was still queued (see `repull_row`). Read from the
                // outbox, not the batch snapshot: the request may have been
                // attached earlier in this same batch.
                let carried: Option<String> = conn
                    .query_row(
                        "SELECT json_extract(payload, '$.repull_base') FROM sync_outbox \
                         WHERE id = ?1",
                        [outbox_id],
                        |r| r.get(0),
                    )
                    .map_err(WireError::from)?;
                let repull_base = carried.as_deref().or(base.as_deref());
                match status {
                    "applied" | "duplicate" => {
                        adopt_id_map(&conn, entity, *local_id, result)?;
                        adopt_desktop_stamp(&conn, entity, *local_id, *outbox_id, result)?;
                        if result.get("merged").and_then(Value::as_bool) == Some(true) {
                            // The phone's edit won its group, but the desktop
                            // row also holds the desktop's own edits to other
                            // groups: re-take the whole row on the next pull.
                            repull_row(&conn, entity, *local_id, *outbox_id, repull_base)?;
                        } else if carried.is_some() {
                            repull_row(&conn, entity, *local_id, *outbox_id, repull_base)?;
                        }
                        dequeue(&conn, *outbox_id)?;
                        pushed += 1;
                    }
                    "superseded" => {
                        // The desktop's edit was more recent, so it won
                        // (most recent wins). It re-stamped its row; take
                        // that version on the next pull.
                        repull_row(&conn, entity, *local_id, *outbox_id, repull_base)?;
                        conn.execute(
                            "INSERT INTO sync_log (direction, entity, count, detail) \
                             VALUES ('push-superseded', ?1, 1, ?2)",
                            rusqlite::params![entity, "a newer desktop edit won"],
                        )
                        .map_err(WireError::from)?;
                        dequeue(&conn, *outbox_id)?;
                    }
                    "conflict" => {
                        // An older desktop (no edit-time comparison) won the
                        // group; the phone's version is preserved in the
                        // marker (protocol §3, FR-22).
                        mark_conflict(&conn, entity, *local_id, payload, base.as_deref())?;
                        if carried.is_some() {
                            repull_row(&conn, entity, *local_id, *outbox_id, repull_base)?;
                        }
                        dequeue(&conn, *outbox_id)?;
                    }
                    "missing" => {
                        // The desktop row is gone — permanent for this op.
                        let _ = uuid;
                        if carried.is_some() {
                            repull_row(&conn, entity, *local_id, *outbox_id, repull_base)?;
                        }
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
                        // this entity (e.g. an older build without that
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
        if !full_batch {
            break;
        }
    }
    Ok(pushed)
}

/// Make the next pull re-apply the desktop's version of a row.
///
/// Rolls the row's `updated_at` back to `base` (the last desktop version the
/// phone knew, older than the desktop's current stamp) so the pull's LWW
/// check takes the desktop row. While later edits for the row are still
/// queued (in this batch or beyond it) the row must keep them, so the request
/// rides on the LAST queued op's payload as `repull_base` and runs when that
/// op drains. The earliest base wins: it is the oldest, so the re-pull is
/// guaranteed. The desktop ignores the extra payload key.
fn repull_row(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    outbox_id: i64,
    base: Option<&str>,
) -> Result<(), WireError> {
    let Some(base) = base.filter(|b| !b.is_empty()) else {
        return Ok(());
    };
    if !matches!(entity, "entries" | "notes") {
        return Ok(());
    }
    let carried = conn
        .execute(
            "UPDATE sync_outbox SET payload = json_set(payload, '$.repull_base', ?1) \
             WHERE id = (SELECT MAX(id) FROM sync_outbox \
                         WHERE entity = ?2 AND local_id = ?3 AND id > ?4) \
             AND json_extract(payload, '$.repull_base') IS NULL",
            rusqlite::params![base, entity, local_id, outbox_id],
        )
        .map_err(WireError::from)?;
    let queued: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sync_outbox \
             WHERE entity = ?1 AND local_id = ?2 AND id > ?3)",
            rusqlite::params![entity, local_id, outbox_id],
            |r| r.get(0),
        )
        .map_err(WireError::from)?;
    if carried > 0 || queued {
        return Ok(());
    }
    conn.execute(
        &format!("UPDATE {entity} SET updated_at = ?1 WHERE id = ?2"),
        rusqlite::params![base, local_id],
    )
    .map_err(WireError::from)?;
    // The desktop re-stamps the row at "now", which can be the very second
    // the pull cursor already sits at, with a key below the cursor's — the
    // keyset pull would then skip it. Rewind the entity's cursor to the base
    // so the row is served again; rows in between that aren't newer are
    // LWW-skipped.
    conn.execute(
        "UPDATE sync_state SET cursor = ?1 WHERE entity = ?2 AND cursor > ?1",
        rusqlite::params![format!("{base}|0"), entity],
    )
    .map_err(WireError::from)?;
    Ok(())
}

fn dequeue(conn: &Connection, outbox_id: i64) -> Result<(), WireError> {
    conn.execute("DELETE FROM sync_outbox WHERE id = ?1", [outbox_id])
        .map_err(WireError::from)?;
    Ok(())
}

/// Adopt the desktop's `updated_at` from an applied push result.
///
/// The desktop stamps its own clock when it applies an op, so after a push
/// its row is newer than the phone's local timestamp. The phone's next edit
/// captures its row's `updated_at` as the conflict base — left stale, that
/// base is older than the desktop's and the edit comes back as a false
/// conflict against the phone's own earlier push. So:
/// * ops for the same row queued AFTER this one (the phone's own later
///   edits, built on this version) are rebased onto the desktop's stamp;
/// * the row itself takes the stamp when nothing newer is queued for it
///   (a queued edit means the local row is newer — leave it, its op was
///   just rebased).
///
/// Older desktops send no `updated_at`; nothing changes then.
fn adopt_desktop_stamp(
    conn: &Connection,
    entity: &str,
    local_id: i64,
    outbox_id: i64,
    result: &Value,
) -> Result<(), WireError> {
    let Some(stamp) = result.get("updated_at").and_then(Value::as_str) else {
        return Ok(());
    };
    if !matches!(entity, "entries" | "notes") {
        return Ok(());
    }
    conn.execute(
        "UPDATE sync_outbox SET base_updated_at = ?1 \
         WHERE entity = ?2 AND local_id = ?3 AND id > ?4",
        rusqlite::params![stamp, entity, local_id, outbox_id],
    )
    .map_err(WireError::from)?;
    conn.execute(
        &format!(
            "UPDATE {entity} SET updated_at = ?1 WHERE id = ?2 AND NOT EXISTS \
             (SELECT 1 FROM sync_outbox WHERE entity = ?3 AND local_id = ?2 AND id > ?4)"
        ),
        rusqlite::params![stamp, local_id, entity, outbox_id],
    )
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
