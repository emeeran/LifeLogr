//! LifeSuvadi mobile shell — the Tauri v2 Android app.
//!
//! One typed wrapper per command in `frontend/src/api/mobile/router.ts`
//! (camelCase JS args map to snake_case parameters automatically), each
//! forwarding to `lifelogr_mobile_core::commands::dispatch` with the same
//! argument object the core's tests build — one code path, exercised on the
//! host in `mobile/src-tauri/core`.
//!
//! Compiles with the Android toolchain (`cargo tauri android build`, see
//! mobile/README.md — Phase B4); the core alone builds and tests anywhere.
//!
//! Mobile entry: Tauri's Android project calls into this crate as a JNI
//! library — `run()` is the `mobile_entry_point`. `src/main.rs` is the
//! desktop-dev entry calling the same function.

#![allow(clippy::needless_pass_by_value)] // tauri::State is cheap to take by value

use lifelogr_mobile_core::{commands::dispatch, Store, WireError};
use serde_json::{json, Value};
use tauri::{Manager, State};

type R = Result<Value, WireError>;

fn dispatch_via(store: &State<'_, Store>, command: &str, args: Value) -> R {
    dispatch(store, command, &args)
}

// ── Entries (frontend/src/api/mobile/router.ts: entries handlers) ───────────

#[tauri::command]
fn entries_list(
    store: State<'_, Store>,
    offset: i64,
    limit: i64,
    tag_ids: Option<String>,
    year: Option<i64>,
    month: Option<i64>,
    template_id: Option<i64>,
) -> R {
    dispatch_via(
        &store,
        "entries_list",
        json!({ "offset": offset, "limit": limit, "tagIds": tag_ids, "year": year, "month": month, "templateId": template_id }),
    )
}

#[tauri::command]
fn entries_get(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "entries_get", json!({ "id": id }))
}

#[tauri::command]
fn entries_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(&store, "entries_create", json!({ "payload": payload }))
}

#[tauri::command]
fn entries_update(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "entries_update",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn entries_delete(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "entries_delete", json!({ "id": id }))
}

#[tauri::command]
fn entries_restore(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "entries_restore", json!({ "id": id }))
}

#[tauri::command]
fn entries_purge(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "entries_purge", json!({ "id": id }))
}

#[tauri::command]
fn entries_trash(store: State<'_, Store>, offset: i64, limit: i64) -> R {
    dispatch_via(
        &store,
        "entries_trash",
        json!({ "offset": offset, "limit": limit }),
    )
}

#[tauri::command]
fn entries_trash_empty(store: State<'_, Store>) -> R {
    dispatch_via(&store, "entries_trash_empty", json!({}))
}

#[tauri::command]
fn entries_merge(store: State<'_, Store>, entry_ids: Vec<i64>) -> R {
    dispatch_via(&store, "entries_merge", json!({ "entryIds": entry_ids }))
}

#[tauri::command]
fn entries_search(store: State<'_, Store>, q: String, offset: i64, limit: i64) -> R {
    dispatch_via(
        &store,
        "entries_search",
        json!({ "q": q, "offset": offset, "limit": limit }),
    )
}

#[tauri::command]
fn entries_calendar(store: State<'_, Store>, year: i64, month: i64) -> R {
    dispatch_via(
        &store,
        "entries_calendar",
        json!({ "year": year, "month": month }),
    )
}

#[tauri::command]
fn entries_on_this_day(store: State<'_, Store>) -> R {
    dispatch_via(&store, "entries_on_this_day", json!({}))
}

#[tauri::command]
fn entries_stats(store: State<'_, Store>, weeks: i64) -> R {
    dispatch_via(&store, "entries_stats", json!({ "weeks": weeks }))
}

// ── Tags (editor chip row + inline # autocomplete) ──────────────────────────

#[tauri::command]
fn tags_list(store: State<'_, Store>) -> R {
    dispatch_via(&store, "tags_list", json!({}))
}

#[tauri::command]
fn tags_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(&store, "tags_create", json!({ "payload": payload }))
}

#[tauri::command]
fn tags_update(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "tags_update",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn tags_delete(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "tags_delete", json!({ "id": id }))
}

// ── Templates (composer picker) ─────────────────────────────────────────────

#[tauri::command]
fn templates_list(store: State<'_, Store>) -> R {
    dispatch_via(&store, "templates_list", json!({}))
}

#[tauri::command]
fn templates_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(&store, "templates_create", json!({ "payload": payload }))
}

// ── Notes (Notes tab: rail, list, editor with tabbed pages) ─────────────────

#[tauri::command]
fn notes_search(store: State<'_, Store>, q: String, offset: i64, limit: i64) -> R {
    dispatch_via(
        &store,
        "notes_search",
        json!({ "q": q, "offset": offset, "limit": limit }),
    )
}

#[tauri::command]
fn notes_list(
    store: State<'_, Store>,
    offset: i64,
    limit: i64,
    folder_id: Option<i64>,
    is_pinned: Option<bool>,
) -> R {
    dispatch_via(
        &store,
        "notes_list",
        json!({ "offset": offset, "limit": limit, "folderId": folder_id, "isPinned": is_pinned }),
    )
}

#[tauri::command]
fn notes_get(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "notes_get", json!({ "id": id }))
}

#[tauri::command]
fn notes_backlinks(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "notes_backlinks", json!({ "id": id }))
}

#[tauri::command]
fn notes_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(&store, "notes_create", json!({ "payload": payload }))
}

#[tauri::command]
fn notes_update(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_update",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn notes_delete(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "notes_delete", json!({ "id": id }))
}

#[tauri::command]
fn notes_restore(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "notes_restore", json!({ "id": id }))
}

#[tauri::command]
fn notes_set_pinned(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_set_pinned",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn notes_folders_list(store: State<'_, Store>) -> R {
    dispatch_via(&store, "notes_folders_list", json!({}))
}

#[tauri::command]
fn notes_folders_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_folders_create",
        json!({ "payload": payload }),
    )
}

#[tauri::command]
fn notes_folders_update(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_folders_update",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn notes_folders_delete(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "notes_folders_delete", json!({ "id": id }))
}

#[tauri::command]
fn notes_pages_create(store: State<'_, Store>, note_id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_pages_create",
        json!({ "noteId": note_id, "payload": payload }),
    )
}

#[tauri::command]
fn notes_pages_update(store: State<'_, Store>, note_id: i64, page_id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "notes_pages_update",
        json!({ "noteId": note_id, "pageId": page_id, "payload": payload }),
    )
}

#[tauri::command]
fn notes_pages_delete(store: State<'_, Store>, note_id: i64, page_id: i64) -> R {
    dispatch_via(
        &store,
        "notes_pages_delete",
        json!({ "noteId": note_id, "pageId": page_id }),
    )
}

// ── Global search (Search tab palette) ──────────────────────────────────────

#[tauri::command]
fn search_all(
    store: State<'_, Store>,
    q: String,
    offset: i64,
    limit: i64,
    mode: Option<String>,
) -> R {
    dispatch_via(
        &store,
        "search_all",
        json!({ "q": q, "offset": offset, "limit": limit, "mode": mode }),
    )
}

// ── Drafts + system ─────────────────────────────────────────────────────────

#[tauri::command]
fn drafts_get(store: State<'_, Store>) -> R {
    dispatch_via(&store, "drafts_get", json!({}))
}

#[tauri::command]
fn drafts_save(store: State<'_, Store>, title: Option<String>, body: String) -> R {
    // router.ts sends top-level { title, body } — not a payload object.
    dispatch_via(
        &store,
        "drafts_save",
        json!({ "payload": { "title": title, "body": body } }),
    )
}

#[tauri::command]
fn system_integrity(store: State<'_, Store>) -> R {
    dispatch_via(&store, "system_integrity", json!({}))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // The store lives in the app's private data directory (the
            // plan's §6 storage rule: app sandbox only). Android maps this
            // to internal storage; nothing is world-readable.
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = Store::open(dir.join("lifelogr.db"))?;
            app.manage(store);
            Ok(())
        })
        // Attachment bytes for <img>/<audio>/<video> and the viewer
        // (http://media.localhost/{file|thumb}/{id} in the Android webview).
        .register_asynchronous_uri_scheme_protocol("media", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            let range = request
                .headers()
                .get(tauri::http::header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            // Locating may pull from the desktop (blocking HTTP) — never on
            // the webview's thread.
            std::thread::spawn(move || {
                responder.respond(serve_media(&app, &path, range.as_deref()))
            });
        })
        .invoke_handler(tauri::generate_handler![
            entries_list,
            entries_get,
            entries_create,
            entries_update,
            entries_delete,
            entries_restore,
            entries_purge,
            entries_trash,
            entries_trash_empty,
            entries_merge,
            entries_search,
            entries_calendar,
            entries_on_this_day,
            entries_stats,
            drafts_get,
            drafts_save,
            tags_list,
            tags_create,
            tags_update,
            tags_delete,
            templates_list,
            templates_create,
            notes_list,
            notes_search,
            notes_get,
            notes_backlinks,
            notes_create,
            notes_update,
            notes_delete,
            notes_restore,
            notes_set_pinned,
            notes_folders_list,
            notes_folders_create,
            notes_folders_update,
            notes_folders_delete,
            notes_pages_create,
            notes_pages_update,
            notes_pages_delete,
            search_all,
            system_integrity,
            sync_pair,
            sync_run_now,
            sync_status,
            sync_forget,
            sync_log,
            sync_conflicts,
            sync_conflict_resolve,
            sync_media_status,
            sync_media_pull,
            sync_media_sync_files,
            entries_decrypt,
            notes_decrypt,
            entries_encrypt,
            notes_encrypt,
            entries_encryption_status,
            notes_encryption_status,
            encrypt_text,
            decrypt_text,
            applock_is_set,
            applock_set,
            applock_verify,
            wipe_device_data,
            sync_media_locate,
            sync_media_save,
            media_upload,
            notes_media_upload,
            recordings_upload,
            media_get,
            media_list_by_entry,
            media_list_all,
            media_delete,
            notes_media_list,
            recordings_list_by_entry,
            recordings_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LifeSuvadi mobile");
}

// ── Encryption + applock + wipe (H5/G1/G3): the crypto
// and store logic live in the core's sync module; the shell exposes them
// like any other command (no transport needed).

async fn sync_local_command(app: tauri::AppHandle, command: &'static str, args: Value) -> R {
    match tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        lifelogr_mobile_core::sync::dispatch(&store, &NOOP_TRANSPORT, None, command, &args)
    })
    .await
    {
        Ok(result) => result,
        Err(e) => Err(WireError::internal(format!("command task failed: {e}"))),
    }
}

#[tauri::command]
async fn entries_encrypt(app: tauri::AppHandle, id: i64, passphrase: String) -> R {
    sync_local_command(
        app,
        "entries_encrypt",
        json!({ "id": id, "passphrase": passphrase }),
    )
    .await
}

#[tauri::command]
async fn notes_encrypt(app: tauri::AppHandle, id: i64, passphrase: String) -> R {
    sync_local_command(
        app,
        "notes_encrypt",
        json!({ "id": id, "passphrase": passphrase }),
    )
    .await
}

#[tauri::command]
async fn entries_encryption_status(app: tauri::AppHandle, id: i64) -> R {
    sync_local_command(app, "entries_encryption_status", json!({ "id": id })).await
}

#[tauri::command]
async fn notes_encryption_status(app: tauri::AppHandle, id: i64) -> R {
    sync_local_command(app, "notes_encryption_status", json!({ "id": id })).await
}

#[tauri::command]
async fn encrypt_text(app: tauri::AppHandle, text: String, passphrase: String) -> R {
    sync_local_command(
        app,
        "encrypt_text",
        json!({ "text": text, "passphrase": passphrase }),
    )
    .await
}

#[tauri::command]
async fn decrypt_text(app: tauri::AppHandle, encrypted_text: String, passphrase: String) -> R {
    sync_local_command(
        app,
        "decrypt_text",
        json!({ "encrypted_text": encrypted_text, "passphrase": passphrase }),
    )
    .await
}

#[tauri::command]
async fn applock_is_set(app: tauri::AppHandle) -> R {
    sync_local_command(app, "applock_is_set", json!({})).await
}

#[tauri::command]
async fn applock_set(app: tauri::AppHandle, passcode: String) -> R {
    sync_local_command(app, "applock_set", json!({ "passcode": passcode })).await
}

#[tauri::command]
async fn applock_verify(app: tauri::AppHandle, passcode: String) -> R {
    sync_local_command(app, "applock_verify", json!({ "passcode": passcode })).await
}

#[tauri::command]
async fn wipe_device_data(app: tauri::AppHandle) -> R {
    // Pulled media files live outside the DB — the wipe erases them too.
    let media_dir = app.path().app_data_dir().ok().map(|d| d.join("media"));
    let result = sync_local_command(app, "wipe_device_data", json!({})).await?;
    if let Some(dir) = media_dir {
        let _ = std::fs::remove_dir_all(dir);
    }
    Ok(result)
}

// ── Sync (Phase E) — the engine lives in the core; the shell owns the
// transport (plain HTTP to the desktop's LAN listener) and the app's media
// directory. Every command runs the synchronous engine on a blocking task:
// the engine holds no locks across network I/O by design, but the KDFs
// (PBKDF2 600k at pairing, scrypt at decryption) are deliberately slow.
// ────────────────────────────────────────────────────────────────────────────

use lifelogr_mobile_core::sync::transport::{BinaryReply, SyncTransport};

mod noop_transport;
use noop_transport::NoopTransport;
static NOOP_TRANSPORT: NoopTransport = NoopTransport;
use std::time::Duration;

struct HttpTransport {
    client: reqwest::blocking::Client,
}

/// Response caps: JSON exchanges are pages of ≤ 200 rows; media is bounded
/// by the desktop's 25 MiB upload cap (with headroom). usize — compared
/// against `len()`; content_length (u64) casts through `as` (the caps are
/// far below usize::MAX on every target the shell builds for).
const JSON_CAP_BYTES: usize = 64 * 1024 * 1024;
const BINARY_CAP_BYTES: usize = 32 * 1024 * 1024;

impl HttpTransport {
    fn new() -> Self {
        Self {
            client: reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(120))
                .build()
                .expect("reqwest client builds"),
        }
    }
}

impl SyncTransport for HttpTransport {
    fn post_json(
        &self,
        url: &str,
        headers: &[(String, String)],
        body: &Value,
    ) -> Result<(u16, Value), String> {
        let mut req = self.client.post(url).json(body);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        let resp = req.send().map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        // Bounded read: a misconfigured host (or an on-path responder)
        // cannot exhaust phone memory with an oversized body — the desktop's
        // biggest legitimate JSON response is a bootstrap page (~200 rows).
        if let Some(len) = resp.content_length() {
            if len > JSON_CAP_BYTES as u64 {
                return Err(format!("response exceeds {JSON_CAP_BYTES} bytes"));
            }
        }
        let text = resp.text().map_err(|e| e.to_string())?;
        if text.len() > JSON_CAP_BYTES {
            return Err(format!("response exceeds {JSON_CAP_BYTES} bytes"));
        }
        // A non-JSON body (a proxy error page, a bare 500) still becomes a
        // {detail: "..."} shape the engine maps onto a wire error.
        let parsed = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "detail": text }));
        Ok((status, parsed))
    }

    fn get_binary(&self, url: &str, headers: &[(String, String)]) -> Result<BinaryReply, String> {
        let mut req = self.client.get(url);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        let resp = req.send().map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        if let Some(len) = resp.content_length() {
            if len > BINARY_CAP_BYTES as u64 {
                return Err(format!("media response exceeds {BINARY_CAP_BYTES} bytes"));
            }
        }
        let resp_headers: Vec<(String, String)> = resp
            .headers()
            .iter()
            .filter_map(|(k, v)| {
                v.to_str()
                    .ok()
                    .map(|val| (k.as_str().to_string(), val.to_string()))
            })
            .collect();
        let ctype = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = resp.bytes().map_err(|e| e.to_string())?;
        if bytes.len() > BINARY_CAP_BYTES {
            return Err(format!("media response exceeds {BINARY_CAP_BYTES} bytes"));
        }
        Ok((status, ctype, resp_headers, bytes.to_vec()))
    }
}

/// Run one sync-engine command on the caller's blocking task.
fn run_sync(app: &tauri::AppHandle, command: &str, args: Value) -> R {
    let transport = HttpTransport::new();
    let store = app.state::<Store>();
    let media_dir = app.path().app_data_dir().ok().map(|d| d.join("media"));
    lifelogr_mobile_core::sync::dispatch(&store, &transport, media_dir.as_deref(), command, &args)
}

async fn sync_command(app: tauri::AppHandle, command: &'static str, args: Value) -> R {
    match tauri::async_runtime::spawn_blocking(move || run_sync(&app, command, args)).await {
        Ok(result) => result,
        Err(e) => Err(WireError::internal(format!("sync task failed: {e}"))),
    }
}

#[tauri::command]
async fn sync_pair(
    app: tauri::AppHandle,
    host: String,
    port: i64,
    code: String,
    device_name: String,
) -> R {
    sync_command(
        app,
        "sync_pair",
        json!({ "host": host, "port": port, "code": code, "deviceName": device_name }),
    )
    .await
}

/// Phone capture into an entry (Phase D2): stored on the phone, pushed to
/// the desktop on the next sync. `dataB64` is the file, base64 (a JSON
/// number array would be ~4× the bytes over IPC).
#[tauri::command]
async fn media_upload(
    app: tauri::AppHandle,
    entry_id: i64,
    filename: String,
    mime: String,
    data_b64: String,
    caption: Option<String>,
) -> R {
    sync_command(
        app,
        "media_upload",
        json!({ "entryId": entry_id, "filename": filename, "mime": mime,
                "dataB64": data_b64, "caption": caption }),
    )
    .await
}

/// Phone capture into a note — see `media_upload`.
#[tauri::command]
async fn notes_media_upload(
    app: tauri::AppHandle,
    note_id: i64,
    filename: String,
    mime: String,
    data_b64: String,
) -> R {
    sync_command(
        app,
        "notes_media_upload",
        json!({ "noteId": note_id, "filename": filename, "mime": mime, "dataB64": data_b64 }),
    )
    .await
}

/// A voice recording: stored and pushed like `media_upload`, plus its
/// `voice_recordings` row.
#[tauri::command]
async fn recordings_upload(
    app: tauri::AppHandle,
    entry_id: i64,
    filename: String,
    mime: String,
    data_b64: String,
    duration_seconds: f64,
    audio_format: String,
) -> R {
    sync_command(
        app,
        "recordings_upload",
        json!({ "entryId": entry_id, "filename": filename, "mime": mime, "dataB64": data_b64,
                "durationSeconds": duration_seconds, "audioFormat": audio_format }),
    )
    .await
}

#[tauri::command]
async fn media_get(app: tauri::AppHandle, id: i64) -> R {
    sync_command(app, "media_get", json!({ "id": id })).await
}

#[tauri::command]
async fn media_list_by_entry(app: tauri::AppHandle, entry_id: i64) -> R {
    sync_command(app, "media_list_by_entry", json!({ "entryId": entry_id })).await
}

#[tauri::command]
async fn media_list_all(
    app: tauri::AppHandle,
    offset: i64,
    limit: i64,
    media_type: Option<String>,
) -> R {
    sync_command(
        app,
        "media_list_all",
        json!({ "offset": offset, "limit": limit, "mediaType": media_type }),
    )
    .await
}

#[tauri::command]
async fn media_delete(app: tauri::AppHandle, id: i64) -> R {
    sync_command(app, "media_delete", json!({ "id": id })).await
}

#[tauri::command]
async fn notes_media_list(app: tauri::AppHandle, note_id: i64) -> R {
    sync_command(app, "notes_media_list", json!({ "noteId": note_id })).await
}

#[tauri::command]
async fn recordings_list_by_entry(app: tauri::AppHandle, entry_id: i64) -> R {
    sync_command(
        app,
        "recordings_list_by_entry",
        json!({ "entryId": entry_id }),
    )
    .await
}

#[tauri::command]
async fn recordings_delete(app: tauri::AppHandle, id: i64) -> R {
    sync_command(app, "recordings_delete", json!({ "id": id })).await
}

#[tauri::command]
async fn sync_run_now(app: tauri::AppHandle) -> R {
    sync_command(app, "sync_run_now", json!({})).await
}

#[tauri::command]
async fn sync_status(app: tauri::AppHandle) -> R {
    sync_command(app, "sync_status", json!({})).await
}

#[tauri::command]
async fn sync_forget(app: tauri::AppHandle) -> R {
    sync_command(app, "sync_forget", json!({})).await
}

#[tauri::command]
async fn sync_log(app: tauri::AppHandle, limit: Option<i64>) -> R {
    sync_command(app, "sync_log", json!({ "limit": limit })).await
}

#[tauri::command]
async fn sync_conflicts(app: tauri::AppHandle) -> R {
    sync_command(app, "sync_conflicts", json!({})).await
}

#[tauri::command]
async fn sync_conflict_resolve(app: tauri::AppHandle, id: i64, keep: String) -> R {
    sync_command(
        app,
        "sync_conflict_resolve",
        json!({ "id": id, "keep": keep }),
    )
    .await
}

#[tauri::command]
async fn sync_media_status(app: tauri::AppHandle) -> R {
    sync_command(app, "sync_media_status", json!({})).await
}

#[tauri::command]
async fn sync_media_pull(app: tauri::AppHandle, uuid: String) -> R {
    sync_command(app, "sync_media_pull", json!({ "uuid": uuid })).await
}

#[tauri::command]
async fn sync_media_sync_files(app: tauri::AppHandle, max_bytes: Option<i64>) -> R {
    sync_command(
        app,
        "sync_media_sync_files",
        json!({ "maxBytes": max_bytes }),
    )
    .await
}

#[tauri::command]
async fn sync_media_locate(app: tauri::AppHandle, id: i64) -> R {
    sync_command(app, "sync_media_locate", json!({ "id": id })).await
}

/// The viewer's Download: copy the attachment into the public
/// `Download/LifeSuvadi` folder. Tauri's `download_dir()` on Android is the
/// app's private external dir (invisible in most file managers), so the
/// public path is used first; Android ≤ 10 needs a storage permission the
/// app doesn't request, so a failure there falls back to the private dir
/// (the returned path says where it went).
#[tauri::command]
async fn sync_media_save(app: tauri::AppHandle, id: i64) -> R {
    let public = if cfg!(target_os = "android") {
        Some("/storage/emulated/0/Download".to_string())
    } else {
        app.path()
            .download_dir()
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    };
    let private = app
        .path()
        .download_dir()
        .ok()
        .map(|p| p.to_string_lossy().into_owned());
    let mut last_err = WireError::internal("no download folder available");
    for dest in [public, private].into_iter().flatten() {
        match sync_command(
            app.clone(),
            "sync_media_save",
            json!({ "id": id, "destDir": dest }),
        )
        .await
        {
            Ok(v) => return Ok(v),
            Err(e) if e.status == 500 => last_err = e, // write failed → try the next folder
            Err(e) => return Err(e),                   // not found / validation: no point retrying
        }
    }
    Err(last_err)
}

/// Answer one media:// request: locate (pulling on first use), then the
/// whole file or the requested byte range (audio/video seeking).
fn serve_media(
    app: &tauri::AppHandle,
    path: &str,
    range: Option<&str>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let reply = |status: StatusCode, body: &str| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "text/plain")
            .body(body.as_bytes().to_vec())
            .unwrap_or_default()
    };
    // /file/{id} and /thumb/{id}: entry media (the phone keeps no
    // thumbnails, so both serve the file and the webview scales it).
    // /note/{id}: note media. /u/{uuid}: either, by the sync uuid that
    // bodies embed as /api/v1/media/u/<uuid>/file.
    let args = match path.trim_matches('/').split('/').collect::<Vec<_>>()[..] {
        ["file" | "thumb", id] => id.parse::<i64>().ok().map(|id| json!({ "id": id })),
        ["note", id] => id
            .parse::<i64>()
            .ok()
            .map(|id| json!({ "noteMediaId": id })),
        ["u", uuid] if uuid.len() == 32 && uuid.chars().all(|c| c.is_ascii_hexdigit()) => {
            Some(json!({ "uuid": uuid }))
        }
        _ => None,
    };
    let Some(args) = args else {
        return reply(StatusCode::NOT_FOUND, "unknown media path");
    };
    let found = match run_sync(app, "sync_media_locate", args) {
        Ok(v) => v,
        Err(e) => {
            let status = StatusCode::from_u16(e.status as u16).unwrap_or(StatusCode::BAD_GATEWAY);
            return reply(status, &e.detail);
        }
    };
    let bytes = match std::fs::read(found["path"].as_str().unwrap_or_default()) {
        Ok(b) => b,
        Err(e) => return reply(StatusCode::NOT_FOUND, &format!("media read failed: {e}")),
    };
    let mime = found["mime"]
        .as_str()
        .unwrap_or("application/octet-stream")
        .to_string();
    let total = bytes.len();
    if let Some((start, end)) = range.and_then(|r| parse_range(r, total)) {
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{total}"),
            )
            .body(bytes[start..=end].to_vec())
            .unwrap_or_default();
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(bytes)
        .unwrap_or_default()
}

/// `bytes=a-b` / `bytes=a-` / `bytes=-n` → an inclusive in-bounds range.
fn parse_range(header: &str, total: usize) -> Option<(usize, usize)> {
    if total == 0 {
        return None;
    }
    let spec = header.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: usize = n.parse().ok()?;
            (total.saturating_sub(n), total - 1)
        }
        (s, "") => (s.parse().ok()?, total - 1),
        (s, e) => (s.parse().ok()?, e.parse::<usize>().ok()?.min(total - 1)),
    };
    (start <= end && start < total).then_some((start, end))
}

#[cfg(test)]
mod range_tests {
    use super::parse_range;

    #[test]
    fn parses_the_range_forms_media_elements_send() {
        assert_eq!(parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_range("bytes=90-500", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=200-", 100), None);
        assert_eq!(parse_range("items=0-1", 100), None);
    }
}

#[tauri::command]
async fn entries_decrypt(app: tauri::AppHandle, id: i64, passphrase: String) -> R {
    sync_command(
        app,
        "entries_decrypt",
        json!({ "id": id, "passphrase": passphrase }),
    )
    .await
}

#[tauri::command]
async fn notes_decrypt(app: tauri::AppHandle, id: i64, passphrase: String) -> R {
    sync_command(
        app,
        "notes_decrypt",
        json!({ "id": id, "passphrase": passphrase }),
    )
    .await
}
