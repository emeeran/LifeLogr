//! Note/notebook CRUD against the on-device store, mirroring the desktop
//! `notes` router shapes: list projections with body snippets, folders with
//! note_count, pages embedded in the detail response.
//!
//! v1.1 notes: hashtag tag extraction (the tags-in-text convention) lands
//! with the P3 inline-tags work; note_tags rows exist but are only written
//! by sync. Per-item encryption routes stay desktop-only until the mobile
//! crypto module lands (P4).

use rusqlite::{params, Connection, OptionalExtension, Row};

use super::outbox;
use super::types::*;
use crate::error::CommandError;

const SNIPPET_CHARS: usize = 300;

// ---------------------------------------------------------------------------
// Types (mirrors frontend/src/types NoteResponse / NoteListItem / folders)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize)]
pub struct NotePageResponse {
    pub id: i64,
    pub note_id: i64,
    pub title: Option<String>,
    pub body: String,
    pub sort_order: i64,
    pub color: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NoteResponse {
    pub id: i64,
    pub folder_id: Option<i64>,
    pub parent_note_id: Option<i64>,
    pub title: Option<String>,
    pub body: String,
    pub is_pinned: bool,
    pub color: Option<String>,
    pub is_encrypted: bool,
    pub encrypted_at: Option<String>,
    pub tags: Vec<TagBrief>,
    pub pages: Vec<NotePageResponse>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NoteListItem {
    pub id: i64,
    pub folder_id: Option<i64>,
    pub parent_note_id: Option<i64>,
    pub title: Option<String>,
    pub body_snippet: String,
    pub is_pinned: bool,
    pub color: Option<String>,
    pub is_encrypted: bool,
    pub encrypted_at: Option<String>,
    pub tags: Vec<TagBrief>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, serde::Serialize)]
pub struct NoteListResponse {
    pub items: Vec<NoteListItem>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

#[derive(Debug, serde::Serialize)]
pub struct NoteFolderResponse {
    pub id: i64,
    pub name: String,
    pub parent_id: Option<i64>,
    pub color: Option<String>,
    pub sort_order: i64,
    pub note_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

const NOTE_COLS: &str = "id, folder_id, parent_note_id, title, body, is_pinned, color, \
     is_encrypted, encrypted_at, sort_order, created_at, updated_at";

fn map_note_row(r: &Row) -> rusqlite::Result<NoteResponse> {
    Ok(NoteResponse {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        parent_note_id: r.get(2)?,
        title: r.get(3)?,
        body: r.get(4)?,
        is_pinned: r.get::<_, i64>(5)? != 0,
        color: r.get(6)?,
        is_encrypted: r.get::<_, i64>(7)? != 0,
        encrypted_at: r.get(8)?,
        tags: Vec::new(),
        pages: Vec::new(),
        sort_order: r.get(9)?,
        created_at: ts_to_iso(&r.get::<_, String>(10)?),
        updated_at: ts_to_iso(&r.get::<_, String>(11)?),
    })
}

fn get_note(conn: &Connection, id: i64) -> Result<NoteResponse, CommandError> {
    let sql = format!("SELECT {NOTE_COLS} FROM notes WHERE id = ?1");
    let mut note = conn
        .query_row(&sql, params![id], |r| map_note_row(r))
        .map_err(|_| CommandError::not_found("note"))?;
    note.tags = tags_for_note(conn, id)?;
    note.pages = pages_for_note(conn, id)?;
    Ok(note)
}

/// Public accessor for commands (get_note takes private rows).
pub fn notes_get(conn: &Connection, id: i64) -> Result<NoteResponse, CommandError> {
    get_note(conn, id)
}

fn tags_for_note(conn: &Connection, note_id: i64) -> rusqlite::Result<Vec<TagBrief>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, t.is_tracker FROM note_tags nt
         JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ?1 ORDER BY t.name",
    )?;
    let rows = stmt.query_map(params![note_id], |r| {
        Ok(TagBrief {
            id: r.get(0)?,
            name: r.get(1)?,
            is_tracker: r.get::<_, i64>(2)? != 0,
            tracking_value: None,
        })
    })?;
    rows.collect()
}

fn pages_for_note(conn: &Connection, note_id: i64) -> rusqlite::Result<Vec<NotePageResponse>> {
    let mut stmt = conn.prepare(
        "SELECT id, note_id, title, body, sort_order, color, created_at, updated_at
         FROM note_pages WHERE note_id = ?1 ORDER BY sort_order",
    )?;
    let rows = stmt.query_map(params![note_id], |r| {
        Ok(NotePageResponse {
            id: r.get(0)?,
            note_id: r.get(1)?,
            title: r.get(2)?,
            body: r.get(3)?,
            sort_order: r.get(4)?,
            color: r.get(5)?,
            created_at: ts_to_iso(&r.get::<_, String>(6)?),
            updated_at: ts_to_iso(&r.get::<_, String>(7)?),
        })
    })?;
    rows.collect()
}

fn snippet(body: &str) -> String {
    if body.chars().count() <= SNIPPET_CHARS {
        return body.to_string();
    }
    let cut: String = body.chars().take(SNIPPET_CHARS).collect();
    match cut.rfind(char::is_whitespace) {
        Some(idx) => cut[..idx].to_string(),
        None => cut,
    }
}

fn to_list_item(conn: &Connection, n: NoteResponse) -> rusqlite::Result<NoteListItem> {
    Ok(NoteListItem {
        id: n.id,
        folder_id: n.folder_id,
        parent_note_id: n.parent_note_id,
        title: n.title,
        body_snippet: snippet(&n.body),
        is_pinned: n.is_pinned,
        color: n.color,
        is_encrypted: n.is_encrypted,
        encrypted_at: n.encrypted_at,
        tags: n.tags,
        sort_order: n.sort_order,
        created_at: n.created_at,
        updated_at: n.updated_at,
    })
}

// ---------------------------------------------------------------------------
// List / CRUD
// ---------------------------------------------------------------------------

pub fn list(
    conn: &Connection,
    offset: i64,
    limit: i64,
    folder_id: Option<i64>,
    is_pinned: Option<bool>,
) -> Result<NoteListResponse, CommandError> {
    let mut where_clauses = vec!["is_deleted = 0".to_string()];
    if let Some(fid) = folder_id {
        where_clauses.push(format!("folder_id {op} {fid}", op = if fid < 0 { "IS NULL" } else { "= " }));
    }
    if let Some(p) = is_pinned {
        where_clauses.push(format!("is_pinned = {}", if p { 1 } else { 0 }));
    }
    let where_sql = where_clauses.join(" AND ");
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM notes WHERE {where_sql}"),
        [],
        |r| r.get(0),
    )?;
    // Desktop ordering: manual drag order wins when set, else recent-first;
    // pinned notes float to the top.
    let sql = format!(
        "SELECT {NOTE_COLS} FROM notes WHERE {where_sql}
         ORDER BY is_pinned DESC,
                  CASE WHEN sort_order > 0 THEN sort_order ELSE 9223372036854775807 END ASC,
                  updated_at DESC LIMIT ?1 OFFSET ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![limit, offset], |r| map_note_row(r))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut items = Vec::new();
    for n in rows {
        let mut n = n;
        n.tags = tags_for_note(conn, n.id)?;
        items.push(to_list_item(conn, n)?);
    }
    Ok(NoteListResponse {
        items,
        total,
        offset,
        limit,
    })
}

pub fn create(
    conn: &Connection,
    title: Option<String>,
    body: String,
    folder_id: Option<i64>,
    color: Option<String>,
    is_pinned: bool,
) -> Result<NoteResponse, CommandError> {
    // Acyclic-safe: folder must exist.
    if let Some(fid) = folder_id {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM note_folders WHERE id = ?1",
                params![fid],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(CommandError::invalid(format!("folder {fid} does not exist")));
        }
    }
    let uuid = uuid::Uuid::new_v4().to_string();
    let now = now_ts();
    conn.execute(
        "INSERT INTO notes (uuid, title, body, folder_id, color, is_pinned, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![uuid, title, body, folder_id, color, is_pinned as i64, now],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "notes", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    get_note(conn, id)
}

pub fn update(
    conn: &Connection,
    id: i64,
    payload: &serde_json::Value,
) -> Result<NoteResponse, CommandError> {
    let base = outbox::base_updated_at(conn, "notes", id);
    let existing = get_note(conn, id)?;
    let get = |key: &str| payload.get(key);

    let title = get("title")
        .map(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| existing.title.clone());
    let body = get("body")
        .and_then(|v| v.as_str())
        .map(String::from)
        .unwrap_or(existing.body);
    let color = get("color")
        .map(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| existing.color.clone());
    let is_pinned = get("is_pinned")
        .and_then(|v| v.as_bool())
        .unwrap_or(existing.is_pinned);

    // Folder move: null field keeps, explicit null (clear_folder) un-files.
    let mut folder_id = existing.folder_id;
    if get("clear_folder").and_then(|v| v.as_bool()).unwrap_or(false) {
        folder_id = None;
    } else if let Some(f) = get("folder_id") {
        folder_id = f.as_i64();
        if let Some(fid) = folder_id {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM note_folders WHERE id = ?1",
                    params![fid],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(CommandError::invalid(format!("folder {fid} does not exist")));
            }
        }
    }
    // Note nesting: same pattern; acyclic guard — a note can't parent itself.
    let mut parent_note_id = existing.parent_note_id;
    if get("clear_parent_note").and_then(|v| v.as_bool()).unwrap_or(false) {
        parent_note_id = None;
    } else if let Some(p) = get("parent_note_id").and_then(|v| v.as_i64()) {
        if p == id {
            return Err(CommandError::invalid("a note cannot be its own parent"));
        }
        parent_note_id = Some(p);
    }

    conn.execute(
        "UPDATE notes SET title = ?1, body = ?2, color = ?3, is_pinned = ?4, folder_id = ?5,
                            parent_note_id = ?6, updated_at = ?7 WHERE id = ?8",
        params![
            title,
            body,
            color,
            is_pinned as i64,
            folder_id,
            parent_note_id,
            now_ts(),
            id
        ],
    )?;
    outbox::enqueue_op(conn, "notes", "update", id, &serde_json::json!({}), base.as_deref())?;
    get_note(conn, id)
}

pub fn soft_delete(conn: &Connection, id: i64) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "notes", id);
    let now = now_ts();
    // Desktop NoteService.soft_delete re-parents children to the trashed
    // note's parent — keep the same contract.
    let parent: Option<i64> = conn
        .query_row("SELECT parent_note_id FROM notes WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .map_err(|_| CommandError::not_found("note"))?;
    conn.execute(
        "UPDATE notes SET parent_note_id = ?1 WHERE parent_note_id = ?2",
        params![parent, id],
    )?;
    conn.execute(
        "UPDATE notes SET is_deleted = 1, deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    outbox::enqueue_op(conn, "notes", "update", id, &serde_json::json!({"is_deleted": true}), base.as_deref())?;
    Ok(())
}

pub fn restore(conn: &Connection, id: i64) -> Result<NoteResponse, CommandError> {
    let base = outbox::base_updated_at(conn, "notes", id);
    let now = now_ts();
    let n = conn.execute(
        "UPDATE notes SET is_deleted = 0, deleted_at = NULL, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    if n == 0 {
        return Err(CommandError::not_found("note"));
    }
    outbox::enqueue_op(conn, "notes", "update", id, &serde_json::json!({"is_deleted": false}), base.as_deref())?;
    get_note(conn, id)
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

pub fn folders_list(conn: &Connection) -> Result<Vec<NoteFolderResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT f.id, f.name, f.parent_id, f.color, f.sort_order, f.created_at, f.updated_at,
                (SELECT COUNT(*) FROM notes n WHERE n.folder_id = f.id AND n.is_deleted = 0) AS note_count
         FROM note_folders f WHERE f.is_deleted = 0 ORDER BY f.sort_order, f.name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(NoteFolderResponse {
            id: r.get(0)?,
            name: r.get(1)?,
            parent_id: r.get(2)?,
            color: r.get(3)?,
            sort_order: r.get(4)?,
            note_count: r.get(7)?,
            created_at: ts_to_iso(&r.get::<_, String>(5)?),
            updated_at: ts_to_iso(&r.get::<_, String>(6)?),
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}

pub fn folders_create(
    conn: &Connection,
    name: String,
    parent_id: Option<i64>,
    color: Option<String>,
) -> Result<NoteFolderResponse, CommandError> {
    // Acyclic guard (FR-11): parent must exist.
    if let Some(pid) = parent_id {
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM note_folders WHERE id = ?1 AND is_deleted = 0",
                params![pid],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(CommandError::invalid(format!("parent folder {pid} does not exist")));
        }
    }
    let uuid = uuid::Uuid::new_v4().to_string();
    let now = now_ts();
    conn.execute(
        "INSERT INTO note_folders (uuid, name, parent_id, color, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![uuid, name.trim(), parent_id, color, now],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "note_folders", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    folders_get(conn, id)
}

fn folders_get(conn: &Connection, id: i64) -> Result<NoteFolderResponse, CommandError> {
    let mut folders = folders_list(conn)?;
    folders
        .into_iter()
        .find(|f| f.id == id)
        .ok_or_else(|| CommandError::not_found("folder"))
}

pub fn folders_update(
    conn: &Connection,
    id: i64,
    name: Option<String>,
    color: Option<String>,
) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "note_folders", id);
    // Acyclic guard on re-parenting is enforced at the desktop; mobile only
    // renames/recolors (the FolderMovePicker covers moves client-side too).
    let n = conn.execute(
        "UPDATE note_folders SET name = COALESCE(?1, name), color = ?2, updated_at = ?3 WHERE id = ?4",
        params![name, color, now_ts(), id],
    )?;
    if n == 0 {
        return Err(CommandError::not_found("folder"));
    }
    outbox::enqueue_op(conn, "note_folders", "update", id, &serde_json::json!({}), base.as_deref())?;
    Ok(())
}

pub fn folders_delete(conn: &Connection, id: i64) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "note_folders", id);
    let uuid: Option<String> = conn
        .query_row("SELECT uuid FROM note_folders WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    if uuid.is_none() {
        return Err(CommandError::not_found("folder"));
    }
    // Soft delete: notes un-file via the FK SET NULL on hard delete only —
    // desktop soft-deletes the folder and notes stay (they keep folder_id).
    // Mirror the desktop: folder soft-deletes, notes un-file in the service.
    let now = now_ts();
    conn.execute(
        "UPDATE note_folders SET is_deleted = 1, deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    conn.execute(
        "UPDATE notes SET folder_id = NULL, updated_at = ?1 WHERE folder_id = ?2 AND is_deleted = 0",
        params![now, id],
    )?;
    outbox::enqueue_op(conn, "note_folders", "update", id, &serde_json::json!({"is_deleted": true}), base.as_deref())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

pub fn pages_create(
    conn: &Connection,
    note_id: i64,
    title: Option<String>,
    body: String,
) -> Result<NotePageResponse, CommandError> {
    let base_note = outbox::base_updated_at(conn, "notes", note_id);
    // note_id must exist (FK enforces, but surface a clean 404).
    let exists: Option<i64> = conn
        .query_row("SELECT 1 FROM notes WHERE id = ?1", params![note_id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Err(CommandError::not_found("note"));
    }
    let uuid = uuid::Uuid::new_v4().to_string();
    let now = now_ts();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_pages WHERE note_id = ?1",
        params![note_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO note_pages (uuid, note_id, title, body, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![uuid, note_id, title, body, sort_order, now],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "note_pages", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    // The parent note's updated_at moves too (desktop contract).
    conn.execute(
        "UPDATE notes SET updated_at = ?1 WHERE id = ?2",
        params![now, note_id],
    )?;
    let _ = base_note;
    let mut stmt = conn.prepare(
        "SELECT id, note_id, title, body, sort_order, color, created_at, updated_at
         FROM note_pages WHERE id = ?1",
    )?;
    let page = stmt.query_row(params![id], |r| {
        Ok(NotePageResponse {
            id: r.get(0)?,
            note_id: r.get(1)?,
            title: r.get(2)?,
            body: r.get(3)?,
            sort_order: r.get(4)?,
            color: r.get(5)?,
            created_at: ts_to_iso(&r.get::<_, String>(6)?),
            updated_at: ts_to_iso(&r.get::<_, String>(7)?),
        })
    })?;
    Ok(page)
}

pub fn pages_update(
    conn: &Connection,
    note_id: i64,
    page_id: i64,
    title: Option<Option<String>>,
    body: Option<String>,
) -> Result<(), CommandError> {
    let base = outbox::base_updated_at(conn, "note_pages", page_id);
    let now = now_ts();
    let n = match (title, body) {
        (Some(t), Some(b)) => conn.execute(
            "UPDATE note_pages SET title = ?1, body = ?2, updated_at = ?3 WHERE id = ?4 AND note_id = ?5",
            params![t, b, now, page_id, note_id],
        )?,
        (Some(t), None) => conn.execute(
            "UPDATE note_pages SET title = ?1, updated_at = ?2 WHERE id = ?3 AND note_id = ?4",
            params![t, now, page_id, note_id],
        )?,
        (None, Some(b)) => conn.execute(
            "UPDATE note_pages SET body = ?1, updated_at = ?2 WHERE id = ?3 AND note_id = ?4",
            params![b, now, page_id, note_id],
        )?,
        (None, None) => 0,
    };
    if n == 0 {
        return Err(CommandError::not_found("note page"));
    }
    outbox::enqueue_op(conn, "note_pages", "update", page_id, &serde_json::json!({}), base.as_deref())?;
    Ok(())
}

pub fn pages_delete(conn: &Connection, note_id: i64, page_id: i64) -> Result<(), CommandError> {
    let uuid: Option<String> = conn
        .query_row(
            "SELECT uuid FROM note_pages WHERE id = ?1 AND note_id = ?2",
            params![page_id, note_id],
            |r| r.get(0),
        )
        .optional()?;
    if uuid.is_none() {
        return Err(CommandError::not_found("note page"));
    }
    conn.execute(
        "DELETE FROM note_pages WHERE id = ?1 AND note_id = ?2",
        params![page_id, note_id],
    )?;
    outbox::enqueue_tombstone(conn, "note_pages", page_id, uuid.as_deref(), None)?;
    Ok(())
}
