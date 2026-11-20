//! Note commands — the `/notes` REST surface (browse + edit; encryption and
//! media endpoints stay desktop-only until the P4 crypto work).

use serde_json::Value;
use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::notes as store;

#[tauri::command]
pub fn notes_list(
    state: State<AppState>,
    offset: Option<i64>,
    limit: Option<i64>,
    folder_id: Option<f64>,
    is_pinned: Option<bool>,
) -> Result<store::NoteListResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    // Adapter convention: folder_id < 0 encodes "unfiled" (IS NULL) — the
    // query-string form can't express null.
    let folder = folder_id.map(|f| {
        if f < 0.0 {
            -1
        } else {
            f as i64
        }
    });
    store::list(
        &conn,
        offset.unwrap_or(0),
        limit.unwrap_or(50),
        folder,
        is_pinned,
    )
}

#[tauri::command]
pub fn notes_get(state: State<AppState>, id: i64) -> Result<store::NoteResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::notes_get(&conn, id)
}

#[tauri::command]
pub fn notes_create(
    state: State<AppState>,
    payload: Value,
) -> Result<store::NoteResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::create(
        &conn,
        str_or_none(&payload, "title"),
        str_or_default(&payload, "body", ""),
        num_or_none(&payload, "folder_id"),
        str_or_none(&payload, "color"),
        bool_or_default(&payload, "is_pinned", false),
    )
}

#[tauri::command]
pub fn notes_update(
    state: State<AppState>,
    id: i64,
    payload: Value,
) -> Result<store::NoteResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::update(&conn, id, &payload)
}

#[tauri::command]
pub fn notes_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::soft_delete(&conn, id)
}

#[tauri::command]
pub fn notes_restore(state: State<AppState>, id: i64) -> Result<store::NoteResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::restore(&conn, id)
}

#[tauri::command]
pub fn notes_set_pinned(
    state: State<AppState>,
    id: i64,
    payload: Value,
) -> Result<store::NoteResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    let pinned = bool_or_default(&payload, "is_pinned", false);
    // Route through update so the outbox stays consistent.
    store::update(&conn, id, &serde_json::json!({ "is_pinned": pinned }))
}

// ── folders ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn notes_folders_list(
    state: State<AppState>,
) -> Result<Vec<store::NoteFolderResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::folders_list(&conn)
}

#[tauri::command]
pub fn notes_folders_create(
    state: State<AppState>,
    payload: Value,
) -> Result<store::NoteFolderResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::folders_create(
        &conn,
        str_or_default(&payload, "name", ""),
        num_or_none(&payload, "parent_id"),
        str_or_none(&payload, "color"),
    )
}

#[tauri::command]
pub fn notes_folders_update(
    state: State<AppState>,
    id: i64,
    payload: Value,
) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::folders_update(
        &conn,
        id,
        str_or_none(&payload, "name"),
        str_or_none(&payload, "color"),
    )
}

#[tauri::command]
pub fn notes_folders_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::folders_delete(&conn, id)
}

// ── pages ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn notes_pages_create(
    state: State<AppState>,
    note_id: i64,
    payload: Value,
) -> Result<store::NotePageResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::pages_create(
        &conn,
        note_id,
        str_or_none(&payload, "title"),
        str_or_default(&payload, "body", ""),
    )
}

#[tauri::command]
pub fn notes_pages_update(
    state: State<AppState>,
    note_id: i64,
    page_id: i64,
    payload: Value,
) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    // title: Option<Option<String>> — present + null clears, present + string
    // renames, absent leaves unchanged.
    let title_opt = if payload.get("title").is_some() {
        Some(match payload.get("title") {
            Some(Value::String(s)) => Some(s.clone()),
            _ => None,
        })
    } else {
        None
    };
    let body = payload
        .get("body")
        .and_then(|v| v.as_str())
        .map(String::from);
    store::pages_update(&conn, note_id, page_id, title_opt, body)
}

#[tauri::command]
pub fn notes_pages_delete(
    state: State<AppState>,
    note_id: i64,
    page_id: i64,
) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::pages_delete(&conn, note_id, page_id)
}

// ── payload helpers (query-string/JSON → typed) ────────────────────────────

fn str_or_none(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(String::from)
}

fn str_or_default<'a>(v: &'a Value, key: &str, default: &'a str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or(default)
        .to_string()
}

fn num_or_none(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| x.as_i64())
}

fn bool_or_default(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(default)
}
