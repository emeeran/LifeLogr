//! Draft commands — the phone's persistent composer draft (FR-31: an unsent
//! thought is never lost, even on app kill). Mobile-only surface: the
//! desktop recovers drafts in-memory (`useDraftRecovery`); the phone writes
//! through to the store's singleton `drafts` row on every debounced save.

use serde_json::{json, Value};

use super::arg_payload;
use crate::error::{CmdResult, WireError};
use crate::util::iso_ts;
use crate::Store;

pub fn get(store: &Store) -> CmdResult {
    store.with(|conn| {
        let row = conn
            .query_row(
                "SELECT title, body, updated_at FROM drafts WHERE id = 1",
                [],
                |row| {
                    Ok(json!({
                        "title": row.get::<_, Option<String>>(0)?,
                        "body": row.get::<_, String>(1)?,
                        "updated_at": iso_ts(&row.get::<_, String>(2)?),
                    }))
                },
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(WireError::from(other)),
            })?;
        // No draft yet → JSON null (the SPA's `drafts_get` consumer treats
        // an empty result as "nothing to recover").
        Ok(row.unwrap_or(Value::Null))
    })
}

pub fn save(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let title = match payload.get("title") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return Err(WireError::validation("title must be a string or null")),
    };
    let body = match payload.get("body") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    store.with(|conn| {
        conn.execute(
            "INSERT INTO drafts (id, title, body, updated_at) VALUES (1, ?1, ?2, CURRENT_TIMESTAMP) \
             ON CONFLICT(id) DO UPDATE SET title = ?1, body = ?2, updated_at = CURRENT_TIMESTAMP",
            rusqlite::params![title, body],
        )
        .map_err(WireError::from)?;
        Ok(json!({ "status": "saved" }))
    })
}
