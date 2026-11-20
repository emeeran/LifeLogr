//! Media + note media + voice recordings — upload, thumbnails, timeline.
//!
//! Data-safety (AGENTS.md): the DB row insert is the commit boundary — files
//! are unlinked only AFTER a failed insert rolls back, never before a
//! successful delete commit. Media at rest is plaintext on mobile until the
//! P4 pairing transfers the desktop SECRET_KEY (encrypted media parity).

use std::io::Cursor;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use super::outbox;
use super::types::{now_ts, ts_to_iso};
use crate::error::CommandError;

pub const MAX_MEDIA_SIZE: usize = 26_214_400; // 25 MB, desktop CHECK parity
const THUMB_MAX_DIM: u32 = 640;

#[derive(Debug, Clone, serde::Serialize)]
pub struct MediaResponse {
    pub id: i64,
    pub entry_id: i64,
    pub filename: String,
    pub media_type: String,
    pub file_size: i64,
    pub caption: Option<String>,
    pub created_at: String,
}

#[derive(Debug, serde::Serialize)]
pub struct MediaTimelineItem {
    #[serde(flatten)]
    pub media: MediaResponse,
    pub entry_date: String,
    pub entry_title: Option<String>,
}

#[derive(Debug, serde::Serialize)]
pub struct MediaTimelineResponse {
    pub items: Vec<MediaTimelineItem>,
    pub total: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct VoiceRecordingResponse {
    pub id: i64,
    pub entry_id: i64,
    pub media_id: i64,
    pub duration_seconds: f64,
    pub audio_format: String,
    pub created_at: String,
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/// Media type segment from a MIME type (desktop layout: media/{type}s/).
fn type_segment(mime: &str) -> String {
    let main = mime.split('/').next().unwrap_or("file");
    match main {
        "image" | "video" | "audio" => main.to_string(),
        _ => "file".to_string(),
    }
}

fn ext_from(filename: &str, mime: &str) -> String {
    let lower = filename.to_lowercase();
    if let Some(dot) = lower.rfind('.') {
        let ext = &lower[dot + 1..];
        if !ext.is_empty() && ext.len() <= 5 {
            return ext.to_string();
        }
    }
    mime.split('/').nth(1).map(|s| s.split(';').next().unwrap_or("bin").to_string()).unwrap_or_else(|| "bin".into())
}

pub fn upload(
    conn: &Connection,
    data_dir: &Path,
    entry_id: i64,
    filename: &str,
    mime: &str,
    bytes: &[u8],
    caption: Option<&str>,
) -> Result<MediaResponse, CommandError> {
    if bytes.len() > MAX_MEDIA_SIZE {
        return Err(CommandError::invalid("file exceeds the 25 MB media limit"));
    }
    let exists: Option<i64> = conn
        .query_row("SELECT 1 FROM entries WHERE id = ?1", params![entry_id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Err(CommandError::not_found("entry"));
    }
    let media_type = type_segment(mime);
    let uuid = uuid::Uuid::new_v4().to_string();
    let ext = ext_from(filename, mime);
    let rel_dir = format!("media/{media_type}s");
    let rel_path = format!("{rel_dir}/{uuid}.{ext}");
    let abs = data_dir.join(&rel_path);
    std::fs::create_dir_all(data_dir.join(&rel_dir)).map_err(|e| CommandError::Store(e.to_string()))?;
    std::fs::write(&abs, bytes).map_err(|e| CommandError::Store(format!("write failed: {e}")))?;

    let created = insert_media_row(conn, entry_id, filename, &media_type, bytes.len() as i64, &rel_path, caption);
    if created.is_err() {
        // Roll back the file — the row is the commit boundary.
        let _ = std::fs::remove_file(&abs);
        return Err(created.unwrap_err());
    }
    let id = created.unwrap();

    // Thumbnail for decodable images; 'absent' keeps the UI on the full file
    // (HEIC etc. — Android WebView decodes them natively).
    let thumb_state = if media_type == "image" {
        match generate_thumb(data_dir, &abs, &uuid) {
            Ok(_) => "ready",
            Err(_) => "absent",
        }
    } else {
        "absent"
    };
    let _ = conn.execute(
        "UPDATE media SET thumb_state = ?1 WHERE id = ?2",
        params![thumb_state, id],
    );

    outbox::enqueue_op(conn, "media", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    get(conn, id)
}

fn insert_media_row(
    conn: &Connection,
    entry_id: i64,
    filename: &str,
    media_type: &str,
    file_size: i64,
    rel_path: &str,
    caption: Option<&str>,
) -> Result<i64, CommandError> {
    let uuid = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO media (uuid, entry_id, filename, media_type, file_size, storage_path, caption)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![uuid, entry_id, filename, media_type, file_size, rel_path, caption],
    )?;
    Ok(conn.last_insert_rowid())
}

/// ≤640px WebP thumbnail under media/thumbs/<uuid>.webp.
fn generate_thumb(data_dir: &Path, src: &Path, uuid: &str) -> Result<PathBuf, CommandError> {
    let img = image::ImageReader::open(src)
        .map_err(|e| CommandError::Store(e.to_string()))?
        .decode()
        .map_err(|e| CommandError::Store(e.to_string()))?;
    let thumb = img.thumbnail(THUMB_MAX_DIM, THUMB_MAX_DIM);
    let mut bytes = Vec::new();
    thumb
        .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::WebP)
        .map_err(|e| CommandError::Store(e.to_string()))?;
    let dest = data_dir.join("media").join("thumbs").join(format!("{uuid}.webp"));
    std::fs::write(&dest, bytes).map_err(|e| CommandError::Store(e.to_string()))?;
    Ok(dest)
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const MEDIA_COLS: &str = "id, entry_id, filename, media_type, file_size, caption, created_at";

fn map_media(r: &rusqlite::Row) -> rusqlite::Result<MediaResponse> {
    Ok(MediaResponse {
        id: r.get(0)?,
        entry_id: r.get(1)?,
        filename: r.get(2)?,
        media_type: r.get(3)?,
        file_size: r.get(4)?,
        caption: r.get(5)?,
        created_at: ts_to_iso(&r.get::<_, String>(6)?),
    })
}

pub fn get(conn: &Connection, id: i64) -> Result<MediaResponse, CommandError> {
    let sql = format!("SELECT {MEDIA_COLS} FROM media WHERE id = ?1");
    conn.query_row(&sql, params![id], |r| map_media(r))
        .map_err(|_| CommandError::not_found("media"))
}

pub fn list_by_entry(conn: &Connection, entry_id: i64) -> Result<Vec<MediaResponse>, CommandError> {
    let sql = format!(
        "SELECT {MEDIA_COLS} FROM media WHERE entry_id = ?1 ORDER BY created_at, id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![entry_id], |r| map_media(r))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}

pub fn list_all(
    conn: &Connection,
    offset: i64,
    limit: i64,
    media_type: Option<&str>,
) -> Result<MediaTimelineResponse, CommandError> {
    let type_clause = media_type
        .map(|t| format!("AND m.media_type = '{t}'"))
        .unwrap_or_default();
    let total: i64 = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM media m JOIN entries e ON e.id = m.entry_id
             WHERE e.is_deleted = 0 {type_clause}"
        ),
        [],
        |r| r.get(0),
    )?;
    let sql = format!(
        "SELECT {cols}, e.entry_date, e.title FROM media m
         JOIN entries e ON e.id = m.entry_id
         WHERE e.is_deleted = 0 {type_clause}
         ORDER BY m.created_at DESC, m.id DESC LIMIT ?1 OFFSET ?2",
        cols = MEDIA_COLS
            .split(", ")
            .map(|c| format!("m.{c}"))
            .collect::<Vec<_>>()
            .join(", ")
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![limit, offset], |r| {
        let media = map_media(r)?;
        Ok(MediaTimelineItem {
            media,
            entry_date: r.get(7)?,
            entry_title: r.get(8)?,
        })
    })?;
    let items = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(MediaTimelineResponse { items, total })
}

/// Absolute path + mime for the media:// protocol handler.
pub fn open_blob(
    conn: &Connection,
    data_dir: &Path,
    id: i64,
) -> Result<(PathBuf, String), CommandError> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT storage_path, media_type FROM media WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (rel, media_type) = row.ok_or_else(|| CommandError::not_found("media"))?;
    let mime = match media_type.as_str() {
        "image" => "image/*",
        "video" => "video/*",
        "audio" => "audio/*",
        _ => "application/octet-stream",
    };
    Ok((data_dir.join(rel), mime.to_string()))
}

/// Thumbnail path for a media id (None when no thumb was generated).
pub fn thumb_path(conn: &Connection, data_dir: &Path, id: i64) -> Result<Option<PathBuf>, CommandError> {
    let uuid: Option<String> = conn
        .query_row("SELECT uuid FROM media WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    Ok(uuid.map(|u| data_dir.join("media").join("thumbs").join(format!("{u}.webp"))))
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

pub fn delete(conn: &Connection, data_dir: &Path, id: i64) -> Result<(), CommandError> {
    let row: Option<(String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT storage_path, uuid,
                    (SELECT uuid FROM voice_recordings vr WHERE vr.media_id = media.id)
             FROM media WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (rel, uuid, _rec_uuid) = row.ok_or_else(|| CommandError::not_found("media"))?;

    // Delete the recording row first (FK cascade handles media→vr is on
    // media.id, so removing media cascades to voice_recordings).
    conn.execute("DELETE FROM media WHERE id = ?1", params![id])?;
    outbox::enqueue_tombstone(conn, "media", id, uuid.as_deref(), None)?;
    if let Some(u) = uuid.as_deref() {
        outbox::enqueue_tombstone(conn, "voice_recordings", id, Some(u), None)?;
    }

    // Files only after the DB delete succeeded (commit boundary above).
    let abs = data_dir.join(&rel);
    if let Err(e) = std::fs::remove_file(&abs) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log::warn!("media delete: failed to unlink {}: {e}", abs.display());
        }
    }
    if let Some(u) = uuid.as_deref() {
        let thumb = data_dir.join("media").join("thumbs").join(format!("{u}.webp"));
        let _ = std::fs::remove_file(thumb);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Note media (inline images in notes)
// ---------------------------------------------------------------------------

#[derive(Debug, serde::Serialize)]
pub struct NoteMediaResponse {
    pub id: i64,
    pub note_id: i64,
    pub filename: String,
    pub media_type: String,
    pub file_size: i64,
    pub storage_path: String,
    pub caption: Option<String>,
    pub created_at: String,
}

pub fn note_media_upload(
    conn: &Connection,
    data_dir: &Path,
    note_id: i64,
    filename: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<NoteMediaResponse, CommandError> {
    if bytes.len() > MAX_MEDIA_SIZE {
        return Err(CommandError::invalid("file exceeds the 25 MB media limit"));
    }
    let exists: Option<i64> = conn
        .query_row("SELECT 1 FROM notes WHERE id = ?1", params![note_id], |r| r.get(0))
        .optional()?;
    if exists.is_none() {
        return Err(CommandError::not_found("note"));
    }
    let media_type = type_segment(mime);
    let uuid = uuid::Uuid::new_v4().to_string();
    let rel = format!("media/{media_type}s/{}.{}", uuid, ext_from(filename, mime));
    std::fs::create_dir_all(data_dir.join("media").join(format!("{media_type}s"))).map_err(|e| CommandError::Store(e.to_string()))?;
    std::fs::write(data_dir.join(&rel), bytes)
        .map_err(|e| CommandError::Store(format!("write failed: {e}")))?;
    let created = (|| -> Result<i64, CommandError> {
        conn.execute(
            "INSERT INTO note_media (uuid, note_id, filename, media_type, file_size, storage_path)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![uuid, note_id, filename, media_type, bytes.len() as i64, rel],
        )?;
        Ok(conn.last_insert_rowid())
    })();
    if let Err(e) = created {
        let _ = std::fs::remove_file(data_dir.join(&rel));
        return Err(e);
    }
    let id = created.unwrap();
    outbox::enqueue_op(conn, "note_media", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    let created_at = now_ts();
    Ok(NoteMediaResponse {
        id,
        note_id,
        filename: filename.to_string(),
        media_type,
        file_size: bytes.len() as i64,
        storage_path: rel,
        caption: None,
        created_at: ts_to_iso(&created_at),
    })
}

pub fn note_media_list(
    conn: &Connection,
    note_id: i64,
) -> Result<Vec<NoteMediaResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT id, note_id, filename, media_type, file_size, storage_path, caption, created_at
         FROM note_media WHERE note_id = ?1 ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![note_id], |r| {
        Ok(NoteMediaResponse {
            id: r.get(0)?,
            note_id: r.get(1)?,
            filename: r.get(2)?,
            media_type: r.get(3)?,
            file_size: r.get(4)?,
            storage_path: r.get(5)?,
            caption: r.get(6)?,
            created_at: ts_to_iso(&r.get::<_, String>(7)?),
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}

// ---------------------------------------------------------------------------
// Voice recordings (a Media row + a VoiceRecording row, desktop invariant)
// ---------------------------------------------------------------------------

pub fn recording_upload(
    conn: &Connection,
    data_dir: &Path,
    entry_id: i64,
    bytes: &[u8],
    duration_seconds: f64,
    audio_format: &str,
) -> Result<VoiceRecordingResponse, CommandError> {
    if bytes.len() > MAX_MEDIA_SIZE {
        return Err(CommandError::invalid("recording exceeds the 25 MB limit"));
    }
    let media = upload(
        conn,
        data_dir,
        entry_id,
        &format!("recording.{audio_format}"),
        &format!("audio/{audio_format}"),
        bytes,
        None,
    )?;
    let uuid = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO voice_recordings (uuid, entry_id, media_id, duration_seconds, audio_format)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![uuid, entry_id, media.id, duration_seconds, audio_format],
    )?;
    let id = conn.last_insert_rowid();
    outbox::enqueue_op(conn, "voice_recordings", "create", id, &serde_json::json!({"uuid": uuid}), None)?;
    let created_at: String = conn.query_row(
        "SELECT created_at FROM voice_recordings WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    Ok(VoiceRecordingResponse {
        id,
        entry_id,
        media_id: media.id,
        duration_seconds,
        audio_format: audio_format.to_string(),
        created_at: ts_to_iso(&created_at),
    })
}

pub fn recordings_list_by_entry(
    conn: &Connection,
    entry_id: i64,
) -> Result<Vec<VoiceRecordingResponse>, CommandError> {
    let mut stmt = conn.prepare(
        "SELECT id, entry_id, media_id, duration_seconds, audio_format, created_at
         FROM voice_recordings WHERE entry_id = ?1 ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![entry_id], |r| {
        Ok(VoiceRecordingResponse {
            id: r.get(0)?,
            entry_id: r.get(1)?,
            media_id: r.get(2)?,
            duration_seconds: r.get(3)?,
            audio_format: r.get(4)?,
            created_at: ts_to_iso(&r.get::<_, String>(5)?),
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(CommandError::from)
}
