//! LifeLogr mobile shell — the Tauri v2 Android app.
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

// ── Tasks (Tasks tab: tree + Kanban) ────────────────────────────────────────

#[tauri::command]
fn tasks_list(
    store: State<'_, Store>,
    status: Option<String>,
    include_done: Option<bool>,
    include_deleted: Option<bool>,
) -> R {
    dispatch_via(
        &store,
        "tasks_list",
        json!({ "status": status, "includeDone": include_done, "includeDeleted": include_deleted }),
    )
}

#[tauri::command]
fn tasks_get(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "tasks_get", json!({ "id": id }))
}

#[tauri::command]
fn tasks_create(store: State<'_, Store>, payload: Value) -> R {
    dispatch_via(&store, "tasks_create", json!({ "payload": payload }))
}

#[tauri::command]
fn tasks_update(store: State<'_, Store>, id: i64, payload: Value) -> R {
    dispatch_via(
        &store,
        "tasks_update",
        json!({ "id": id, "payload": payload }),
    )
}

#[tauri::command]
fn tasks_delete(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "tasks_delete", json!({ "id": id }))
}

#[tauri::command]
fn tasks_restore(store: State<'_, Store>, id: i64) -> R {
    dispatch_via(&store, "tasks_restore", json!({ "id": id }))
}

#[tauri::command]
fn tasks_reorder(store: State<'_, Store>, items: Value) -> R {
    dispatch_via(&store, "tasks_reorder", json!({ "items": items }))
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
            notes_get,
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
            tasks_list,
            tasks_get,
            tasks_create,
            tasks_update,
            tasks_delete,
            tasks_restore,
            tasks_reorder,
            search_all,
            system_integrity,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LifeLogr mobile");
}
