//! Note commands — the Notes tab (folders rail, note list, note editor with
//! tabbed pages) against the on-device store.
//!
//! Shapes mirror the desktop (`schemas/note.py`): `NoteResponse` with
//! hashtag-derived `TagBrief` tags and nested `NotePageResponse` pages,
//! `NoteListItem` with the ~300-char snippet, `NoteFolderResponse` with live
//! note counts. Semantics ported from `services/note_service.py`:
//! pinned-first ordering, the unfiled (-1) folder convention the mobile
//! adapter uses, soft-delete trash with restore, folder nesting with the
//! acyclic guard, and `#hashtag` → tag rows on every body write
//! (`services/hashtag.py`).

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{arg_i64, arg_opt_i64, arg_payload, arg_str};
use crate::error::{CmdResult, WireError};
use crate::sync::push::enqueue_outbox;
use crate::util::iso_ts;
use crate::util::sanitize_fts_query;
use crate::Store;

const BODY_MAX_CHARS: usize = 1_000_000;
const TITLE_MAX_CHARS: usize = 255;
const NAME_MAX_CHARS: usize = 100;
const COLOR_MAX_CHARS: usize = 20;

// ── Tag extraction (#hashtag → tag rows) ────────────────────────────────────

/// Unique `#token` names from the body, first-seen order — the exact port
/// of the desktop regex `(?<![\w-])#([\w-]+)`: a `#` not preceded by a
/// word character or hyphen, followed by word chars/hyphens. Punctuation
/// adjacent to a tag therefore ends the token instead of joining it
/// (`#tag,` → `tag`, `see#tag` → no match) — same rules as the desktop.
fn extract_hashtags(body: &str) -> Vec<String> {
    let chars: Vec<char> = body.chars().collect();
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '#' && (i == 0 || !(is_word(chars[i - 1]) || chars[i - 1] == '-')) {
            let mut j = i + 1;
            let mut name = String::new();
            while j < chars.len() && (is_word(chars[j]) || chars[j] == '-') {
                name.push(chars[j]);
                j += 1;
            }
            if !name.is_empty() && !out.contains(&name) {
                out.push(name);
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

/// Resolve names to tag ids, creating rows for new names (case-insensitive
/// unique, matching `tags_create`). Returns (id, name) pairs.
fn resolve_tags(conn: &Connection, names: &[String]) -> Result<Vec<(i64, String)>, WireError> {
    let mut resolved: Vec<(i64, String)> = Vec::new();
    for name in names {
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM tags WHERE lower(name) = lower(?1)",
                [name],
                |r| r.get(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(WireError::from(other)),
            })?;
        let id = match existing {
            Some(id) => id,
            None => {
                conn.execute(
                    "INSERT INTO tags (uuid, name, is_tracker) \
                     VALUES (lower(hex(randomblob(16))), ?1, 0)",
                    [name],
                )
                .map_err(WireError::from)?;
                conn.last_insert_rowid()
            }
        };
        if !resolved.iter().any(|(id2, _)| *id2 == id) {
            resolved.push((id, name.clone()));
        }
    }
    Ok(resolved)
}

/// Re-derive a note's tag associations from its body: the junction set is
/// replaced wholesale (insert/delete only, tracking_value is not a thing for
/// notes).
fn sync_note_tags(conn: &Connection, note_id: i64, body: &str) -> Result<(), WireError> {
    let names = extract_hashtags(body);
    let tags = resolve_tags(conn, &names)?;
    let keep: Vec<i64> = tags.iter().map(|(id, _)| *id).collect();
    let keep_sql = if keep.is_empty() {
        "-1".to_owned()
    } else {
        keep.iter()
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",")
    };
    conn.execute(
        &format!("DELETE FROM note_tags WHERE note_id = ?1 AND tag_id NOT IN ({keep_sql})"),
        [note_id],
    )
    .map_err(WireError::from)?;
    for (tag_id, _) in tags {
        conn.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag_id, uuid) \
             VALUES (?1, ?2, lower(hex(randomblob(16))))",
            rusqlite::params![note_id, tag_id],
        )
        .map_err(WireError::from)?;
    }
    Ok(())
}

fn note_tags_json(conn: &Connection, note_id: i64) -> Result<Vec<Value>, WireError> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id \
         WHERE nt.note_id = ?1 ORDER BY nt.rowid",
    )?;
    let rows = stmt
        .query_map([note_id], |row| {
            Ok(json!({ "id": row.get::<_, i64>(0)?, "name": row.get::<_, String>(1)? }))
        })
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

fn note_pages_json(conn: &Connection, note_id: i64) -> Result<Vec<Value>, WireError> {
    let mut stmt = conn.prepare(
        "SELECT id, note_id, title, body, sort_order, color, created_at, updated_at \
         FROM note_pages WHERE note_id = ?1 ORDER BY sort_order, id",
    )?;
    let rows = stmt
        .query_map([note_id], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "note_id": row.get::<_, i64>(1)?,
                "title": row.get::<_, Option<String>>(2)?,
                "body": row.get::<_, String>(3)?,
                "sort_order": row.get::<_, i64>(4)?,
                "color": row.get::<_, Option<String>>(5)?,
                "created_at": iso_ts(&row.get::<_, String>(6)?),
                "updated_at": iso_ts(&row.get::<_, String>(7)?),
            }))
        })
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

struct NoteRow {
    id: i64,
    folder_id: Option<i64>,
    parent_note_id: Option<i64>,
    title: Option<String>,
    body: String,
    is_pinned: bool,
    color: Option<String>,
    is_encrypted: bool,
    encrypted_at: Option<String>,
    sort_order: i64,
    created_at: String,
    updated_at: String,
}

fn read_note(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteRow> {
    Ok(NoteRow {
        id: row.get(0)?,
        folder_id: row.get(1)?,
        parent_note_id: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        is_pinned: row.get(5)?,
        color: row.get(6)?,
        is_encrypted: row.get(7)?,
        encrypted_at: row.get(8)?,
        sort_order: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

const NOTE_COLS: &str = "id, folder_id, parent_note_id, title, body, is_pinned, color, \
     is_encrypted, encrypted_at, sort_order, created_at, updated_at";

fn note_json_full(conn: &Connection, n: &NoteRow) -> Result<Value, WireError> {
    Ok(json!({
        "id": n.id,
        "folder_id": n.folder_id,
        "parent_note_id": n.parent_note_id,
        "title": n.title,
        "body": n.body,
        "is_pinned": n.is_pinned,
        "color": n.color,
        "is_encrypted": n.is_encrypted,
        "encrypted_at": n.encrypted_at.as_deref().map(iso_ts),
        "tags": note_tags_json(conn, n.id)?,
        "pages": note_pages_json(conn, n.id)?,
        "sort_order": n.sort_order,
        "created_at": iso_ts(&n.created_at),
        "updated_at": iso_ts(&n.updated_at),
    }))
}

fn note_json_list(conn: &Connection, n: &NoteRow) -> Result<Value, WireError> {
    let snippet = if n.is_encrypted {
        ""
    } else {
        match n.body.char_indices().nth(300) {
            Some((i, _)) => &n.body[..i],
            None => &n.body[..],
        }
    };
    Ok(json!({
        "id": n.id,
        "folder_id": n.folder_id,
        "parent_note_id": n.parent_note_id,
        "title": n.title,
        "body_snippet": snippet,
        "is_pinned": n.is_pinned,
        "color": n.color,
        "is_encrypted": n.is_encrypted,
        "encrypted_at": n.encrypted_at.as_deref().map(iso_ts),
        "tags": note_tags_json(conn, n.id)?,
        "sort_order": n.sort_order,
        "created_at": iso_ts(&n.created_at),
        "updated_at": iso_ts(&n.updated_at),
    }))
}

fn get_note_row(
    conn: &Connection,
    id: i64,
    include_deleted: bool,
) -> Result<Option<NoteRow>, WireError> {
    let cond = if include_deleted {
        ""
    } else {
        " AND is_deleted = 0"
    };
    conn.query_row(
        &format!("SELECT {NOTE_COLS} FROM notes WHERE id = ?1{cond}"),
        [id],
        read_note,
    )
    .map(Some)
    .or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(WireError::from(other)),
    })
}

fn require_folder(conn: &Connection, id: i64) -> Result<(), WireError> {
    let ok: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM note_folders WHERE id = ?1 AND is_deleted = 0)",
            [id],
            |r| r.get(0),
        )
        .map_err(WireError::from)?;
    if ok {
        Ok(())
    } else {
        Err(WireError::not_found("Folder not found"))
    }
}

// ── Notes ───────────────────────────────────────────────────────────────────

pub fn list(store: &Store, args: &Value) -> CmdResult {
    let offset = arg_i64(args, "offset")?;
    let limit = arg_i64(args, "limit")?;
    if offset < 0 || !(1..=100).contains(&limit) {
        return Err(WireError::validation(
            "offset must be >= 0 and limit between 1 and 100",
        ));
    }
    // Adapter convention: -1 = unfiled (folder IS NULL).
    let folder_id = arg_opt_i64(args, "folderId")?;
    let is_pinned = match args.get("isPinned") {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return Err(WireError::validation("isPinned must be a boolean or null")),
    };

    store.with(|conn| {
        let mut where_sql = String::from("is_deleted = 0");
        match folder_id {
            Some(-1) => where_sql.push_str(" AND folder_id IS NULL"),
            Some(f) => {
                where_sql.push_str(" AND folder_id = ");
                where_sql.push_str(&f.to_string());
            }
            None => {}
        }
        if let Some(p) = is_pinned {
            where_sql.push_str(&format!(" AND is_pinned = {}", if p { 1 } else { 0 }));
        }
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM notes WHERE {where_sql}"),
                [],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {NOTE_COLS} FROM notes WHERE {where_sql} \
                 ORDER BY is_pinned DESC, sort_order ASC, updated_at DESC \
                 LIMIT {limit} OFFSET {offset}"
            ))
            .map_err(WireError::from)?;
        let rows: Vec<NoteRow> = stmt
            .query_map([], read_note)
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        let items: Vec<Value> = rows
            .iter()
            .map(|n| note_json_list(conn, n))
            .collect::<Result<_, _>>()?;
        Ok(json!({ "items": items, "total": total, "offset": offset, "limit": limit }))
    })
}

pub fn get(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| match get_note_row(conn, id, false)? {
        None => Err(WireError::not_found("Note not found")),
        Some(n) => note_json_full(conn, &n),
    })
}

const BACKLINKS_LIMIT: i64 = 50;

/// Escape LIKE wildcards (`%`, `_`) and the `\` escape char itself.
fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// `GET /notes/{id}/backlinks` — port of `NoteService.backlinks`: live,
/// unencrypted notes (other than the target) whose body or any page body
/// contains `[[Title]]` or `[[Title|…` (case-insensitive on the target's
/// trimmed title), newest-updated first, capped at 50. 404 for a missing or
/// deleted target; `[]` for an untitled one.
pub fn backlinks(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| {
        let target =
            get_note_row(conn, id, false)?.ok_or_else(|| WireError::not_found("Note not found"))?;
        let title = target.title.as_deref().unwrap_or("").trim().to_owned();
        if title.is_empty() {
            return Ok(json!([]));
        }
        let escaped = escape_like(&title);
        let plain = format!("%[[{escaped}]]%");
        let alias = format!("%[[{escaped}|%");
        let rows: Vec<NoteRow> = conn
            .prepare(&format!(
                "SELECT {NOTE_COLS} FROM notes n \
                 WHERE n.id != ?1 AND n.is_deleted = 0 AND n.is_encrypted = 0 \
                 AND (lower(n.body) LIKE lower(?2) ESCAPE '\\' \
                      OR lower(n.body) LIKE lower(?3) ESCAPE '\\' \
                      OR EXISTS (SELECT 1 FROM note_pages p WHERE p.note_id = n.id \
                          AND (lower(p.body) LIKE lower(?2) ESCAPE '\\' \
                               OR lower(p.body) LIKE lower(?3) ESCAPE '\\'))) \
                 ORDER BY n.updated_at DESC, n.id DESC LIMIT ?4"
            ))
            .map_err(WireError::from)?
            .query_map(
                rusqlite::params![id, plain, alias, BACKLINKS_LIMIT],
                read_note,
            )
            .map_err(WireError::from)?
            .collect::<rusqlite::Result<_>>()
            .map_err(WireError::from)?;
        let items = rows
            .iter()
            .map(|n| note_json_list(conn, n))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Value::Array(items))
    })
}

fn opt_len(v: Option<&Value>, field: &str, max: usize) -> Result<Option<String>, WireError> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.chars().count() > max {
                return Err(WireError::validation(format!(
                    "{field} exceeds {max} characters"
                )));
            }
            Ok(Some(s.clone()))
        }
        Some(_) => Err(WireError::validation(format!("{field} must be a string"))),
    }
}

pub fn create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let title = opt_len(payload.get("title"), "title", TITLE_MAX_CHARS)?;
    let body = match payload.get("body") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            s.clone()
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    let folder_id = arg_opt_i64(payload, "folder_id")?;
    let parent_note_id = arg_opt_i64(payload, "parent_note_id")?;
    let color = opt_len(payload.get("color"), "color", COLOR_MAX_CHARS)?;
    let is_pinned = payload
        .get("is_pinned")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        if let Some(f) = folder_id {
            require_folder(conn, f)?;
        }
        if let Some(p) = parent_note_id {
            let ok: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?1 AND is_deleted = 0)",
                    [p],
                    |r| r.get(0),
                )
                .map_err(WireError::from)?;
            if !ok {
                return Err(WireError::not_found("Parent note not found"));
            }
        }
    }
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "INSERT INTO notes (uuid, folder_id, parent_note_id, title, body, is_pinned, color) \
         VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![folder_id, parent_note_id, title, body, is_pinned, color],
    )
    .map_err(WireError::from)?;
    let id = tx.last_insert_rowid();
    // A child ALWAYS inherits its parent's notebook (desktop service rule):
    // a nested note can never be filed in a different folder from its
    // parent, even if folder_id was supplied.
    if parent_note_id.is_some() {
        tx.execute(
            "UPDATE notes SET folder_id = \
             (SELECT folder_id FROM notes WHERE id = ?2) WHERE id = ?1",
            rusqlite::params![id, parent_note_id],
        )
        .map_err(WireError::from)?;
    }
    // Tags + body in ONE transaction: a crash can no longer leave a saved
    // body with stale tag associations.
    sync_note_tags(&tx, id, &body)?;
    // Sync outbox (C5): the create rides the next drain with the desktop's
    // notes push field union.
    enqueue_outbox(
        &tx,
        "notes",
        id,
        "create",
        "",
        None,
        &serde_json::json!({ "title": title, "body": body }),
    )?;
    tx.commit().map_err(WireError::from)?;
    let conn: &Connection = &guard;
    match get_note_row(conn, id, false)? {
        None => Err(WireError::internal("created note not readable")),
        Some(n) => note_json_full(conn, &n),
    }
}

pub fn update(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;

    let title = match payload.get("title") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > TITLE_MAX_CHARS {
                return Err(WireError::validation("title exceeds 255 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("title must be a string")),
    };
    let body = match payload.get("body") {
        None => None,
        Some(Value::Null) => return Err(WireError::validation("body cannot be null")),
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    let folder_id = arg_opt_i64(payload, "folder_id")?;
    let clear_folder = payload
        .get("clear_folder")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let parent_note_id = arg_opt_i64(payload, "parent_note_id")?;
    // Desktop NoteUpdate carries an explicit clear_parent_note flag (a bare
    // null parent_note_id means "unset", not "detach").
    let clear_parent_note = payload
        .get("clear_parent_note")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let color = match payload.get("color") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > COLOR_MAX_CHARS {
                return Err(WireError::validation("color exceeds 20 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("color must be a string")),
    };
    let is_pinned = payload.get("is_pinned").and_then(Value::as_bool);

    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        if get_note_row(conn, id, false)?.is_none() {
            return Err(WireError::not_found("Note not found"));
        }
        if let Some(f) = folder_id {
            require_folder(conn, f)?;
        }
        if let Some(p) = parent_note_id {
            // Acyclic guard: a note cannot be its own ancestor.
            let ok: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?1 AND is_deleted = 0)",
                    [p],
                    |r| r.get(0),
                )
                .map_err(WireError::from)?;
            if !ok {
                return Err(WireError::not_found("Parent note not found"));
            }
            let mut cur = Some(p);
            while let Some(c) = cur {
                if c == id {
                    return Err(WireError::conflict("Cannot nest a note under itself"));
                }
                cur = conn
                    .query_row("SELECT parent_note_id FROM notes WHERE id = ?1", [c], |r| {
                        r.get(0)
                    })
                    .unwrap_or(None);
            }
        }
    }
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        conn.query_row("SELECT updated_at FROM notes WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    if let Some(t) = &title {
        tx.execute(
            "UPDATE notes SET title = ?1 WHERE id = ?2",
            rusqlite::params![t, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(b) = &body {
        tx.execute(
            "UPDATE notes SET body = ?1 WHERE id = ?2",
            rusqlite::params![b, id],
        )
        .map_err(WireError::from)?;
    }
    if clear_folder {
        tx.execute("UPDATE notes SET folder_id = NULL WHERE id = ?1", [id])
            .map_err(WireError::from)?;
    } else if let Some(f) = folder_id {
        tx.execute(
            "UPDATE notes SET folder_id = ?1 WHERE id = ?2",
            rusqlite::params![f, id],
        )
        .map_err(WireError::from)?;
    }
    if clear_parent_note {
        tx.execute("UPDATE notes SET parent_note_id = NULL WHERE id = ?1", [id])
            .map_err(WireError::from)?;
    } else if let Some(p) = parent_note_id {
        tx.execute(
            "UPDATE notes SET parent_note_id = ?1 WHERE id = ?2",
            rusqlite::params![p, id],
        )
        .map_err(WireError::from)?;
        // "the note moves into the parent's notebook" (desktop schema note)
        // — keeping the child with its parent prevents cross-folder splits.
        tx.execute(
            "UPDATE notes SET folder_id = \
             (SELECT folder_id FROM notes WHERE id = ?2) WHERE id = ?1",
            rusqlite::params![id, p],
        )
        .map_err(WireError::from)?;
    }
    if let Some(c) = &color {
        tx.execute(
            "UPDATE notes SET color = ?1 WHERE id = ?2",
            rusqlite::params![c, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(p) = is_pinned {
        tx.execute(
            "UPDATE notes SET is_pinned = ?1 WHERE id = ?2",
            rusqlite::params![p, id],
        )
        .map_err(WireError::from)?;
    }
    if let Some(b) = &body {
        sync_note_tags(&tx, id, b)?;
    }
    tx.execute(
        "UPDATE notes SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    // Sync outbox: per-group ops (desktop notes push groups:
    // content = body, meta = title, flags = pin/trash).
    if body.is_some() {
        enqueue_outbox(
            &tx,
            "notes",
            id,
            "update",
            "content",
            base_updated_at.as_deref(),
            &serde_json::json!({ "body": body }),
        )?;
    }
    if title.is_some() {
        enqueue_outbox(
            &tx,
            "notes",
            id,
            "update",
            "meta",
            base_updated_at.as_deref(),
            &serde_json::json!({ "title": title }),
        )?;
    }
    if is_pinned.is_some() {
        enqueue_outbox(
            &tx,
            "notes",
            id,
            "update",
            "flags",
            base_updated_at.as_deref(),
            &serde_json::json!({ "is_pinned": is_pinned }),
        )?;
    }
    tx.commit().map_err(WireError::from)?;
    let conn: &Connection = &guard;
    match get_note_row(conn, id, false)? {
        None => Err(WireError::internal("updated note not readable")),
        Some(n) => note_json_full(conn, &n),
    }
}

pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    store.with(|conn| {
        if get_note_row(conn, id, false)?.is_none() {
            return Err(WireError::not_found("Note not found"));
        }
        let base: Option<String> = conn
            .query_row("SELECT updated_at FROM notes WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .ok();
        // Desktop: soft delete re-parents the note's children into its slot,
        // so they stay live and visible instead of dangling under deleted
        // rows.
        conn.execute(
            "UPDATE notes SET parent_note_id = \
             (SELECT parent_note_id FROM notes WHERE id = ?1) \
             WHERE parent_note_id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
        conn.execute(
            "UPDATE notes SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
             updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
        // Sync outbox: trash is a flags-group push.
        enqueue_outbox(
            conn,
            "notes",
            id,
            "update",
            "flags",
            base.as_deref(),
            &serde_json::json!({ "is_deleted": 1 }),
        )?;
        Ok(Value::Null)
    })
}

pub fn restore(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !exists {
            return Err(WireError::not_found("Note not found"));
        }
    }
    // The restore and its outbox op commit atomically.
    let base_updated_at: Option<String> = {
        let conn: &Connection = &guard;
        conn.query_row("SELECT updated_at FROM notes WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .ok()
    };
    let tx = guard.transaction().map_err(WireError::from)?;
    tx.execute(
        "UPDATE notes SET is_deleted = 0, deleted_at = NULL, updated_at = CURRENT_TIMESTAMP \
         WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    enqueue_outbox(
        &tx,
        "notes",
        id,
        "update",
        "flags",
        base_updated_at.as_deref(),
        &serde_json::json!({ "is_deleted": 0 }),
    )?;
    tx.commit().map_err(WireError::from)?;
    {
        let conn: &Connection = &guard;
        match get_note_row(conn, id, false)? {
            None => Err(WireError::internal("restored note not readable")),
            Some(n) => note_json_full(conn, &n),
        }
    }
}

pub fn set_pinned(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;
    let pinned = payload
        .get("is_pinned")
        .and_then(Value::as_bool)
        .ok_or_else(|| WireError::validation("is_pinned must be a boolean"))?;
    store.with(|conn| {
        if get_note_row(conn, id, false)?.is_none() {
            return Err(WireError::not_found("Note not found"));
        }
        let base: Option<String> = conn
            .query_row("SELECT updated_at FROM notes WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .ok();
        conn.execute(
            "UPDATE notes SET is_pinned = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
            rusqlite::params![pinned, id],
        )
        .map_err(WireError::from)?;
        // Sync outbox: pin state is a flags-group push.
        enqueue_outbox(
            conn,
            "notes",
            id,
            "update",
            "flags",
            base.as_deref(),
            &serde_json::json!({ "is_pinned": pinned }),
        )?;
        match get_note_row(conn, id, false)? {
            None => Err(WireError::internal("note not readable")),
            Some(n) => note_json_full(conn, &n),
        }
    })
}

// ── Folders ─────────────────────────────────────────────────────────────────

fn folder_json(conn: &Connection, id: i64) -> Result<Value, WireError> {
    let (name, parent_id, color, sort_order, created_at, updated_at): (
        String,
        Option<i64>,
        Option<String>,
        i64,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT name, parent_id, color, sort_order, created_at, updated_at \
             FROM note_folders WHERE id = ?1 AND is_deleted = 0",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .map_err(|_| WireError::not_found("Folder not found"))?;
    let note_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM notes WHERE folder_id = ?1 AND is_deleted = 0",
            [id],
            |r| r.get(0),
        )
        .map_err(WireError::from)?;
    Ok(json!({
        "id": id,
        "name": name,
        "parent_id": parent_id,
        "color": color,
        "sort_order": sort_order,
        "note_count": note_count,
        "created_at": iso_ts(&created_at),
        "updated_at": iso_ts(&updated_at),
    }))
}

pub fn folders_list(store: &Store) -> CmdResult {
    store.with(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM note_folders WHERE is_deleted = 0 \
                 ORDER BY sort_order, name",
            )
            .map_err(WireError::from)?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        let items: Vec<Value> = ids
            .iter()
            .map(|id| folder_json(conn, *id))
            .collect::<Result<_, _>>()?;
        Ok(Value::Array(items))
    })
}

/// Walk up the parent chain from `folder`; true if it passes through `id`.
fn folder_is_descendant(conn: &Connection, folder: i64, id: i64) -> Result<bool, WireError> {
    let mut cur = Some(folder);
    while let Some(c) = cur {
        if c == id {
            return Ok(true);
        }
        cur = conn
            .query_row(
                "SELECT parent_id FROM note_folders WHERE id = ?1",
                [c],
                |r| r.get(0),
            )
            .unwrap_or(None);
    }
    Ok(false)
}

pub fn folders_create(store: &Store, args: &Value) -> CmdResult {
    let payload = arg_payload(args)?;
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("name is required"))?;
    if name.chars().count() > NAME_MAX_CHARS {
        return Err(WireError::validation("name exceeds 100 characters"));
    }
    let parent_id = arg_opt_i64(payload, "parent_id")?;
    let color = opt_len(payload.get("color"), "color", COLOR_MAX_CHARS)?;
    let sort_order = payload
        .get("sort_order")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    if sort_order < 0 {
        return Err(WireError::validation("sort_order must be >= 0"));
    }

    store.with(|conn| {
        if let Some(p) = parent_id {
            require_folder(conn, p)?;
        }
        conn.execute(
            "INSERT INTO note_folders (uuid, name, parent_id, color, sort_order) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4)",
            rusqlite::params![name, parent_id, color, sort_order],
        )
        .map_err(WireError::from)?;
        folder_json(conn, conn.last_insert_rowid())
    })
}

pub fn folders_update(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let payload = arg_payload(args)?;
    let name = match payload.get("name") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.chars().count() > NAME_MAX_CHARS {
                return Err(WireError::validation("name exceeds 100 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("name must be a string")),
    };
    let parent_id = arg_opt_i64(payload, "parent_id")?;
    let color = match payload.get("color") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(_) => return Err(WireError::validation("color must be a string")),
    };
    let sort_order = payload.get("sort_order").and_then(Value::as_i64);

    store.with(|conn| {
        require_folder(conn, id)?;
        if let Some(p) = parent_id {
            require_folder(conn, p)?;
            // Acyclic guard: a folder cannot move under itself.
            if folder_is_descendant(conn, p, id)? {
                return Err(WireError::conflict("Cannot nest a folder under itself"));
            }
        }
        if let Some(n) = &name {
            conn.execute(
                "UPDATE note_folders SET name = ?1 WHERE id = ?2",
                rusqlite::params![n, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(p) = parent_id {
            conn.execute(
                "UPDATE note_folders SET parent_id = ?1 WHERE id = ?2",
                rusqlite::params![p, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(c) = &color {
            conn.execute(
                "UPDATE note_folders SET color = ?1 WHERE id = ?2",
                rusqlite::params![c, id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(s) = sort_order {
            conn.execute(
                "UPDATE note_folders SET sort_order = ?1 WHERE id = ?2",
                rusqlite::params![s, id],
            )
            .map_err(WireError::from)?;
        }
        conn.execute(
            "UPDATE note_folders SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [id],
        )
        .map_err(WireError::from)?;
        folder_json(conn, id)
    })
}

pub fn folders_delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_i64(args, "id")?;
    let mut guard = store.conn();
    {
        let conn: &Connection = &guard;
        require_folder(conn, id)?;
    }
    // All three writes in ONE transaction: a crash mid-way can no longer
    // leave a deleted folder with its notes still filed under it.
    let tx = guard.transaction().map_err(WireError::from)?;
    // Same rule as the desktop's `soft_delete_folder`: the folder's notes
    // move to Unfiled and its sub-folders move up to its own parent (not to
    // the top level), so nothing inside it is hidden.
    tx.execute(
        "UPDATE notes SET folder_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE folder_id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    tx.execute(
        "UPDATE note_folders SET parent_id = (SELECT parent_id FROM note_folders WHERE id = ?1), \
         updated_at = CURRENT_TIMESTAMP WHERE parent_id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    tx.execute(
        "UPDATE note_folders SET is_deleted = 1, deleted_at = CURRENT_TIMESTAMP, \
         updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
        [id],
    )
    .map_err(WireError::from)?;
    tx.commit().map_err(WireError::from)?;
    Ok(Value::Null)
}

// ── Pages ───────────────────────────────────────────────────────────────────

fn page_json(conn: &Connection, note_id: i64, page_id: i64) -> Result<Value, WireError> {
    conn.query_row(
        "SELECT id, note_id, title, body, sort_order, color, created_at, updated_at \
         FROM note_pages WHERE id = ?1 AND note_id = ?2",
        rusqlite::params![page_id, note_id],
        |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "note_id": row.get::<_, i64>(1)?,
                "title": row.get::<_, Option<String>>(2)?,
                "body": row.get::<_, String>(3)?,
                "sort_order": row.get::<_, i64>(4)?,
                "color": row.get::<_, Option<String>>(5)?,
                "created_at": iso_ts(&row.get::<_, String>(6)?),
                "updated_at": iso_ts(&row.get::<_, String>(7)?),
            }))
        },
    )
    .map_err(|_| WireError::not_found("Page not found"))
}

pub fn pages_create(store: &Store, args: &Value) -> CmdResult {
    let note_id = arg_i64(args, "noteId")?;
    let payload = arg_payload(args)?;
    let title = opt_len(payload.get("title"), "title", TITLE_MAX_CHARS)?;
    let body = match payload.get("body") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            s.clone()
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    let color = opt_len(payload.get("color"), "color", COLOR_MAX_CHARS)?;

    store.with(|conn| {
        let Some(note) = get_note_row(conn, note_id, false)? else {
            return Err(WireError::not_found("Note not found"));
        };
        if note.is_encrypted {
            // A locked note's pages are encrypted with its passphrase; a new
            // page would sit in plaintext inside it (desktop rule too).
            return Err(WireError::conflict("Unlock the note before adding pages."));
        }
        let next: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM note_pages WHERE note_id = ?1",
                [note_id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        conn.execute(
            "INSERT INTO note_pages (uuid, note_id, title, body, sort_order, color) \
             VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![note_id, title, body, next, color],
        )
        .map_err(WireError::from)?;
        conn.execute(
            "UPDATE notes SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [note_id],
        )
        .map_err(WireError::from)?;
        page_json(conn, note_id, conn.last_insert_rowid())
    })
}

pub fn pages_update(store: &Store, args: &Value) -> CmdResult {
    let note_id = arg_i64(args, "noteId")?;
    let page_id = arg_i64(args, "pageId")?;
    let payload = arg_payload(args)?;
    let title = match payload.get("title") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => {
            if s.chars().count() > TITLE_MAX_CHARS {
                return Err(WireError::validation("title exceeds 255 characters"));
            }
            Some(Some(s.clone()))
        }
        Some(_) => return Err(WireError::validation("title must be a string")),
    };
    let body = match payload.get("body") {
        None => None,
        Some(Value::String(s)) => {
            if s.chars().count() > BODY_MAX_CHARS {
                return Err(WireError::validation("body exceeds 1,000,000 characters"));
            }
            Some(s.clone())
        }
        Some(_) => return Err(WireError::validation("body must be a string")),
    };
    let sort_order = payload.get("sort_order").and_then(Value::as_i64);
    let color = match payload.get("color") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(_) => return Err(WireError::validation("color must be a string")),
    };

    store.with(|conn| {
        let Some(note) = get_note_row(conn, note_id, false)? else {
            return Err(WireError::not_found("Note not found"));
        };
        if note.is_encrypted && body.is_some() {
            // The stored page body is ciphertext; titles stay editable.
            return Err(WireError::conflict(
                "Unlock the note before editing its pages.",
            ));
        }
        // 404 if the page isn't on this note.
        let ok: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM note_pages WHERE id = ?1 AND note_id = ?2)",
                rusqlite::params![page_id, note_id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !ok {
            return Err(WireError::not_found("Page not found"));
        }
        if let Some(t) = &title {
            conn.execute(
                "UPDATE note_pages SET title = ?1 WHERE id = ?2",
                rusqlite::params![t, page_id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(b) = &body {
            conn.execute(
                "UPDATE note_pages SET body = ?1 WHERE id = ?2",
                rusqlite::params![b, page_id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(s) = sort_order {
            conn.execute(
                "UPDATE note_pages SET sort_order = ?1 WHERE id = ?2",
                rusqlite::params![s, page_id],
            )
            .map_err(WireError::from)?;
        }
        if let Some(c) = &color {
            conn.execute(
                "UPDATE note_pages SET color = ?1 WHERE id = ?2",
                rusqlite::params![c, page_id],
            )
            .map_err(WireError::from)?;
        }
        conn.execute(
            "UPDATE note_pages SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [page_id],
        )
        .map_err(WireError::from)?;
        conn.execute(
            "UPDATE notes SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [note_id],
        )
        .map_err(WireError::from)?;
        page_json(conn, note_id, page_id)
    })
}

pub fn pages_delete(store: &Store, args: &Value) -> CmdResult {
    let note_id = arg_i64(args, "noteId")?;
    let page_id = arg_i64(args, "pageId")?;
    store.with(|conn| {
        let ok: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM note_pages WHERE id = ?1 AND note_id = ?2)",
                rusqlite::params![page_id, note_id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if !ok {
            return Err(WireError::not_found("Page not found"));
        }
        if get_note_row(conn, note_id, false)?.is_some_and(|n| n.is_encrypted) {
            // Pages have no trash: deleting one nobody can read loses it for
            // good. Same rule as the desktop.
            return Err(WireError::conflict(
                "Unlock the note before deleting its pages.",
            ));
        }
        conn.execute("DELETE FROM note_pages WHERE id = ?1", [page_id])
            .map_err(WireError::from)?;
        conn.execute(
            "UPDATE notes SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            [note_id],
        )
        .map_err(WireError::from)?;
        Ok(Value::Null)
    })
}

pub fn search(store: &Store, args: &Value) -> CmdResult {
    let q = arg_str(args, "q")?;
    let offset = arg_i64(args, "offset")?;
    let limit = arg_i64(args, "limit")?;
    if q.trim().is_empty() {
        return Err(WireError::validation("q must not be empty"));
    }
    if offset < 0 || !(1..=100).contains(&limit) {
        return Err(WireError::validation(
            "offset must be >= 0 and limit between 1 and 100",
        ));
    }
    let fts_query = sanitize_fts_query(&q);
    store.with(|conn| {
        // FTS path: bm25-ranked, live notes only (the desktop's contract).
        if !fts_query.is_empty() {
            let ids: Vec<i64> = conn
                .prepare(
                    "SELECT n.id FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
                     WHERE notes_fts MATCH ?1 AND n.is_deleted = 0 \
                     ORDER BY bm25(notes_fts) LIMIT ?2 OFFSET ?3",
                )
                .map_err(WireError::from)?
                .query_map(rusqlite::params![fts_query, limit, offset], |r| r.get(0))
                .map_err(WireError::from)?
                .filter_map(Result::ok)
                .collect();
            if !ids.is_empty() {
                let total: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM notes_fts fts JOIN notes n ON n.id = fts.rowid \
                         WHERE notes_fts MATCH ?1 AND n.is_deleted = 0",
                        [&fts_query],
                        |r| r.get(0),
                    )
                    .unwrap_or(ids.len() as i64);
                let list = ids
                    .iter()
                    .filter_map(|id| get_note_row(conn, *id, false).ok().flatten())
                    .map(|n| note_json_list(conn, &n))
                    .collect::<Result<Vec<_>, _>>()?;
                return Ok(json!({
                    "items": list, "total": total, "offset": offset, "limit": limit
                }));
            }
        }
        // LIKE fallback (substring queries the tokenizer can't match) —
        // encrypted bodies stay out (ciphertext never matches a query).
        let pattern = format!(
            "%{}%",
            q.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM notes WHERE is_deleted = 0 AND is_encrypted = 0 \
                 AND (title LIKE ?1 ESCAPE '\\' OR body LIKE ?1 ESCAPE '\\')",
                [&pattern],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let ids: Vec<i64> = conn
            .prepare(
                "SELECT id FROM notes WHERE is_deleted = 0 AND is_encrypted = 0 \
                 AND (title LIKE ?1 ESCAPE '\\' OR body LIKE ?1 ESCAPE '\\') \
                 ORDER BY updated_at DESC LIMIT ?2 OFFSET ?3",
            )
            .map_err(WireError::from)?
            .query_map(rusqlite::params![pattern, limit, offset], |r| r.get(0))
            .map_err(WireError::from)?
            .filter_map(Result::ok)
            .collect();
        let list = ids
            .iter()
            .filter_map(|id| get_note_row(conn, *id, false).ok().flatten())
            .map(|n| note_json_list(conn, &n))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({
            "items": list, "total": total, "offset": offset, "limit": limit
        }))
    })
}
