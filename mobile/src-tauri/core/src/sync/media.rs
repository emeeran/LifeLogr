//! Media transfer (E4, pull side): manifest reconcile + on-demand file pull.
//!
//! The desktop's raw media route returns a whole file per request
//! (`GET /media/pull/{uuid}`, HMAC-proof authenticated, no ranges), so the
//! phone pulls files **lazily** — smallest-first under a byte budget via
//! `sync_media_sync_files`, or one explicit `sync_media_pull` — and records
//! each in `media_files`. Phone→desktop media push (1 MiB chunks, sha256,
//! resume) rides the capture flows of Phase D, which produce the files.

use serde_json::{json, Value};

use super::crypto;
use super::transport::SyncTransport;
use super::Engine;
use crate::error::WireError;
use crate::store::Store;

/// Pull the desktop's media manifest and reconcile the local file list.
/// Rows are keyed by uuid; a changed `storage_path` resets the file to
/// `missing` (the desktop re-uploaded a new version). Returns the count of
/// files now pending.
pub(crate) fn reconcile_manifest(store: &Store, engine: &mut Engine) -> Result<u64, WireError> {
    // Page until the desktop stops returning next_after_id: a large library
    // must not be held in one response, and pruning below needs the full list.
    let mut items: Vec<Value> = Vec::new();
    let mut after_id: Option<i64> = None;
    loop {
        let payload = match after_id {
            Some(id) => json!({ "after_id": id }),
            None => json!({}),
        };
        let resp = engine.call("media/manifest", &payload)?;
        items.extend(
            resp.get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        );
        match resp.get("next_after_id").and_then(Value::as_i64) {
            Some(id) => after_id = Some(id),
            None => break,
        }
    }
    {
        let conn = store.conn();
        for item in &items {
            let uuid = item.get("uuid").and_then(Value::as_str).unwrap_or("");
            let size = item.get("size").and_then(Value::as_i64).unwrap_or(0);
            let storage_path = item
                .get("storage_path")
                .and_then(Value::as_str)
                .unwrap_or("");
            let media_type = item.get("media_type").and_then(Value::as_str).unwrap_or("");
            if uuid.is_empty() || storage_path.is_empty() {
                continue;
            }
            conn.execute(
                "INSERT INTO media_files (uuid, size, storage_path, media_type, status) \
                 VALUES (?1, ?2, ?3, ?4, 'missing') \
                 ON CONFLICT(uuid) DO UPDATE SET \
                   size = excluded.size, media_type = excluded.media_type, \
                   storage_path = excluded.storage_path, \
                   status = CASE WHEN media_files.status IN ('upload', 'local') \
                                 THEN media_files.status \
                                 WHEN media_files.storage_path != excluded.storage_path \
                                 THEN 'missing' ELSE media_files.status END",
                rusqlite::params![uuid, size, storage_path, media_type],
            )
            .map_err(WireError::from)?;
        }
        // Drop bookkeeping for files the desktop no longer lists.
        let listed: Vec<String> = items
            .iter()
            .filter_map(|i| i.get("uuid").and_then(Value::as_str).map(str::to_string))
            .collect();
        prune_gone(&conn, &listed)?;
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM media_files WHERE status = 'missing'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(n as u64)
    }
}

fn prune_gone(conn: &rusqlite::Connection, listed: &[String]) -> Result<(), WireError> {
    let mut stmt = conn
        // Phone originals (upload/local) are not the desktop's to prune.
        .prepare("SELECT uuid FROM media_files WHERE status NOT IN ('upload', 'local')")
        .map_err(WireError::from)?;
    let stored: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .map_err(WireError::from)?
        .filter_map(Result::ok)
        .collect();
    for uuid in stored {
        if !listed.contains(&uuid) {
            conn.execute("DELETE FROM media_files WHERE uuid = ?1", [uuid])
                .map_err(WireError::from)?;
        }
    }
    Ok(())
}

/// File bookkeeping status for the storage meter (G3) and the sync UI.
pub fn status(store: &Store) -> Result<Value, WireError> {
    let conn = store.conn();
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM media_files", [], |r| r.get(0))
        .unwrap_or(0);
    let ready: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_files WHERE status = 'ready'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let missing_bytes: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(size), 0) FROM media_files WHERE status = 'missing'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let ready_bytes: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(size), 0) FROM media_files WHERE status = 'ready'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    Ok(json!({
        "total": total,
        "ready": ready,
        "missing": total - ready,
        "ready_bytes": ready_bytes,
        "missing_bytes": missing_bytes,
    }))
}

/// Pull one file by uuid (explicit, e.g. the viewer opening a media row).
pub fn pull_file(
    store: &Store,
    transport: &dyn SyncTransport,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    let uuid = args
        .get("uuid")
        .and_then(Value::as_str)
        .ok_or_else(|| WireError::validation("uuid is required"))?;
    let dir = media_dir.ok_or_else(|| WireError::internal("no media directory configured"))?;
    let mut engine = Engine::open(store, transport)?;
    pull_one(store, &mut engine, transport, dir, uuid)?;
    Ok(json!({ "uuid": uuid, "status": "ready" }))
}

/// Budgeted pull: pending files, smallest-first, until `maxBytes` (default
/// 50 MiB) is spent. Returns how many files landed and how many failed.
///
/// One bad file must not sink the batch: the queue is smallest-first, so an
/// abort would retry the same file first every time and nothing behind it
/// would ever download. A per-file failure (HTTP error, size or digest
/// mismatch) is counted and skipped; only a transport failure — the desktop
/// is unreachable, so every remaining pull would time out too — ends the run.
pub fn sync_files(
    store: &Store,
    transport: &dyn SyncTransport,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    let max_bytes = args
        .get("maxBytes")
        .and_then(Value::as_i64)
        .unwrap_or(50 * 1024 * 1024);
    let dir = media_dir.ok_or_else(|| WireError::internal("no media directory configured"))?;
    let pending: Vec<(String, i64)> = {
        let conn = store.conn();
        let mut stmt = conn
            .prepare(
                "SELECT uuid, size FROM media_files WHERE status = 'missing' \
                 ORDER BY size LIMIT 200",
            )
            .map_err(WireError::from)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(WireError::from)?;
        rows.filter_map(Result::ok).collect()
    };
    let mut engine = Engine::open(store, transport)?;
    let mut pulled = 0u64;
    let mut failed = 0u64;
    let mut errors: Vec<String> = Vec::new();
    let mut spent = 0i64;
    for (uuid, size) in pending {
        if spent + size > max_bytes && pulled > 0 {
            break;
        }
        match pull_one(store, &mut engine, transport, dir, &uuid) {
            Ok(()) => {
                pulled += 1;
                spent += size;
            }
            Err(PullError::Transport(e)) => {
                // Nothing landed at all → surface it as the run's error;
                // otherwise report the partial progress.
                if pulled == 0 && failed == 0 {
                    return Err(e);
                }
                errors.push(e.detail);
                break;
            }
            Err(PullError::File(e)) => {
                failed += 1;
                if errors.len() < 3 {
                    errors.push(e.detail);
                }
            }
        }
        if spent >= max_bytes {
            break;
        }
    }
    Ok(json!({ "pulled": pulled, "bytes": spent, "failed": failed, "errors": errors }))
}

/// Why one pull failed: the link to the desktop (stop the batch) or this
/// one file (skip it, keep going).
enum PullError {
    Transport(WireError),
    File(WireError),
}

impl From<PullError> for WireError {
    fn from(e: PullError) -> Self {
        match e {
            PullError::Transport(e) | PullError::File(e) => e,
        }
    }
}

/// Pull one file: HMAC-proof headers, size verification, storage under the
/// app's media dir mirroring the desktop layout.
fn pull_one(
    store: &Store,
    engine: &mut Engine,
    transport: &dyn SyncTransport,
    media_dir: &std::path::Path,
    uuid: &str,
) -> Result<(), PullError> {
    let file = PullError::File;
    let (storage_path, expected_size) = {
        let conn = store.conn();
        conn.query_row(
            "SELECT storage_path, size FROM media_files WHERE uuid = ?1",
            [uuid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(|_| file(WireError::not_found("media file not in the manifest")))
    }?;
    let url = format!("{}/media/pull/{}", engine.base_url(), uuid);
    let headers = vec![
        (
            "X-Sync-Session".to_string(),
            engine.session_id().to_string(),
        ),
        ("X-Sync-Media-Proof".to_string(), engine.media_proof(uuid)),
    ];
    let (status, _ctype, resp_headers, bytes) = transport
        .get_binary(&url, &headers)
        .map_err(|e| PullError::Transport(WireError::internal(format!("sync transport: {e}"))))?;
    if status == 401 {
        // Session expired / device revoked: every other pull would fail too.
        return Err(PullError::Transport(WireError::internal(
            "media pull refused (401) — reconnect to the desktop",
        )));
    }
    if !(200..300).contains(&status) {
        return Err(file(WireError::internal(format!(
            "media pull failed: {status}"
        ))));
    }
    if expected_size > 0 && bytes.len() as i64 != expected_size {
        return Err(file(WireError::conflict(format!(
            "media size mismatch: expected {expected_size}, got {}",
            bytes.len()
        ))));
    }
    // Integrity: the desktop sends the blob's sha256 (protocol §media).
    // A corrupted/injected body is refused, not stored as a good file.
    if let Some((_, expected_digest)) = resp_headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("x-sync-media-sha256"))
    {
        let actual = crypto::sha256_hex(&bytes);
        if actual != expected_digest.to_ascii_lowercase() {
            return Err(file(WireError::conflict(
                "media digest mismatch — the transfer was corrupted; retrying",
            )));
        }
    }
    // The storage_path is relative (desktop layout: <type>/<file>); never
    // trust it blindly — reject anything that escapes the media dir.
    let rel = std::path::Path::new(&storage_path);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(file(WireError::internal(
            "media storage_path escapes the media dir",
        )));
    }
    let dest = media_dir.join(rel);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| file(WireError::internal(format!("media dir create failed: {e}"))))?;
    }
    std::fs::write(&dest, &bytes)
        .map_err(|e| file(WireError::internal(format!("media write failed: {e}"))))?;
    {
        let conn = store.conn();
        conn.execute(
            "UPDATE media_files SET status = 'ready', local_path = ?1, \
             updated_at = CURRENT_TIMESTAMP WHERE uuid = ?2",
            rusqlite::params![dest.to_string_lossy(), uuid],
        )
        .map_err(|e| file(WireError::from(e)))?;
    }
    Ok(())
}

// ── Serving and saving (the shell's media:// protocol + "Download") ─────────

/// The file behind a phone media row (`media.id`): a pulled copy, a file
/// captured on this phone, or — first time it is opened — a fresh pull from
/// the desktop. Returns `{ path, mime, filename }`.
pub fn locate(
    store: &Store,
    transport: &dyn SyncTransport,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    // `{id}` = entry media; `{noteMediaId}` = note media; `{uuid}` = either
    // (the portable /api/v1/media/u/<uuid>/file form bodies embed).
    let row = |sql: &str, key: rusqlite::types::Value| {
        store
            .conn()
            .query_row(sql, [key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .ok()
    };
    let found_row: Option<(Option<String>, String, String)> =
        if let Some(id) = args.get("id").and_then(Value::as_i64) {
            row(
                "SELECT uuid, storage_path, filename FROM media WHERE id = ?1",
                id.into(),
            )
        } else if let Some(id) = args.get("noteMediaId").and_then(Value::as_i64) {
            row(
                "SELECT uuid, storage_path, filename FROM note_media WHERE id = ?1",
                id.into(),
            )
        } else if let Some(u) = args.get("uuid").and_then(Value::as_str) {
            let u = u.to_ascii_lowercase();
            row(
                "SELECT uuid, storage_path, filename FROM media WHERE uuid = ?1",
                u.clone().into(),
            )
            .or_else(|| {
                row(
                    "SELECT uuid, storage_path, filename FROM note_media WHERE uuid = ?1",
                    u.into(),
                )
            })
        } else {
            return Err(WireError::validation("id, noteMediaId or uuid is required"));
        };
    let (uuid, storage_path, filename) =
        found_row.ok_or_else(|| WireError::not_found("media not found"))?;
    let found = |p: std::path::PathBuf| {
        json!({
            "path": p.to_string_lossy(),
            "mime": mime_for(&p),
            "filename": filename,
        })
    };
    if let Some(p) = local_copy(store, media_dir, uuid.as_deref(), &storage_path) {
        return Ok(found(p));
    }
    // Not on the phone yet — fetch it now if the desktop listed it.
    let uuid = uuid.ok_or_else(|| WireError::not_found("media file is not on this phone"))?;
    let listed = store
        .conn()
        .query_row("SELECT 1 FROM media_files WHERE uuid = ?1", [&uuid], |_| {
            Ok(())
        })
        .is_ok();
    if !listed {
        return Err(WireError::not_found(
            "this attachment isn't available from the desktop — sync and try again",
        ));
    }
    let dir = media_dir.ok_or_else(|| WireError::internal("no media directory configured"))?;
    let mut engine = Engine::open(store, transport)?;
    pull_one(store, &mut engine, transport, dir, &uuid)?;
    local_copy(store, media_dir, Some(&uuid), &storage_path)
        .map(found)
        .ok_or_else(|| WireError::internal("media pulled but not found on disk"))
}

/// Copy a media file into `destDir/LifeSuvadi/` under its original name (made
/// unique), for the viewer's Download. Returns `{ path }`.
pub fn save(
    store: &Store,
    transport: &dyn SyncTransport,
    media_dir: Option<&std::path::Path>,
    args: &Value,
) -> Result<Value, WireError> {
    let dest_root = args
        .get("destDir")
        .and_then(Value::as_str)
        .filter(|d| !d.is_empty())
        .ok_or_else(|| WireError::validation("destDir is required"))?;
    let found = locate(store, transport, media_dir, args)?;
    let src = std::path::PathBuf::from(found["path"].as_str().unwrap_or_default());
    let dest_dir = std::path::Path::new(dest_root).join("LifeSuvadi");
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| WireError::internal(format!("can't create {}: {e}", dest_dir.display())))?;
    let name = safe_file_name(found["filename"].as_str().unwrap_or(""), &src);
    let dest = unique_path(&dest_dir, &name);
    std::fs::copy(&src, &dest)
        .map_err(|e| WireError::internal(format!("can't save to {}: {e}", dest.display())))?;
    Ok(json!({ "path": dest.to_string_lossy() }))
}

/// A pulled copy (media_files) or a phone-captured file, if one exists.
fn local_copy(
    store: &Store,
    media_dir: Option<&std::path::Path>,
    uuid: Option<&str>,
    storage_path: &str,
) -> Option<std::path::PathBuf> {
    if let Some(uuid) = uuid {
        let pulled: Option<String> = store
            .conn()
            .query_row(
                "SELECT local_path FROM media_files \
                 WHERE uuid = ?1 AND status IN ('ready', 'upload', 'local')",
                [uuid],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        if let Some(p) = pulled.map(std::path::PathBuf::from) {
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let dir = media_dir?;
    let rel = std::path::Path::new(storage_path);
    if storage_path.is_empty()
        || rel.is_absolute()
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    // Phone captures are stored as `media/<type>/<file>` under the app dir;
    // pulled files mirror the desktop's `<type>/<file>` under the media dir.
    [dir.parent().map(|p| p.join(rel)), Some(dir.join(rel))]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

/// A bare file name: the row's original name, else the stored one.
fn safe_file_name(original: &str, src: &std::path::Path) -> String {
    let base = original
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .trim_start_matches('.');
    if base.is_empty() {
        src.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "attachment".into())
    } else {
        base.to_string()
    }
}

/// `dir/name`, or `dir/stem (2).ext` … if that is taken.
fn unique_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = std::path::Path::new(name);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (2..1000)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|c| !c.exists())
        .unwrap_or(first)
}

/// Content type from the extension (the webview keys image/audio/video
/// handling off it).
pub fn mime_for(path: &std::path::Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "webm" => "video/webm",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "pdf" => "application/pdf",
        "txt" | "md" => "text/plain",
        _ => "application/octet-stream",
    }
}
