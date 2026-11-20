//! Tag CRUD mirroring the desktop `tags` router: case-insensitive unique
//! names, hierarchy via parent_id, TagResponse with entry_count + children.
//! Tags are hard-deleted (desktop parity) → tombstone + outbox delete op.

use rusqlite::{params, Connection, OptionalExtension};

use super::outbox;
use super::types::*;
use crate::error::CommandError;

pub fn list(conn: &Connection) -> Result<Vec<TagResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.parent_id, t.is_tracker,
                (SELECT COUNT(*) FROM entry_tags et WHERE et.tag_id = t.id) AS entry_count
         FROM tags t ORDER BY t.name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<i64>>(2)?,
            r.get::<_, i64>(3)? != 0,
            r.get::<_, i64>(4)?,
        ))
    })?;
    let mut tags = Vec::new();
    for row in rows {
        let (id, name, parent_id, is_tracker, entry_count) = row?;
        tags.push(TagResponse {
            id,
            name,
            parent_id,
            children: Vec::new(),
            entry_count,
            is_tracker,
        });
    }
    // Children projection (one level — desktop shape): child tags group
    // under their parent; orphans keep the flat list.
    let mut children_by_parent: std::collections::HashMap<i64, Vec<TagBrief>> =
        std::collections::HashMap::new();
    for t in &tags {
        if let Some(parent_id) = t.parent_id {
            children_by_parent.entry(parent_id).or_default().push(TagBrief {
                id: t.id,
                name: t.name.clone(),
                is_tracker: t.is_tracker,
                tracking_value: None,
            });
        }
    }
    let mut result = Vec::new();
    for mut t in tags {
        if t.parent_id.is_none() {
            if let Some(children) = children_by_parent.remove(&t.id) {
                t.children = children;
            }
            result.push(t);
        }
    }
    Ok(result)
}

fn normalize_name(name: &str) -> String {
    name.trim().to_lowercase()
}

pub fn create(conn: &Connection, p: &TagCreate) -> Result<i64, CommandError> {
    let name = normalize_name(&p.name);
    if name.is_empty() {
        return Err(CommandError::invalid("tag name must not be empty"));
    }
    if let Some(parent_id) = p.parent_id {
        let exists: Option<i64> = conn
            .query_row("SELECT 1 FROM tags WHERE id = ?1", params![parent_id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            return Err(CommandError::invalid(format!("parent tag {parent_id} does not exist")));
        }
    }
    let uuid = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO tags (uuid, name, parent_id) VALUES (?1, ?2, ?3)",
        params![uuid, name, p.parent_id],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "tags", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    Ok(id)
}

pub fn update(conn: &Connection, id: i64, p: &TagUpdate) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "tags", id);
    let name = normalize_name(&p.name);
    if name.is_empty() {
        return Err(CommandError::invalid("tag name must not be empty"));
    }
    let n = conn.execute(
        "UPDATE tags SET name = ?1, updated_at = ?2 WHERE id = ?3",
        params![name, super::types::now_ts(), id],
    )?;
    if n == 0 {
        return Err(CommandError::not_found("tag"));
    }
    outbox::enqueue_op(conn, "tags", "update", id, &serde_json::json!({}), base.as_deref())?;
    Ok(())
}

pub fn delete(conn: &Connection, id: i64) -> Result<(), CommandError> {
    let uuid: Option<String> = conn
        .query_row("SELECT uuid FROM tags WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    if uuid.is_none() {
        return Err(CommandError::not_found("tag"));
    }
    conn.execute("DELETE FROM tags WHERE id = ?1", params![id])?;
    // entry_tags cascade via FK; tombstones for both entities (tags have no
    // soft delete on the desktop — attachment-removal-is-an-event rule).
    outbox::enqueue_tombstone(conn, "tags", id, uuid.as_deref(), None)?;
    Ok(())
}
