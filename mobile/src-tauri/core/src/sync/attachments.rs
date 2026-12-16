//! Attachment reads and deletes: the phone side of the desktop's `/media`,
//! `/recordings` and `/notes/{id}/media` routes. Responses use the desktop's
//! `MediaResponse` / `MediaTimelineResponse` / `NoteMediaResponse` /
//! `VoiceRecordingResponse` shapes, so the SPA renders them unchanged.
//!
//! Deletes: the phone's push carries entry/note fields only, so it can't
//! tell the desktop an attachment was removed. A phone capture that hasn't
//! been pushed yet (`media_files.status = 'upload'`) is deleted outright, and
//! its queued push goes with it. An attachment the desktop already holds
//! answers 409: deleting only the phone's copy would leave the two devices
//! disagreeing.

use rusqlite::{Connection, OptionalExtension, Row};
use serde_json::{json, Value};

use crate::error::WireError;
use crate::store::Store;
use crate::util::iso_ts;

type CmdResult = Result<Value, WireError>;

fn arg_id(args: &Value, key: &str) -> Result<i64, WireError> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation(format!("missing or non-integer argument: {key}")))
}

const MEDIA_COLS: &str = "m.id, m.uuid, m.entry_id, m.filename, m.media_type, m.file_size, \
                          m.caption, m.created_at";

fn media_json(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?,
        "uuid": r.get::<_, Option<String>>(1)?,
        "entry_id": r.get::<_, i64>(2)?,
        "filename": r.get::<_, String>(3)?,
        "media_type": r.get::<_, String>(4)?,
        "file_size": r.get::<_, i64>(5)?,
        "caption": r.get::<_, Option<String>>(6)?,
        "created_at": iso_ts(&r.get::<_, String>(7)?),
    }))
}

/// `media_list_by_entry {entryId}` → `MediaResponse[]`, oldest first.
pub fn list_by_entry(store: &Store, args: &Value) -> CmdResult {
    let entry_id = arg_id(args, "entryId")?;
    let conn = store.conn();
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {MEDIA_COLS} FROM media m WHERE m.entry_id = ?1 ORDER BY m.created_at, m.id"
        ))
        .map_err(WireError::from)?;
    let rows = stmt
        .query_map([entry_id], media_json)
        .map_err(WireError::from)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(WireError::from)?;
    Ok(Value::Array(rows))
}

/// `media_get {id}` → `MediaResponse`.
pub fn get(store: &Store, args: &Value) -> CmdResult {
    let id = arg_id(args, "id")?;
    let conn = store.conn();
    conn.query_row(
        &format!("SELECT {MEDIA_COLS} FROM media m WHERE m.id = ?1"),
        [id],
        media_json,
    )
    .optional()
    .map_err(WireError::from)?
    .ok_or_else(|| WireError::not_found("Media not found"))
}

/// `media_list_all {offset, limit, mediaType?}` → `MediaTimelineResponse`:
/// attachments of live entries, newest first (desktop `list_all`).
pub fn list_all(store: &Store, args: &Value) -> CmdResult {
    let offset = args.get("offset").and_then(Value::as_i64).unwrap_or(0);
    let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(50);
    if offset < 0 {
        return Err(WireError::validation("offset must be >= 0"));
    }
    if !(1..=200).contains(&limit) {
        return Err(WireError::validation("limit must be between 1 and 200"));
    }
    let media_type = args
        .get("mediaType")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty());
    if let Some(t) = media_type {
        if !["image", "video", "audio", "document"].contains(&t) {
            return Err(WireError::validation(
                "media_type must be image, video, audio or document",
            ));
        }
    }
    let conn = store.conn();
    let filter = "FROM media m JOIN entries e ON e.id = m.entry_id \
                  WHERE e.is_deleted = 0 AND (?1 IS NULL OR m.media_type = ?1)";
    let total: i64 = conn
        .query_row(&format!("SELECT COUNT(*) {filter}"), [media_type], |r| {
            r.get(0)
        })
        .map_err(WireError::from)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {MEDIA_COLS}, e.entry_date, e.title {filter} \
             ORDER BY m.created_at DESC, m.id DESC LIMIT ?2 OFFSET ?3"
        ))
        .map_err(WireError::from)?;
    let items = stmt
        .query_map(rusqlite::params![media_type, limit, offset], |r| {
            let mut item = media_json(r)?;
            item["entry_date"] = json!(r.get::<_, String>(8)?);
            item["entry_title"] = json!(r.get::<_, Option<String>>(9)?);
            Ok(item)
        })
        .map_err(WireError::from)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(WireError::from)?;
    Ok(json!({ "items": items, "total": total }))
}

/// `notes_media_list {noteId}` → `NoteMediaResponse[]`, oldest first.
pub fn notes_list(store: &Store, args: &Value) -> CmdResult {
    let note_id = arg_id(args, "noteId")?;
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, uuid, note_id, filename, media_type, file_size, caption, created_at \
             FROM note_media WHERE note_id = ?1 ORDER BY created_at, id",
        )
        .map_err(WireError::from)?;
    let rows = stmt
        .query_map([note_id], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "uuid": r.get::<_, Option<String>>(1)?,
                "note_id": r.get::<_, i64>(2)?,
                "filename": r.get::<_, String>(3)?,
                "media_type": r.get::<_, String>(4)?,
                "file_size": r.get::<_, i64>(5)?,
                "caption": r.get::<_, Option<String>>(6)?,
                "created_at": iso_ts(&r.get::<_, String>(7)?),
            }))
        })
        .map_err(WireError::from)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(WireError::from)?;
    Ok(Value::Array(rows))
}

/// `recordings_list_by_entry {entryId}` → `VoiceRecordingResponse[]`.
pub fn recordings_list_by_entry(store: &Store, args: &Value) -> CmdResult {
    let entry_id = arg_id(args, "entryId")?;
    let conn = store.conn();
    let mut stmt = conn
        .prepare(
            "SELECT id, entry_id, media_id, duration_seconds, audio_format, created_at \
             FROM voice_recordings WHERE entry_id = ?1 ORDER BY created_at, id",
        )
        .map_err(WireError::from)?;
    let rows = stmt
        .query_map([entry_id], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "entry_id": r.get::<_, i64>(1)?,
                "media_id": r.get::<_, i64>(2)?,
                "duration_seconds": r.get::<_, f64>(3)?,
                "audio_format": r.get::<_, String>(4)?,
                "created_at": iso_ts(&r.get::<_, String>(5)?),
            }))
        })
        .map_err(WireError::from)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(WireError::from)?;
    Ok(Value::Array(rows))
}

/// `media_delete {id}`: see the module docs for what the phone can delete.
pub fn delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_id(args, "id")?;
    delete_media_row(store, id)?;
    Ok(Value::Null)
}

/// `recordings_delete {id}`: deletes the recording's audio attachment (the
/// recording row goes with it via its FK cascade), under the same rules.
pub fn recordings_delete(store: &Store, args: &Value) -> CmdResult {
    let id = arg_id(args, "id")?;
    let media_id: i64 = store
        .conn()
        .query_row(
            "SELECT media_id FROM voice_recordings WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(WireError::from)?
        .ok_or_else(|| WireError::not_found("Recording not found"))?;
    delete_media_row(store, media_id)?;
    Ok(Value::Null)
}

fn delete_media_row(store: &Store, id: i64) -> Result<(), WireError> {
    let local_path = {
        let mut guard = store.conn();
        let tx = guard.transaction().map_err(WireError::from)?;
        let local_path = unpushed_capture(&tx, id)?;
        tx.execute(
            "DELETE FROM media_files WHERE uuid = (SELECT uuid FROM media WHERE id = ?1)",
            [id],
        )
        .map_err(WireError::from)?;
        tx.execute("DELETE FROM media WHERE id = ?1", [id])
            .map_err(WireError::from)?;
        tx.commit().map_err(WireError::from)?;
        local_path
    };
    // Unlink only after the commit (a failed delete keeps its file).
    if let Some(path) = local_path {
        if let Err(e) = std::fs::remove_file(&path) {
            eprintln!("media delete: could not remove {path}: {e}");
        }
    }
    Ok(())
}

/// The local file of a phone capture that hasn't reached the desktop yet;
/// 404 for an unknown id, 409 for an attachment the desktop already has.
fn unpushed_capture(conn: &Connection, id: i64) -> Result<Option<String>, WireError> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT f.status, f.local_path FROM media m \
             LEFT JOIN media_files f ON f.uuid = m.uuid WHERE m.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(WireError::from)?;
    match row {
        None => Err(WireError::not_found("Media not found")),
        Some((Some(status), path)) if status == "upload" => Ok(path),
        Some(_) => Err(WireError::conflict(
            "This attachment is already on the desktop. Delete it there; the phone \
             will drop it on the next sync.",
        )),
    }
}
