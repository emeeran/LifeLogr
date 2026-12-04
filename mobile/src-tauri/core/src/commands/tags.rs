//! Tag commands — the tag tree the journal editor's chip row and the
//! inline `#` autocomplete read (TagResponse shape from
//! `schemas/tag.py`: roots with nested children + entry counts).
//!
//! Semantics ported from `services/tag_service.py`: case-insensitive
//! unique names (409 on a duplicate — the SPA treats that as a harmless
//! re-run of the inline autocomplete), renaming, and delete that
//! dissociates entries (the junction FKs cascade).

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{arg_i64, arg_payload, arg_str};
use crate::error::{CmdResult, WireError};
use crate::util::iso_ts;
use crate::Store;

const NAME_MAX_CHARS: usize = 100;

fn tag_json(
    conn: &Connection,
    id: i64,
    name: &str,
    parent_id: Option<i64>,
    is_tracker: bool,
) -> CmdResult {
    // Desktop _to_responses: children are direct children (TagBrief shape),
    // entry_count counts live entries carrying the tag.
    let children: Vec<Value> = conn
        .prepare("SELECT id, name FROM tags WHERE parent_id = ?1 ORDER BY name")
        .map_err(WireError::from)?
        .query_map([id], |row| {
            Ok(json!({ "id": row.get::<_, i64>(0)?, "name": row.get::<_, String>(1)? }))
        })
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    let entry_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entry_tags et \
             JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = ?1 AND e.is_deleted = 0",
            [id],
            |r| r.get(0),
        )
        .map_err(WireError::from)?;
    Ok(json!({
        "id": id,
        "name": name,
        "parent_id": parent_id,
        "children": children,
        "entry_count": entry_count,
        "is_tracker": is_tracker,
    }))
}

fn tag_by_id(conn: &Connection, id: i64) -> Result<Option<(String, Option<i64>, bool)>, WireError> {
    conn.query_row(
        "SELECT name, parent_id, is_tracker FROM tags WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(WireError::from(other)),
    })
}

fn valid_name(name: &str) -> Result<(), WireError> {
    let chars = name.chars().count();
    if chars == 0 || chars > NAME_MAX_CHARS {
        return Err(WireError::validation("name must be 1-100 characters"));
    }
    Ok(())
}

/// GET /tags + GET /tags/tree (one command serves both — the store builds
/// the tree from the roots-with-children list).
pub fn list(store: &Store) -> CmdResult {
    store.with(|conn| {
        let mut stmt = conn
            .prepare("SELECT id, name, parent_id, is_tracker FROM tags WHERE parent_id IS NULL ORDER BY name")
            .map_err(WireError::from)?;
        let roots: Vec<(i64, String, Option<i64>, bool)> = stmt
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        let items: Vec<Value> = roots
            .iter()
            .map(|(id, name, parent_id, is_tracker)| tag_json(conn, *id, name, *parent_id, *is_tracker))
            .collect::<Result<_, _>>()?;
        Ok(Value::Array(items))
    })
}

pub fn create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let name = arg_str(payload, "name")?;
    valid_name(&name)?;
    let parent_id = match payload.get("parent_id") {
        None | Some(Value::Null) => None,
        Some(v) => v
            .as_i64()
            .map(Some)
            .ok_or_else(|| WireError::validation("parent_id must be an integer or null"))?,
    };

    store.with(|conn| {
        // Case-insensitive unique (desktop TagService.create → 409). The
        // comparison runs in Rust with full Unicode case folding — SQLite's
        // lower() is ASCII-only, so a Cyrillic/Tamil-only case pair would
        // otherwise slip past and duplicate.
        let existing: Vec<String> = conn
            .prepare("SELECT name FROM tags")
            .map_err(WireError::from)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        if existing
            .iter()
            .any(|n| n.to_lowercase() == name.to_lowercase())
        {
            return Err(WireError::conflict("Tag already exists"));
        }
        if let Some(pid) = parent_id {
            if tag_by_id(conn, pid)?.is_none() {
                return Err(WireError::not_found("Parent tag not found"));
            }
        }
        conn.execute(
            "INSERT INTO tags (uuid, name, parent_id, is_tracker) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, 0)",
            rusqlite::params![name, parent_id],
        )
        .map_err(WireError::from)?;
        let id = conn.last_insert_rowid();
        tag_json(conn, id, &name, parent_id, false)
    })
}

pub fn update(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;
    let name = arg_str(payload, "name")?;
    valid_name(&name)?;

    store.with(|conn| {
        match tag_by_id(conn, id)? {
            None => Err(WireError::not_found("Tag not found")),
            Some((old_name, parent_id, is_tracker)) => {
                // Unicode-aware duplicate check (see create) — SQLite's
                // lower() would miss non-ASCII case pairs.
                if old_name.to_lowercase() != name.to_lowercase() {
                    let others: Vec<String> = conn
                        .prepare("SELECT name FROM tags WHERE id != ?1")
                        .map_err(WireError::from)?
                        .query_map([id], |row| row.get::<_, String>(0))
                        .map_err(WireError::from)?
                        .filter_map(Result::ok)
                        .collect();
                    if others
                        .iter()
                        .any(|n| n.to_lowercase() == name.to_lowercase())
                    {
                        return Err(WireError::conflict("Tag already exists"));
                    }
                }
                conn.execute(
                    "UPDATE tags SET name = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
                    rusqlite::params![name, id],
                )
                .map_err(WireError::from)?;
                tag_json(conn, id, &name, parent_id, is_tracker)
            }
        }
    })
}

pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| {
        if tag_by_id(conn, id)?.is_none() {
            return Err(WireError::not_found("Tag not found"));
        }
        // The junction FKs cascade; a tracker reading goes with its tag,
        // same as the desktop's dissociate-then-delete.
        conn.execute("DELETE FROM tags WHERE id = ?1", [id])
            .map_err(WireError::from)?;
        // 204 No Content.
        Ok(Value::Null)
    })
}

// ── Templates ───────────────────────────────────────────────────────────────

fn template_json(
    id: i64,
    name: &str,
    body: &str,
    is_builtin: bool,
    created_at: &str,
    updated_at: &str,
) -> Value {
    json!({
        "id": id,
        "name": name,
        "body": body,
        "is_builtin": is_builtin,
        "created_at": iso_ts(created_at),
        "updated_at": iso_ts(updated_at),
    })
}

/// GET /templates — TemplateResponse list (composer picker).
pub fn templates_list(store: &Store) -> CmdResult {
    store.with(|conn| {
        let mut stmt = conn
            .prepare("SELECT id, name, body, is_builtin, created_at, updated_at FROM templates ORDER BY is_builtin DESC, name")
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(template_json(
                    row.get::<_, i64>(0)?,
                    &row.get::<_, String>(1)?,
                    &row.get::<_, String>(2)?,
                    row.get::<_, bool>(3)?,
                    &row.get::<_, String>(4)?,
                    &row.get::<_, String>(5)?,
                ))
            })
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        Ok(Value::Array(rows))
    })
}

/// POST /templates — user-created templates (is_builtin stays 0; the
/// built-ins are seeded by the store's migration, not creatable).
pub fn templates_create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let name = arg_str(payload, "name")?;
    let body = arg_str(payload, "body")?;
    let name_chars = name.chars().count();
    if name_chars == 0 || name_chars > NAME_MAX_CHARS {
        return Err(WireError::validation("name must be 1-100 characters"));
    }
    if body.is_empty() {
        return Err(WireError::validation("body must not be empty"));
    }

    store.with(|conn| {
        conn.execute(
            "INSERT INTO templates (uuid, name, body, is_builtin) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, 0)",
            rusqlite::params![name, body],
        )
        .map_err(WireError::from)?;
        let row = conn
            .query_row(
                "SELECT id, name, body, is_builtin, created_at, updated_at FROM templates WHERE id = ?1",
                [conn.last_insert_rowid()],
                |r| {
                    Ok(template_json(
                        r.get::<_, i64>(0)?,
                        &r.get::<_, String>(1)?,
                        &r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                        &r.get::<_, String>(4)?,
                        &r.get::<_, String>(5)?,
                    ))
                },
            )
            .map_err(WireError::from)?;
        Ok(row)
    })
}
