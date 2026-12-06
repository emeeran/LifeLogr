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
                   status = CASE WHEN media_files.storage_path != excluded.storage_path \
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
        .prepare("SELECT uuid FROM media_files")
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
/// 50 MiB) is spent. Returns how many files landed.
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
    let mut spent = 0i64;
    for (uuid, size) in pending {
        if spent + size > max_bytes && pulled > 0 {
            break;
        }
        pull_one(store, &mut engine, transport, dir, &uuid)?;
        pulled += 1;
        spent += size;
        if spent >= max_bytes {
            break;
        }
    }
    Ok(json!({ "pulled": pulled, "bytes": spent }))
}

/// Pull one file: HMAC-proof headers, size verification, storage under the
/// app's media dir mirroring the desktop layout.
fn pull_one(
    store: &Store,
    engine: &mut Engine,
    transport: &dyn SyncTransport,
    media_dir: &std::path::Path,
    uuid: &str,
) -> Result<(), WireError> {
    let (storage_path, expected_size) = {
        let conn = store.conn();
        conn.query_row(
            "SELECT storage_path, size FROM media_files WHERE uuid = ?1",
            [uuid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(|_| WireError::not_found("media file not in the manifest"))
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
        .map_err(|e| WireError::internal(format!("sync transport: {e}")))?;
    if !(200..300).contains(&status) {
        return Err(WireError::internal(format!("media pull failed: {status}")));
    }
    if expected_size > 0 && bytes.len() as i64 != expected_size {
        return Err(WireError::conflict(format!(
            "media size mismatch: expected {expected_size}, got {}",
            bytes.len()
        )));
    }
    // Integrity: the desktop sends the blob's sha256 (protocol §media).
    // A corrupted/injected body is refused, not stored as a good file.
    if let Some((_, expected_digest)) = resp_headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("x-sync-media-sha256"))
    {
        let actual = crypto::sha256_hex(&bytes);
        if actual != expected_digest.to_ascii_lowercase() {
            return Err(WireError::conflict(
                "media digest mismatch — the transfer was corrupted; retrying",
            ));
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
        return Err(WireError::internal(
            "media storage_path escapes the media dir",
        ));
    }
    let dest = media_dir.join(rel);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| WireError::internal(format!("media dir create failed: {e}")))?;
    }
    std::fs::write(&dest, &bytes)
        .map_err(|e| WireError::internal(format!("media write failed: {e}")))?;
    {
        let conn = store.conn();
        conn.execute(
            "UPDATE media_files SET status = 'ready', local_path = ?1, \
             updated_at = CURRENT_TIMESTAMP WHERE uuid = ?2",
            rusqlite::params![dest.to_string_lossy(), uuid],
        )
        .map_err(WireError::from)?;
    }
    Ok(())
}
