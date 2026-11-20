//! Templates (read-mostly mirror of the desktop table; entries reference
//! template_id and the composer's template picker lists them).

use rusqlite::{params, Connection};

use super::types::{now_ts, ts_to_iso};
use crate::error::CommandError;

#[derive(Debug, Clone, serde::Serialize)]
pub struct TemplateResponse {
    pub id: i64,
    pub name: String,
    pub body: String,
    pub is_builtin: bool,
    pub created_at: String,
    pub updated_at: String,
}

pub fn list(conn: &Connection) -> Result<Vec<TemplateResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, body, is_builtin, created_at, updated_at
         FROM templates ORDER BY is_builtin DESC, name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(TemplateResponse {
            id: r.get(0)?,
            name: r.get(1)?,
            body: r.get(2)?,
            is_builtin: r.get::<_, i64>(3)? != 0,
            created_at: ts_to_iso(&r.get::<_, String>(4)?),
            updated_at: ts_to_iso(&r.get::<_, String>(5)?),
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}

/// Create a user template (builtins come only from desktop sync).
pub fn create(
    conn: &Connection,
    name: &str,
    body: &str,
) -> Result<TemplateResponse, CommandError> {
    let uuid = uuid::Uuid::new_v4().to_string();
    let now = now_ts();
    conn.execute(
        "INSERT INTO templates (uuid, name, body, is_builtin, created_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, ?4)",
        params![uuid, name.trim(), body, now],
    )?;
    let id = conn.last_insert_rowid();
    super::outbox::enqueue_op(
        conn,
        "templates",
        "create",
        id,
        &serde_json::json!({"uuid": uuid}),
        None,
    )?;
    Ok(TemplateResponse {
        id,
        name: name.trim().to_string(),
        body: body.to_string(),
        is_builtin: false,
        created_at: ts_to_iso(&now),
        updated_at: ts_to_iso(&now),
    })
}
