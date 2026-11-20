//! Entry commands — the `/entries` REST surface.

use tauri::State;

use crate::error::CommandError;
use crate::state::AppState;
use crate::store::entries as store;
use crate::store::types::*;

#[tauri::command]
pub fn entries_list(
    state: State<AppState>,
    offset: Option<i64>,
    limit: Option<i64>,
    tag_ids: Option<String>,
    year: Option<i32>,
    month: Option<u32>,
    template_id: Option<i64>,
) -> Result<EntryListResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::list(
        &conn,
        &store::ListParams {
            offset: offset.unwrap_or(0),
            limit: limit.unwrap_or(50),
            tag_ids: tag_ids.map(|s| {
                s.split(',')
                    .filter_map(|t| t.trim().parse().ok())
                    .collect()
            }),
            year,
            month,
            template_id,
        },
    )
}

#[tauri::command]
pub fn entries_get(state: State<AppState>, id: i64) -> Result<EntryResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::get(&conn, id)
}

#[tauri::command]
pub fn entries_create(
    state: State<AppState>,
    payload: EntryCreate,
) -> Result<EntryResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::create(&conn, &payload)
}

#[tauri::command]
pub fn entries_update(
    state: State<AppState>,
    id: i64,
    payload: EntryUpdate,
) -> Result<EntryResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::update(&conn, id, &payload)
}

#[tauri::command]
pub fn entries_delete(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::soft_delete(&conn, id)
}

#[tauri::command]
pub fn entries_restore(state: State<AppState>, id: i64) -> Result<EntryResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::restore(&conn, id)
}

#[tauri::command]
pub fn entries_purge(state: State<AppState>, id: i64) -> Result<(), CommandError> {
    let conn = state.db.lock().unwrap();
    store::purge(&conn, &state.data_dir, id)
}

#[tauri::command]
pub fn entries_trash(
    state: State<AppState>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<TrashListResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::trash_list(&conn, offset.unwrap_or(0), limit.unwrap_or(50))
}

#[tauri::command]
pub fn entries_trash_empty(state: State<AppState>) -> Result<serde_json::Value, CommandError> {
    let conn = state.db.lock().unwrap();
    let purged = store::trash_empty(&conn, &state.data_dir)?;
    Ok(serde_json::json!({ "purged": purged }))
}

#[tauri::command]
pub fn entries_merge(
    state: State<AppState>,
    entry_ids: Vec<i64>,
) -> Result<EntryResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::merge(&conn, &entry_ids)
}

#[tauri::command]
pub fn entries_search(
    state: State<AppState>,
    q: String,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<EntryListResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::search(&conn, &q, offset.unwrap_or(0), limit.unwrap_or(20))
}

#[tauri::command]
pub fn entries_calendar(
    state: State<AppState>,
    year: i32,
    month: u32,
) -> Result<Vec<CalendarEntryResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::calendar_month(&conn, year, month)
}

#[tauri::command]
pub fn entries_on_this_day(
    state: State<AppState>,
) -> Result<Vec<CalendarEntryResponse>, CommandError> {
    let conn = state.db.lock().unwrap();
    store::on_this_day(&conn)
}

#[tauri::command]
pub fn entries_stats(
    state: State<AppState>,
    weeks: Option<u32>,
) -> Result<JournalStatsResponse, CommandError> {
    let conn = state.db.lock().unwrap();
    store::stats(&conn, weeks.unwrap_or(12))
}
