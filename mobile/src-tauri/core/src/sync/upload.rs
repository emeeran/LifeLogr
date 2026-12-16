//! Phone captures (Phase D2): photos/files added to an entry or note on the
//! phone, stored locally and pushed to the desktop on the next sync.
//!
//! * `media_upload` / `notes_media_upload` write the file to
//!   `<media dir>/<kind>/<uuid>.<ext>`, insert the `media` / `note_media` row
//!   and queue a `media_files` row with status `upload` — all in one
//!   transaction, so a crash can't leave a row without its push queued.
//! * `push_pending` (each sync run, after the outbox drain so the parent
//!   entry/note already exists on the desktop) ships queued files through the
//!   desktop's chunked `media/push`, then marks them `local`.
//! * `local` / `upload` rows are phone originals: the manifest reconcile
//!   neither prunes nor resets them (note media isn't in the desktop's
//!   manifest at all), so the phone keeps showing its own copy.
//!
//! Bodies embed `/api/v1/media/u/<uuid>/file`: the uuid is the one identity
//! both devices share (the desktop serves that route; the phone's media://
//! protocol serves `/u/<uuid>`).

use serde_json::{json, Value};

use super::crypto;
use super::Engine;
use crate::error::WireError;
use crate::store::Store;

/// Same cap as the desktop (and the schema's CHECK on file_size).
pub const MAX_BYTES: usize = 26_214_400;
/// Push chunk: 1 MiB (base64 inside the envelope stays well under the
/// desktop's 4 MiB chunk / 8 MiB body caps).
const CHUNK: usize = 1024 * 1024;

pub(crate) fn media_type_for(mime: &str) -> &'static str {
    match mime.split('/').next().unwrap_or("") {
        "image" => "image",
        "video" => "video",
        "audio" => "audio",
        _ => "document",
    }
}

fn subdir_for(media_type: &str) -> &'static str {
    match media_type {
        "image" => "images",
        "video" => "videos",
        "audio" => "audio",
        _ => "documents",
    }
}

/// A safe extension: from the filename, else from the MIME type.
fn extension(filename: &str, mime: &str) -> String {
    let from_name = std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(str::to_ascii_lowercase);
    from_name.unwrap_or_else(|| {
        match mime {
            "image/jpeg" => "jpg",
            "image/png" => "png",
            "image/webp" => "webp",
            "image/gif" => "gif",
            "image/heic" => "heic",
            "video/mp4" => "mp4",
            "audio/webm" | "video/webm" => "webm",
            "audio/mpeg" => "mp3",
            "application/pdf" => "pdf",
            _ => "bin",
        }
        .to_string()
    })
}

/// A display filename without path parts.
fn clean_filename(filename: &str) -> String {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty() {
        "file".to_string()
    } else {
        base.chars().take(200).collect()
    }
}

fn bytes_arg(args: &Value) -> Result<Vec<u8>, WireError> {
    let too_big = || {
        WireError::validation(format!(
            "file is larger than {} MB",
            MAX_BYTES / (1024 * 1024)
        ))
    };
    // The shell sends base64 (`dataB64`); a number array (`bytes`) is
    // accepted for tests and older callers.
    if let Some(b64) = args.get("dataB64").and_then(Value::as_str) {
        if b64.len() / 4 * 3 > MAX_BYTES + 3 {
            return Err(too_big());
        }
        let data = super::b64_decode(b64.trim())
            .map_err(|_| WireError::validation("dataB64 is not valid base64"))?;
        if data.len() > MAX_BYTES {
            return Err(too_big());
        }
        return Ok(data);
    }
    let arr = args
        .get("bytes")
        .and_then(Value::as_array)
        .ok_or_else(|| WireError::validation("missing argument: dataB64"))?;
    if arr.len() > MAX_BYTES {
        return Err(too_big());
    }
    arr.iter()
        .map(|v| {
            v.as_u64()
                .filter(|b| *b <= 255)
                .map(|b| b as u8)
                .ok_or_else(|| WireError::validation("bytes must be 0..255"))
        })
        .collect()
}

enum Parent {
    Entry,
    Note,
}

impl Parent {
    fn table(&self) -> &'static str {
        match self {
            Parent::Entry => "entries",
            Parent::Note => "notes",
        }
    }
    fn media_table(&self) -> &'static str {
        match self {
            Parent::Entry => "media",
            Parent::Note => "note_media",
        }
    }
    fn fk(&self) -> &'static str {
        match self {
            Parent::Entry => "entry_id",
            Parent::Note => "note_id",
        }
    }
}

/// `media_upload {entryId, filename, mime, bytes, caption?}`.
pub fn media_upload(
    store: &Store,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    upload(store, media_dir, args, Parent::Entry, "entryId", None)
}

/// `recordings_upload {entryId, filename, mime, dataB64, durationSeconds,
/// audioFormat}`: the audio is stored and pushed like any entry attachment,
/// and its `voice_recordings` row lands in the same transaction. The desktop
/// receives the audio file as an attachment of the entry.
pub fn recordings_upload(
    store: &Store,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    let duration = args
        .get("durationSeconds")
        .and_then(Value::as_f64)
        .filter(|d| d.is_finite() && *d >= 0.0)
        .unwrap_or(0.0);
    let format = args
        .get("audioFormat")
        .and_then(Value::as_str)
        .map(|f| f.chars().take(16).collect::<String>())
        .filter(|f| !f.is_empty())
        .unwrap_or_else(|| "webm".to_string());
    upload(
        store,
        media_dir,
        args,
        Parent::Entry,
        "entryId",
        Some((duration, format)),
    )
}

/// `notes_media_upload {noteId, filename, mime, bytes}`.
pub fn notes_media_upload(
    store: &Store,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    upload(store, media_dir, args, Parent::Note, "noteId", None)
}

fn upload(
    store: &Store,
    media_dir: Option<&std::path::Path>,
    args: &Value,
    parent: Parent,
    id_key: &str,
    recording: Option<(f64, String)>,
) -> Result<Value, WireError> {
    let dir = media_dir.ok_or_else(|| WireError::internal("no media directory configured"))?;
    let parent_id = args
        .get(id_key)
        .and_then(Value::as_i64)
        .ok_or_else(|| WireError::validation(format!("missing argument: {id_key}")))?;
    let filename = clean_filename(args.get("filename").and_then(Value::as_str).unwrap_or(""));
    let mime = args
        .get("mime")
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    let caption = args
        .get("caption")
        .and_then(Value::as_str)
        .map(|c| c.chars().take(500).collect::<String>());
    let data = bytes_arg(args)?;
    if data.is_empty() {
        return Err(WireError::validation("the file is empty"));
    }

    let mut guard = store.conn();
    let exists: bool = guard
        .query_row(
            &format!(
                "SELECT 1 FROM {} WHERE id = ?1 AND deleted_at IS NULL",
                parent.table()
            ),
            [parent_id],
            |_| Ok(()),
        )
        .is_ok();
    if !exists {
        return Err(WireError::not_found(match parent {
            Parent::Entry => "Entry not found",
            Parent::Note => "Note not found",
        }));
    }

    let media_type = media_type_for(&mime);
    let uuid: String = guard
        .query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
        .map_err(WireError::from)?;
    let rel = format!(
        "{}/{}.{}",
        subdir_for(media_type),
        uuid,
        extension(&filename, &mime)
    );
    let path = dir.join(&rel);
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)
            .map_err(|e| WireError::internal(format!("could not create media folder: {e}")))?;
    }
    std::fs::write(&path, &data)
        .map_err(|e| WireError::internal(format!("could not save the file: {e}")))?;

    let result = (|| -> Result<Value, WireError> {
        let tx = guard.transaction().map_err(WireError::from)?;
        let storage_path = format!("media/{rel}");
        let row_id = match parent {
            Parent::Entry => {
                tx.execute(
                    "INSERT INTO media (uuid, entry_id, filename, media_type, file_size, \
                     storage_path, caption, is_inline) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)",
                    rusqlite::params![
                        uuid,
                        parent_id,
                        filename,
                        media_type,
                        data.len() as i64,
                        storage_path,
                        caption
                    ],
                )
                .map_err(WireError::from)?;
                tx.last_insert_rowid()
            }
            Parent::Note => {
                tx.execute(
                    "INSERT INTO note_media (uuid, note_id, filename, media_type, file_size, \
                     storage_path, caption) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        uuid,
                        parent_id,
                        filename,
                        media_type,
                        data.len() as i64,
                        storage_path,
                        caption
                    ],
                )
                .map_err(WireError::from)?;
                tx.last_insert_rowid()
            }
        };
        // Queue the push (same transaction as the row).
        tx.execute(
            "INSERT INTO media_files (uuid, size, storage_path, media_type, status, local_path) \
             VALUES (?1, ?2, ?3, ?4, 'upload', ?5)",
            rusqlite::params![
                uuid,
                data.len() as i64,
                rel,
                media_type,
                path.to_string_lossy()
            ],
        )
        .map_err(WireError::from)?;
        let created_at: String = tx
            .query_row(
                &format!(
                    "SELECT created_at FROM {} WHERE id = ?1",
                    parent.media_table()
                ),
                [row_id],
                |r| r.get(0),
            )
            .map_err(WireError::from)?;
        if let Some((duration, format)) = &recording {
            tx.execute(
                "INSERT INTO voice_recordings (uuid, entry_id, media_id, duration_seconds, \
                 audio_format) VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4)",
                rusqlite::params![parent_id, row_id, duration, format],
            )
            .map_err(WireError::from)?;
            let rec_id = tx.last_insert_rowid();
            tx.commit().map_err(WireError::from)?;
            return Ok(json!({
                "id": rec_id,
                "entry_id": parent_id,
                "media_id": row_id,
                "duration_seconds": duration,
                "audio_format": format,
                "created_at": crate::util::iso_ts(&created_at),
            }));
        }
        tx.commit().map_err(WireError::from)?;
        Ok(json!({
            "id": row_id,
            parent.fk(): parent_id,
            "uuid": uuid,
            "filename": filename,
            "media_type": media_type,
            "file_size": data.len(),
            "caption": caption,
            "created_at": created_at,
        }))
    })();
    if result.is_err() {
        // The row never committed: don't leave an orphan file behind.
        if let Err(e) = std::fs::remove_file(&path) {
            eprintln!("media upload: could not remove {}: {e}", path.display());
        }
    }
    result
}

/// Push every queued phone capture to the desktop. A file whose parent the
/// desktop doesn't know yet (or any other failure) stays queued for the next
/// run; one bad file never fails the sync. Returns the number stored.
pub(crate) fn push_pending(store: &Store, engine: &mut Engine) -> Result<u64, WireError> {
    let queued: Vec<(String, String)> = {
        let conn = store.conn();
        let mut stmt = conn
            .prepare(
                "SELECT uuid, local_path FROM media_files \
                 WHERE status = 'upload' AND local_path IS NOT NULL ORDER BY rowid",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(WireError::from)?;
        rows.filter_map(Result::ok).collect()
    };
    let mut stored = 0u64;
    for (uuid, local_path) in queued {
        match push_one(store, engine, &uuid, &local_path) {
            Ok(true) => stored += 1,
            Ok(false) => {}
            Err(e) => {
                let conn = store.conn();
                // 409 = the parent isn't on the desktop yet: retry next run.
                // Any other 4xx (unsupported type, too large) will never
                // succeed — keep the phone's copy and stop retrying.
                let rejected = e.detail.starts_with("desktop said 4")
                    && !e.detail.starts_with("desktop said 409");
                let note = if rejected {
                    if let Err(db) = conn.execute(
                        "UPDATE media_files SET status = 'local' WHERE uuid = ?1",
                        [&uuid],
                    ) {
                        eprintln!("media push: could not park {uuid}: {db}");
                    }
                    format!("not sent to the desktop: {}", e.detail)
                } else {
                    format!("deferred: {}", e.detail)
                };
                if let Err(db) =
                    super::log_sync(&conn, "push", "media", 0, &format!("{uuid} {note}"))
                {
                    eprintln!("media push: could not log: {}", db.detail);
                }
            }
        }
    }
    Ok(stored)
}

/// Returns Ok(false) when the file is gone for good (row deleted locally).
fn push_one(
    store: &Store,
    engine: &mut Engine,
    uuid: &str,
    local_path: &str,
) -> Result<bool, WireError> {
    // Which parent, and its sync identity.
    let parent: Option<(&str, String, String, Option<String>, String)> = {
        let conn = store.conn();
        conn.query_row(
            "SELECT e.uuid, m.filename, m.media_type, m.caption FROM media m \
             JOIN entries e ON e.id = m.entry_id WHERE m.uuid = ?1",
            [uuid],
            |r| Ok(("entry_uuid", r.get(0)?, r.get(1)?, r.get(3)?, r.get(2)?)),
        )
        .or_else(|_| {
            conn.query_row(
                "SELECT n.uuid, m.filename, m.media_type, m.caption FROM note_media m \
                 JOIN notes n ON n.id = m.note_id WHERE m.uuid = ?1",
                [uuid],
                |r| Ok(("note_uuid", r.get(0)?, r.get(1)?, r.get(3)?, r.get(2)?)),
            )
        })
        .ok()
    };
    let Some((parent_key, parent_uuid, filename, caption, _media_type)) = parent else {
        // The media row was deleted on the phone: nothing to push.
        let conn = store.conn();
        conn.execute("DELETE FROM media_files WHERE uuid = ?1", [uuid])
            .map_err(WireError::from)?;
        if let Err(e) = std::fs::remove_file(local_path) {
            eprintln!("media push: could not remove {local_path}: {e}");
        }
        return Ok(false);
    };
    let data = std::fs::read(local_path)
        .map_err(|e| WireError::internal(format!("could not read {local_path}: {e}")))?;
    let mime = super::media::mime_for(std::path::Path::new(local_path));
    let meta = json!({
        parent_key: parent_uuid,
        "size": data.len(),
        "sha256": crypto::sha256_hex(&data),
        "filename": filename,
        "mime": mime,
        "caption": caption,
    });

    let mut offset = 0usize;
    let mut last = json!({});
    loop {
        let end = (offset + CHUNK).min(data.len());
        let chunk = &data[offset..end];
        let mut payload = json!({
            "uuid": uuid,
            "offset": offset,
            "chunk_b64": super::b64_encode(chunk),
            "chunk_sha256": crypto::sha256_hex(chunk),
        });
        if offset == 0 {
            payload["meta"] = meta.clone();
        }
        last = engine.call("media/push", &payload)?;
        match last.get("status").and_then(Value::as_str) {
            Some("partial") => {
                offset = end;
                if offset >= data.len() {
                    return Err(WireError::internal(
                        "desktop wanted more bytes than the file has",
                    ));
                }
            }
            Some("stored") | Some("duplicate") => break,
            other => {
                return Err(WireError::internal(format!(
                    "unexpected media push status: {other:?}"
                )))
            }
        }
    }

    let conn = store.conn();
    conn.execute(
        "UPDATE media_files SET status = 'local', updated_at = CURRENT_TIMESTAMP WHERE uuid = ?1",
        [uuid],
    )
    .map_err(WireError::from)?;
    if let Some(rid) = last.get("id").and_then(Value::as_i64) {
        let table = if parent_key == "entry_uuid" {
            "media"
        } else {
            "note_media"
        };
        // remote_id is UNIQUE: only adopt it when nothing else holds it yet.
        conn.execute(
            &format!(
                "UPDATE {table} SET remote_id = ?1 WHERE uuid = ?2 AND remote_id IS NULL \
                 AND NOT EXISTS (SELECT 1 FROM {table} WHERE remote_id = ?1)"
            ),
            rusqlite::params![rid, uuid],
        )
        .map_err(WireError::from)?;
    }
    Ok(true)
}
