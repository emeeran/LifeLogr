//! `media://` custom protocol — how the webview renders media on-device.
//!
//! On Android the webview addresses it as `http://media.localhost/<path>`.
//! Routes: `/thumb/{id}`, `/file/{id}`, `/note/{noteId}/{mediaId}`,
//! `/recording/{id}` (resolves to the recording's media row).
//!
//! Memory discipline (OOM history): `thumb` is the small path grids use;
//! `file` honors HTTP Range so audio/video seek without full-buffer reads —
//! full blobs load only on explicit open.

use std::io::{Read, Seek, SeekFrom};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::AppHandle;
use tauri::Manager;

use crate::state::AppState;
use crate::store::media;

const RANGE_CHUNK_FALLBACK: u64 = 1 << 20; // 1 MiB when no explicit end

pub fn handle(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let state = app.state::<AppState>();
    let path = request.uri().path().trim_start_matches('/').to_string();
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(String::from);

    let response = route(&state, &path, range.as_deref());
    response.unwrap_or_else(|e| {
        log::warn!("media protocol: {path}: {e}");
        text_response(StatusCode::NOT_FOUND, &e.to_string())
    })
}

fn route(state: &AppState, path: &str, range: Option<&str>) -> Result<Response<Vec<u8>>, crate::error::CommandError> {
    let conn = state.db.lock().unwrap();
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    match segments.as_slice() {
        ["thumb", id] => {
            let id: i64 = id.parse().map_err(|_| crate::error::CommandError::invalid("bad id"))?;
            let thumb = media::thumb_path(&conn, &state.data_dir, id)?;
            match thumb {
                Some(p) if p.exists() => file_response(&p, "image/webp", None),
                _ => Err(crate::error::CommandError::not_found("thumbnail")),
            }
        }
        ["file", id] | ["recording", id] => {
            let id: i64 = id.parse().map_err(|_| crate::error::CommandError::invalid("bad id"))?;
            let (p, mime) = media::open_blob(&conn, &state.data_dir, id)?;
            file_response(&p, &mime, range)
        }
        // Note media: storage_path is relative to the data dir, same layout.
        ["note", _note_id, media_id] => {
            let id: i64 = media_id
                .parse()
                .map_err(|_| crate::error::CommandError::invalid("bad id"))?;
            let rel: String = conn
                .query_row(
                    "SELECT storage_path FROM note_media WHERE id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .map_err(|_| crate::error::CommandError::not_found("note media"))?;
            let p = state.data_dir.join(rel);
            file_response(&p, "application/octet-stream", range)
        }
        _ => Err(crate::error::CommandError::not_found("media route")),
    }
}

fn file_response(
    path: &std::path::Path,
    mime: &str,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, crate::error::CommandError> {
    let mut f = std::fs::File::open(path).map_err(|e| crate::error::CommandError::Store(e.to_string()))?;
    let total = f.metadata().map_err(|e| crate::error::CommandError::Store(e.to_string()))?.len();

    let (start, end) = match range.and_then(parse_range) {
        Some((s, e)) => (s, e.unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))),
        None => (0, total.saturating_sub(1)),
    };
    if start >= total || end < start {
        return Ok(text_response(StatusCode::RANGE_NOT_SATISFIABLE, "bad range"));
    }
    let len = end - start + 1;
    // Cap single reads so a huge explicit range can't balloon memory — the
    // client will issue follow-up ranges.
    let read_len = len.min(8 * RANGE_CHUNK_FALLBACK);
    f.seek(SeekFrom::Start(start))
        .map_err(|e| crate::error::CommandError::Store(e.to_string()))?;
    let mut buf = vec![0u8; read_len as usize];
    f.read_exact(&mut buf)
        .map_err(|e| crate::error::CommandError::Store(e.to_string()))?;

    let mut resp = Response::new(buf);
    *resp.status_mut() = if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    headers.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    headers.insert(
        header::CONTENT_RANGE,
        format!("bytes {start}-{end}/{total}").parse().unwrap(),
    );
    Ok(resp)
}

/// Parse "bytes=start-end" (end optional).
fn parse_range(v: &str) -> Option<(u64, Option<u64>)> {
    let rest = v.strip_prefix("bytes=")?;
    let (s, e) = rest.split_once('-')?;
    let start = s.trim().parse().ok()?;
    let end = e.trim().parse().ok();
    Some((start, end))
}

fn text_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    let mut resp = Response::new(msg.as_bytes().to_vec());
    *resp.status_mut() = status;
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, "text/plain".parse().unwrap());
    resp
}
